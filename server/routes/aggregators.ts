import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireStaff, assertUnit, audit } from '../app.ts';
import {
  processAggregatorWebhook, validateAggregatorCheckin, rejectAggregatorCheckin, signAggregator, fakeWebhook, type Provider,
} from '../domain/aggregators.ts';
import { config } from '../config.ts';

const FIRST = ['Ana', 'Bruno', 'Carla', 'Diego', 'Elisa', 'Fábio', 'Gisele', 'Hugo', 'Íris', 'Júlio', 'Karen', 'Leandro', 'Marta', 'Nelson', 'Olívia', 'Paulo'];
const LAST = ['Teixeira', 'Moraes', 'Pires', 'Rezende', 'Siqueira', 'Toledo', 'Valente', 'Xavier'];

export async function aggregatorRoutes(app: FastifyInstance) {
  const { db } = app;
  const desk = { preHandler: requireStaff('owner', 'manager', 'reception') };
  const managers = { preHandler: requireStaff('owner', 'manager') };

  // webhook dos agregadores (assinado). Em produção cada provedor tem segredo próprio.
  app.post('/api/webhooks/aggregator/:provider', async (req) => {
    const { provider } = z.object({ provider: z.enum(['wellhub', 'totalpass']) }).parse(req.params);
    return processAggregatorWebhook(db, app.aggregatorClient, config.webhookSecret, provider, req.rawBody ?? '', req.headers['x-signature'] as string | undefined);
  });

  app.get('/api/aggregators/queue', desk, async (req) => {
    const { unitId } = z.object({ unitId: z.uuid() }).parse(req.query);
    assertUnit(req, unitId);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const pending = await sql.query(
        `SELECT ac.id, ac.provider, ac.received_at, ac.expires_at, ac.attempts, ac.last_error, au.name, au.member_id
           FROM aggregator_checkins ac JOIN aggregator_users au ON au.id = ac.aggregator_user_id
          WHERE ac.unit_id = $1 AND ac.status = 'pending' ORDER BY ac.expires_at`, [unitId]);
      const recent = await sql.query(
        `SELECT ac.id, ac.provider, ac.status, ac.decided_at, ac.reason, ac.decided_by IS NULL AS automatic, au.name
           FROM aggregator_checkins ac JOIN aggregator_users au ON au.id = ac.aggregator_user_id
          WHERE ac.unit_id = $1 AND ac.status <> 'pending' AND ac.decided_at > now() - interval '12 hours'
          ORDER BY ac.decided_at DESC LIMIT 10`, [unitId]);
      const accounts = await sql.query(`SELECT provider, mode, enabled FROM aggregator_accounts WHERE unit_id = $1`, [unitId]);
      return { pending, recent, accounts, serverTime: Date.now() };
    });
  });

  app.post('/api/aggregators/checkins/:id/validate', desk, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const unit = await db.withTenant(req.staff!.tenantId, (sql) => sql.one<{ unit_id: string }>(`SELECT unit_id FROM aggregator_checkins WHERE id = $1`, [id]));
    assertUnit(req, unit.unit_id);
    const r = await validateAggregatorCheckin(db, app.aggregatorClient, req.staff!.tenantId, id, req.staff!.id);
    if (r.status === 'pending') throw Object.assign(new Error(`O agregador não respondeu: ${(r as any).error}. O sistema tenta de novo sozinho.`), { statusCode: 502, code: 'agregador_indisponivel' });
    return r;
  });

  app.post('/api/aggregators/checkins/:id/reject', desk, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const { reason } = z.object({ reason: z.string().trim().min(3).max(200) }).parse(req.body);
    const unit = await db.withTenant(req.staff!.tenantId, (sql) => sql.one<{ unit_id: string }>(`SELECT unit_id FROM aggregator_checkins WHERE id = $1`, [id]));
    assertUnit(req, unit.unit_id);
    return rejectAggregatorCheckin(db, req.staff!.tenantId, id, req.staff!.id, reason);
  });

  /** Painel da dona: quanto os agregadores trazem, quanto se perde e quem dá para converter em aluno direto. */
  app.get('/api/aggregators/summary', managers, async (req) => {
    const q = z.object({ unitId: z.uuid().optional(), days: z.coerce.number().int().min(7).max(180).default(30) }).parse(req.query);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const params: unknown[] = [q.days];
      const uf = q.unitId ? (params.push(q.unitId), `AND ac.unit_id = $2`) : '';
      const byProvider = await sql.query(
        `SELECT ac.provider,
                count(*) FILTER (WHERE ac.status = 'validated')::int AS validated,
                count(*) FILTER (WHERE ac.status = 'expired')::int AS expired,
                count(*) FILTER (WHERE ac.status = 'rejected')::int AS rejected,
                count(DISTINCT ac.aggregator_user_id) FILTER (WHERE ac.status = 'validated')::int AS users,
                coalesce(sum(acc.payout_cents) FILTER (WHERE ac.status = 'validated'), 0)::int AS revenue_cents,
                coalesce(sum(acc.payout_cents) FILTER (WHERE ac.status = 'expired'), 0)::int AS lost_cents,
                count(*) FILTER (WHERE ac.status = 'validated' AND ac.decided_by IS NULL)::int AS automatic
           FROM aggregator_checkins ac JOIN aggregator_accounts acc ON acc.unit_id = ac.unit_id AND acc.provider = ac.provider
          WHERE ac.received_at > now() - make_interval(days => $1) ${uf}
          GROUP BY ac.provider ORDER BY ac.provider`, params);
      const totalVisits = await sql.one<{ n: number }>(
        `SELECT count(*)::int AS n FROM checkins c WHERE c.checked_in_at > now() - make_interval(days => $1) ${q.unitId ? 'AND c.unit_id = $2' : ''}`, params);
      const cheapest = await sql.maybe<{ price: number }>(
        `SELECT min(price_cents / interval_months)::int AS price FROM plans WHERE active ${q.unitId ? 'AND (unit_id IS NULL OR unit_id = $1)' : ''}`, q.unitId ? [q.unitId] : []);
      // candidatos: frequentam muito pelo agregador e ainda não são alunos diretos
      const candidates = await sql.query(
        `SELECT au.id, au.name, au.email, au.provider, count(*)::int AS visits, max(ac.received_at) AS last_visit, un.name AS unit,
                (count(*) * max(acc.payout_cents))::int AS payout_cents
           FROM aggregator_checkins ac JOIN aggregator_users au ON au.id = ac.aggregator_user_id
           JOIN aggregator_accounts acc ON acc.unit_id = ac.unit_id AND acc.provider = ac.provider
           JOIN units un ON un.id = ac.unit_id
          WHERE ac.status = 'validated' AND au.member_id IS NULL AND ac.received_at > now() - interval '30 days' ${q.unitId ? 'AND ac.unit_id = $1' : ''}
          GROUP BY au.id, un.name HAVING count(*) >= 8 ORDER BY count(*) DESC LIMIT 15`, q.unitId ? [q.unitId] : []);
      const accounts = await sql.query(
        `SELECT acc.id, acc.provider, acc.external_gym_id, acc.mode, acc.payout_cents, acc.enabled, un.name AS unit, un.id AS unit_id
           FROM aggregator_accounts acc JOIN units un ON un.id = acc.unit_id ORDER BY un.name, acc.provider`);
      return { days: q.days, byProvider, totalVisits: totalVisits.n, cheapestPlanCents: cheapest?.price ?? null, candidates, accounts };
    });
  });

  app.patch('/api/aggregators/accounts/:id', managers, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const b = z.object({
      mode: z.enum(['auto', 'manual']).optional(),
      payoutCents: z.number().int().min(0).max(100_000).optional(),
      enabled: z.boolean().optional(),
      externalGymId: z.string().trim().min(1).max(60).optional(),
    }).parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      await sql.query(
        `UPDATE aggregator_accounts SET mode = coalesce($2, mode), payout_cents = coalesce($3, payout_cents),
                enabled = coalesce($4, enabled), external_gym_id = coalesce($5, external_gym_id) WHERE id = $1`,
        [id, b.mode ?? null, b.payoutCents ?? null, b.enabled ?? null, b.externalGymId ?? null]);
      await audit(sql, req, 'agregador.conta_alterada', 'aggregator_account', id, b);
      return { ok: true };
    });
  });

  // vincula o visitante a um cadastro de aluno (quando ele vira aluno direto ou já era)
  app.post('/api/aggregators/users/:id/link', desk, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const { memberId } = z.object({ memberId: z.uuid() }).parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      await sql.query(`UPDATE aggregator_users SET member_id = $2 WHERE id = $1`, [id, memberId]);
      await sql.query(`UPDATE checkins SET member_id = $2 WHERE aggregator_user_id = $1 AND member_id IS NULL`, [id, memberId]);
      await audit(sql, req, 'agregador.visitante_vinculado', 'aggregator_user', id, { memberId });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- simulador (só desenvolvimento)
  if (!config.isProd) {
    app.post('/api/dev/aggregator-checkin', async (req) => {
      const b = z.object({
        unitId: z.uuid(), provider: z.enum(['wellhub', 'totalpass']),
        newUser: z.boolean().default(false), failValidation: z.number().int().min(0).max(10).default(0),
      }).parse(req.body);
      const acc = await db.system((sql) => sql.maybe<{ external_gym_id: string; tenant_id: string }>(
        `SELECT external_gym_id, tenant_id FROM aggregator_accounts WHERE unit_id = $1 AND provider = $2`, [b.unitId, b.provider]));
      if (!acc) throw Object.assign(new Error('Unidade sem conta neste agregador'), { statusCode: 404 });
      // reaproveita um visitante que ainda não veio hoje, para não esbarrar na regra de 1 visita por dia
      const existing = b.newUser ? undefined : await db.system((sql) => sql.maybe<{ external_user_id: string; name: string }>(
        `SELECT au.external_user_id, au.name FROM aggregator_users au
          WHERE au.tenant_id = $1 AND au.provider = $2 AND NOT EXISTS (
            SELECT 1 FROM aggregator_checkins ac WHERE ac.aggregator_user_id = au.id AND ac.received_at > now() - interval '18 hours')
          ORDER BY random() LIMIT 1`, [acc.tenant_id, b.provider]));
      const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)];
      const user = existing
        ? { id: existing.external_user_id, name: existing.name }
        : { id: `${b.provider}-u-${Math.random().toString(36).slice(2, 9)}`, name: `${pick(FIRST)} ${pick(LAST)}` };
      const body = fakeWebhook(b.provider as Provider, acc.external_gym_id, user);
      if (b.failValidation) (app.aggregatorClient as any).failing.set(JSON.parse(body).id, b.failValidation);
      const r = await app.inject({ method: 'POST', url: `/api/webhooks/aggregator/${b.provider}`, headers: { 'content-type': 'application/json', 'x-signature': signAggregator(config.webhookSecret, body) }, payload: body });
      return { user: user.name, ...(r.json() as object) };
    });
  }
}

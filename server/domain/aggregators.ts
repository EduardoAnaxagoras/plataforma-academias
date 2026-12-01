import type { Database } from '../db/index.ts';
import { hmac, safeEqual, newToken } from '../lib/crypto.ts';
import { BusinessError } from './billing.ts';

/**
 * Integração com agregadores (Wellhub, TotalPass), no modelo documentado pelo Wellhub:
 *   1. o usuário faz check-in no app do agregador;
 *   2. o agregador avisa o sistema da academia por webhook;
 *   3. o sistema valida a entrada na API do agregador em até 20 minutos
 *      (é a validação que gera o repasse para a academia).
 * Visita não validada no prazo = academia não recebe. Por isso: validação
 * automática, nova tentativa em falha, fila visível na recepção e alerta de perda.
 *
 * TotalPass não publica API; o mesmo contrato serve quando a parceria liberar o acesso.
 */

export type Provider = 'wellhub' | 'totalpass';
export const PROVIDER_LABEL: Record<Provider, string> = { wellhub: 'Wellhub', totalpass: 'TotalPass' };
export const VALIDATION_WINDOW_MIN = 20;
const MAX_ATTEMPTS = 4;

export interface AggregatorClient {
  validate(args: { provider: Provider; externalGymId: string; externalUserId: string; externalCheckinId: string }): Promise<{ ok: true } | { ok: false; error: string }>;
}

/** Cliente SIMULADO. Em produção: POST /access/v1/validate (Wellhub) com token e X-Gym-Id. */
export class MockAggregatorClient implements AggregatorClient {
  /** ids de check-in que devem falhar na validação (para simular instabilidade do agregador) */
  failing = new Map<string, number>();
  async validate(a: { externalCheckinId: string }) {
    const left = this.failing.get(a.externalCheckinId) ?? 0;
    if (left > 0) {
      this.failing.set(a.externalCheckinId, left - 1);
      return { ok: false as const, error: 'agregador indisponível (simulado)' };
    }
    return { ok: true as const };
  }
}

export function signAggregator(secret: string, body: string) {
  return hmac(secret, body);
}

interface WebhookPayload {
  id: string;
  event: 'checkin';
  gym_id: string;
  user: { id: string; name?: string; email?: string };
  timestamp?: string;
}

export async function processAggregatorWebhook(db: Database, client: AggregatorClient, secret: string, provider: Provider, rawBody: string, signature?: string) {
  if (!signature || !safeEqual(signAggregator(secret, rawBody), signature)) {
    throw Object.assign(new Error('Assinatura inválida'), { statusCode: 401 });
  }
  const p = JSON.parse(rawBody) as WebhookPayload;
  if (p.event !== 'checkin' || !p.id || !p.gym_id || !p.user?.id) throw new BusinessError('evento_invalido', 'Evento de agregador inválido');

  const account = await db.system((sql) => sql.maybe<{ id: string; tenant_id: string; unit_id: string; mode: string; enabled: boolean }>(
    `SELECT id, tenant_id, unit_id, mode, enabled FROM aggregator_accounts WHERE provider = $1 AND external_gym_id = $2`, [provider, p.gym_id]));
  if (!account) return { status: 'unmatched' as const };

  const created = await db.withTenant(account.tenant_id, async (sql) => {
    const user = await sql.one<{ id: string }>(
      `INSERT INTO aggregator_users (tenant_id, provider, external_user_id, name, email) VALUES (current_tenant(), $1, $2, $3, $4)
       ON CONFLICT (tenant_id, provider, external_user_id) DO UPDATE SET name = coalesce(excluded.name, aggregator_users.name), email = coalesce(excluded.email, aggregator_users.email)
       RETURNING id`, [provider, p.user.id, p.user.name ?? null, p.user.email ?? null]);
    const ins = await sql.query<{ id: string }>(
      `INSERT INTO aggregator_checkins (tenant_id, unit_id, provider, external_checkin_id, aggregator_user_id, expires_at)
       VALUES (current_tenant(), $1, $2, $3, $4, now() + make_interval(mins => $5))
       ON CONFLICT (provider, external_checkin_id) DO NOTHING RETURNING id`,
      [account.unit_id, provider, p.id, user.id, VALIDATION_WINDOW_MIN]);
    return ins[0]?.id ?? null;
  });
  if (!created) return { status: 'duplicate' as const };
  if (account.mode === 'auto' && account.enabled) {
    const r = await validateAggregatorCheckin(db, client, account.tenant_id, created, null);
    return { status: r.status, checkinId: created };
  }
  return { status: 'pending' as const, checkinId: created };
}

/**
 * Valida uma visita. A chamada ao agregador fica FORA da transação do banco
 * (rede lenta não pode travar a recepção).
 */
export async function validateAggregatorCheckin(db: Database, client: AggregatorClient, tenantId: string, id: string, staffId: string | null) {
  const ctx = await db.withTenant(tenantId, async (sql) => {
    const ac = await sql.maybe<any>(
      `SELECT ac.*, au.external_user_id, au.member_id, acc.external_gym_id
         FROM aggregator_checkins ac JOIN aggregator_users au ON au.id = ac.aggregator_user_id
         JOIN aggregator_accounts acc ON acc.unit_id = ac.unit_id AND acc.provider = ac.provider
        WHERE ac.id = $1 FOR UPDATE OF ac`, [id]);
    if (!ac) throw new BusinessError('visita_inexistente', 'Visita não encontrada');
    if (ac.status !== 'pending') return { done: true as const, status: ac.status as string };
    if (new Date(ac.expires_at) < new Date()) {
      await sql.query(`UPDATE aggregator_checkins SET status = 'expired', decided_at = now(), reason = 'prazo de validação esgotado' WHERE id = $1`, [id]);
      return { done: true as const, status: 'expired' };
    }
    // regra dos agregadores: uma visita por dia por usuário
    const already = await sql.maybe(
      `SELECT 1 FROM aggregator_checkins WHERE aggregator_user_id = $1 AND status = 'validated' AND id <> $2
          AND (received_at AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date`, [ac.aggregator_user_id, id]);
    if (already) {
      await sql.query(`UPDATE aggregator_checkins SET status = 'rejected', decided_at = now(), decided_by = $2, reason = 'já fez uma visita hoje' WHERE id = $1`, [id, staffId]);
      return { done: true as const, status: 'rejected' };
    }
    return { done: false as const, ac };
  });
  if (ctx.done) return { status: ctx.status };

  const { ac } = ctx;
  const r = await client.validate({ provider: ac.provider, externalGymId: ac.external_gym_id, externalUserId: ac.external_user_id, externalCheckinId: ac.external_checkin_id });
  return db.withTenant(tenantId, async (sql) => {
    if (!r.ok) {
      await sql.query(`UPDATE aggregator_checkins SET attempts = attempts + 1, last_error = $2 WHERE id = $1`, [id, r.error]);
      return { status: 'pending', error: r.error };
    }
    const c = await sql.one<{ id: string }>(
      `INSERT INTO checkins (tenant_id, unit_id, member_id, aggregator_user_id, source, staff_id)
       VALUES (current_tenant(), $1, $2, $3, $4, $5) RETURNING id`, [ac.unit_id, ac.member_id, ac.aggregator_user_id, ac.provider, staffId]);
    const upd = await sql.query(
      `UPDATE aggregator_checkins SET status = 'validated', decided_at = now(), decided_by = $2, checkin_id = $3, attempts = attempts + 1, last_error = NULL
        WHERE id = $1 AND status = 'pending' RETURNING id`, [id, staffId, c.id]);
    if (!upd.length) throw new BusinessError('ja_decidida', 'Esta visita já foi decidida');
    await sql.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, entity, entity_id, data)
       VALUES (current_tenant(), $1, $2, 'agregador.visita_validada', 'aggregator_checkin', $3, $4)`,
      [staffId ? 'staff' : 'system', staffId, id, JSON.stringify({ provider: ac.provider, automatica: !staffId })]);
    return { status: 'validated' };
  });
}

export async function rejectAggregatorCheckin(db: Database, tenantId: string, id: string, staffId: string, reason: string) {
  return db.withTenant(tenantId, async (sql) => {
    const r = await sql.query(
      `UPDATE aggregator_checkins SET status = 'rejected', decided_at = now(), decided_by = $2, reason = $3 WHERE id = $1 AND status = 'pending' RETURNING id`,
      [id, staffId, reason]);
    if (!r.length) throw new BusinessError('ja_decidida', 'Esta visita já foi decidida');
    await sql.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, entity, entity_id, data)
       VALUES (current_tenant(), 'staff', $1, 'agregador.visita_recusada', 'aggregator_checkin', $2, $3)`, [staffId, id, JSON.stringify({ reason })]);
    return { status: 'rejected' };
  });
}

/** Rotina de 1 em 1 minuto: expira o que passou do prazo e tenta de novo o que falhou. */
export async function aggregatorJob(db: Database, client: AggregatorClient) {
  const expired = await db.system((sql) => sql.query(
    `UPDATE aggregator_checkins SET status = 'expired', decided_at = now(), reason = 'prazo de validação esgotado'
      WHERE status = 'pending' AND expires_at < now() RETURNING id`));
  const retry = await db.system((sql) => sql.query<{ id: string; tenant_id: string }>(
    `SELECT ac.id, ac.tenant_id FROM aggregator_checkins ac JOIN aggregator_accounts acc ON acc.unit_id = ac.unit_id AND acc.provider = ac.provider
      WHERE ac.status = 'pending' AND acc.mode = 'auto' AND acc.enabled AND ac.attempts BETWEEN 1 AND $1`, [MAX_ATTEMPTS - 1]));
  let validated = 0;
  for (const r of retry) if ((await validateAggregatorCheckin(db, client, r.tenant_id, r.id, null)).status === 'validated') validated++;
  return { expired: expired.length, retried: retry.length, validated };
}

export function fakeWebhook(provider: Provider, gymId: string, user: { id: string; name: string; email?: string }) {
  return JSON.stringify({ id: `${provider}_evt_${newToken().slice(0, 14)}`, event: 'checkin', gym_id: gymId, user, timestamp: new Date().toISOString() });
}

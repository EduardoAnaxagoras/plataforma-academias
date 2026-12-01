import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Sql } from '../db/index.ts';
import { requireStaff, assertUnit, audit, staffToday } from '../app.ts';
import {
  BusinessError, generateInvoicesForMembership, freezeMembership, unfreezeMembership, cancelMembership, memberDebt,
} from '../domain/billing.ts';
import { isValidCPF, onlyDigits } from '../lib/cpf.ts';
import { ageOn, parts, type ISODate } from '../lib/dates.ts';
import { newSecret } from '../lib/totp.ts';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'data no formato AAAA-MM-DD');
const cpfSchema = z.string().transform(onlyDigits).refine(isValidCPF, 'CPF inválido');
const optText = z.string().trim().max(500).optional().nullable().transform((v) => (v ? v : null));

export const enrollmentSchema = z.object({
  planId: z.uuid(),
  startDate: isoDate.optional(),
  billingDay: z.number().int().min(1).max(31).optional(),
  discountCents: z.number().int().min(0).default(0),
  chargeEnrollmentFee: z.boolean().default(true),
  termsAccepted: z.literal(true, { message: 'O aluno precisa aceitar os termos do contrato' }),
});

const memberSchema = z.object({
  name: z.string().trim().min(3, 'Nome muito curto').max(120),
  cpf: cpfSchema,
  email: z.email('E-mail inválido').optional().nullable().or(z.literal('').transform(() => null)),
  phone: optText,
  birthDate: isoDate.optional().nullable(),
  guardianName: optText,
  guardianCpf: z.string().optional().nullable().transform((v) => (v ? onlyDigits(v) : null)),
  medicalCertUntil: isoDate.optional().nullable(),
  homeUnitId: z.uuid(),
  notes: optText,
});

export function checkMinor(m: { birthDate?: string | null; guardianName?: string | null; guardianCpf?: string | null }, today: ISODate) {
  if (!m.birthDate) return;
  const age = ageOn(m.birthDate, today);
  if (age < 0 || age > 110) throw new BusinessError('nascimento_invalido', 'Data de nascimento inválida');
  if (age < 18) {
    if (!m.guardianName) throw new BusinessError('responsavel_obrigatorio', 'Aluno menor de idade: informe o responsável legal');
    if (!m.guardianCpf || !isValidCPF(m.guardianCpf)) throw new BusinessError('responsavel_cpf', 'Informe um CPF válido do responsável');
  }
}

export async function enroll(sql: Sql, req: FastifyRequest, memberId: string, input: z.infer<typeof enrollmentSchema>) {
  const today = staffToday(req);
  const plan = await sql.maybe<any>(`SELECT * FROM plans WHERE id = $1 AND active`, [input.planId]);
  if (!plan) throw new BusinessError('plano_inexistente', 'Plano não encontrado ou inativo');
  if (input.discountCents >= plan.price_cents) throw new BusinessError('desconto_invalido', 'O desconto não pode ser maior que o preço');
  const tenant = await sql.one<{ terms_version: string }>(`SELECT terms_version FROM tenants`);
  const start = input.startDate ?? today;
  const ms = await sql.one<{ id: string }>(
    `INSERT INTO memberships (tenant_id, member_id, plan_id, start_date, billing_day, price_cents, discount_cents, terms_version, terms_accepted_at, created_by)
     VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, now(), $8) RETURNING id`,
    [memberId, plan.id, start, input.billingDay ?? parts(start).d, plan.price_cents, input.discountCents, tenant.terms_version, req.staff?.id ?? null],
  );
  if (input.chargeEnrollmentFee && plan.enrollment_fee_cents > 0) {
    await sql.query(
      `INSERT INTO invoices (tenant_id, membership_id, member_id, kind, period_start, period_end, due_date, amount_cents)
       VALUES (current_tenant(), $1, $2, 'enrollment', $3, $3, $3, $4)`, [ms.id, memberId, start, plan.enrollment_fee_cents],
    );
  }
  await generateInvoicesForMembership(sql, ms.id, today);
  await audit(sql, req, 'matricula.criada', 'membership', ms.id, { plan: plan.name, discount_cents: input.discountCents });
  return ms.id;
}

function encodeCursor(name: string, id: string) {
  return Buffer.from(JSON.stringify([name, id])).toString('base64url');
}
function decodeCursor(c?: string): [string, string] | null {
  if (!c) return null;
  try { return JSON.parse(Buffer.from(c, 'base64url').toString()); } catch { return null; }
}

export async function memberRoutes(app: FastifyInstance) {
  const { db } = app;
  const staffOnly = { preHandler: requireStaff() };
  const desk = { preHandler: requireStaff('owner', 'manager', 'reception') };
  const managers = { preHandler: requireStaff('owner', 'manager') };

  // ---------------------------------------------------------------- unidades / config
  app.get('/api/units', staffOnly, async (req) =>
    db.withTenant(req.staff!.tenantId, (sql) => sql.query(`SELECT id, name, address, capacity FROM units ORDER BY name`)));

  app.get('/api/settings', managers, async (req) =>
    db.withTenant(req.staff!.tenantId, (sql) => sql.one(`SELECT name, grace_days, terms_version, plan_tier, timezone FROM tenants`)));

  app.patch('/api/settings', { preHandler: requireStaff('owner') }, async (req) => {
    const body = z.object({ graceDays: z.number().int().min(0).max(60) }).parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const before = await sql.one(`SELECT grace_days FROM tenants`);
      await sql.query(`UPDATE tenants SET grace_days = $1`, [body.graceDays]);
      await audit(sql, req, 'config.carencia_alterada', 'tenant', null, { de: before.grace_days, para: body.graceDays });
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- planos
  app.get('/api/plans', staffOnly, async (req) =>
    db.withTenant(req.staff!.tenantId, (sql) => sql.query(
      `SELECT p.*, u.name AS unit_name,
              (SELECT count(*) FROM memberships ms WHERE ms.plan_id = p.id AND ms.status = 'active')::int AS active_members
         FROM plans p LEFT JOIN units u ON u.id = p.unit_id ORDER BY p.active DESC, p.unit_id NULLS FIRST, p.price_cents`)));

  const planSchema = z.object({
    name: z.string().trim().min(2).max(80),
    unitId: z.uuid().nullable(),
    priceCents: z.number().int().positive(),
    intervalMonths: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]),
    enrollmentFeeCents: z.number().int().min(0).default(0),
  });
  app.post('/api/plans', managers, async (req) => {
    const b = planSchema.parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const p = await sql.one(
        `INSERT INTO plans (tenant_id, unit_id, name, price_cents, interval_months, enrollment_fee_cents)
         VALUES (current_tenant(), $1, $2, $3, $4, $5) RETURNING *`, [b.unitId, b.name, b.priceCents, b.intervalMonths, b.enrollmentFeeCents]);
      await audit(sql, req, 'plano.criado', 'plan', p.id, b);
      return p;
    });
  });
  // Alterar o preço NÃO muda matrículas existentes (o preço fica congelado na matrícula)
  app.patch('/api/plans/:id', managers, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const b = z.object({ active: z.boolean().optional(), priceCents: z.number().int().positive().optional(), name: z.string().trim().min(2).optional() }).parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const p = await sql.one(
        `UPDATE plans SET active = coalesce($2, active), price_cents = coalesce($3, price_cents), name = coalesce($4, name)
          WHERE id = $1 RETURNING *`, [id, b.active ?? null, b.priceCents ?? null, b.name ?? null]);
      await audit(sql, req, 'plano.alterado', 'plan', id, b);
      return p;
    });
  });

  // ---------------------------------------------------------------- alunos
  app.get('/api/members', staffOnly, async (req) => {
    const q = z.object({
      q: z.string().trim().max(80).optional(),
      unitId: z.uuid().optional(),
      status: z.enum(['all', 'active', 'frozen', 'cancelled', 'overdue']).default('all'),
      cursor: z.string().optional(),
      limit: z.coerce.number().int().min(1).max(100).default(30),
    }).parse(req.query);
    assertUnit(req, q.unitId);
    const today = staffToday(req);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const where: string[] = [];
      const params: unknown[] = [today];
      const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
      if (q.unitId) where.push(`mb.home_unit_id = ${p(q.unitId)}`);
      else if (req.staff!.unitIds) where.push(`mb.home_unit_id = ANY(${p(req.staff!.unitIds)}::uuid[])`);
      if (q.q) {
        const digits = onlyDigits(q.q);
        if (digits.length >= 3 && digits.length === q.q.replace(/[.\-\s]/g, '').length) where.push(`mb.cpf LIKE ${p(digits + '%')}`);
        else where.push(`f_norm(mb.name) LIKE '%' || f_norm(${p(q.q)}) || '%'`);
      }
      if (q.status === 'active') where.push(`ms.status = 'active'`);
      if (q.status === 'frozen') where.push(`ms.status = 'frozen'`);
      if (q.status === 'cancelled') where.push(`ms.id IS NULL`);
      if (q.status === 'overdue') where.push(`od.overdue_count > 0`);
      const filterSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const base = `
        FROM members mb
        JOIN units u ON u.id = mb.home_unit_id
        LEFT JOIN memberships ms ON ms.member_id = mb.id AND ms.status IN ('active','frozen')
        LEFT JOIN plans pl ON pl.id = ms.plan_id
        LEFT JOIN LATERAL (
          SELECT count(*)::int AS overdue_count, coalesce(sum(i.amount_cents - i.paid_cents),0)::int AS overdue_cents
            FROM invoices i WHERE i.member_id = mb.id AND i.status = 'open' AND i.due_date < $1::date) od ON true`;

      const cur = decodeCursor(q.cursor);
      const cursorSql = cur ? `${where.length ? 'AND' : 'WHERE'} (mb.name, mb.id) > (${p(cur[0])}, ${p(cur[1])}::uuid)` : '';
      const rows = await sql.query<any>(
        `SELECT mb.id, mb.name, mb.cpf, mb.phone, u.name AS unit, ms.status, pl.name AS plan, od.overdue_count, od.overdue_cents,
                (SELECT max(c.checked_in_at) FROM checkins c WHERE c.member_id = mb.id) AS last_checkin
         ${base} ${filterSql} ${cursorSql}
         ORDER BY mb.name, mb.id LIMIT ${q.limit + 1}`, params,
      );
      const hasMore = rows.length > q.limit;
      const items = rows.slice(0, q.limit);
      let total: number | undefined;
      if (!cur) {
        const countParams = params.slice(0, params.length);
        total = (await sql.one<{ n: number }>(`SELECT count(*)::int AS n ${base} ${filterSql}`, countParams)).n;
      }
      const last = items[items.length - 1];
      return { items, total, nextCursor: hasMore && last ? encodeCursor(last.name, last.id) : null };
    });
  });

  app.post('/api/members', desk, async (req) => {
    const body = memberSchema.extend({ enrollment: enrollmentSchema.optional() }).parse(req.body);
    assertUnit(req, body.homeUnitId);
    checkMinor(body, staffToday(req));
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const dup = await sql.maybe(`SELECT id, name FROM members WHERE cpf = $1`, [body.cpf]);
      if (dup) throw new BusinessError('cpf_duplicado', `Já existe um aluno com este CPF: ${dup.name}`);
      const m = await sql.one<{ id: string }>(
        `INSERT INTO members (tenant_id, home_unit_id, name, cpf, email, phone, birth_date, guardian_name, guardian_cpf, medical_cert_until, notes, totp_secret)
         VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [body.homeUnitId, body.name, body.cpf, body.email ?? null, body.phone, body.birthDate ?? null, body.guardianName,
          body.guardianCpf, body.medicalCertUntil ?? null, body.notes, newSecret()],
      );
      await audit(sql, req, 'aluno.criado', 'member', m.id, { name: body.name });
      let membershipId: string | undefined;
      if (body.enrollment) membershipId = await enroll(sql, req, m.id, body.enrollment);
      return { id: m.id, membershipId };
    });
  });

  app.get('/api/members/:id', staffOnly, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const today = staffToday(req);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const member = await sql.one<any>(
        `SELECT mb.id, mb.name, mb.cpf, mb.email, mb.phone, to_char(mb.birth_date,'YYYY-MM-DD') AS birth_date, mb.guardian_name, mb.guardian_cpf,
                to_char(mb.medical_cert_until,'YYYY-MM-DD') AS medical_cert_until, mb.notes, mb.home_unit_id, u.name AS unit, mb.created_at, mb.source
           FROM members mb JOIN units u ON u.id = mb.home_unit_id WHERE mb.id = $1`, [id]);
      assertUnit(req, member.home_unit_id);
      const memberships = await sql.query(
        `SELECT ms.id, ms.status, to_char(ms.start_date,'YYYY-MM-DD') AS start_date, ms.billing_day, ms.price_cents, ms.discount_cents,
                to_char(ms.frozen_from,'YYYY-MM-DD') AS frozen_from, to_char(ms.frozen_until,'YYYY-MM-DD') AS frozen_until,
                ms.cancelled_at, ms.cancel_reason, ms.terms_version, ms.terms_accepted_at,
                p.name AS plan, p.interval_months, coalesce(u.name, 'Todas as unidades') AS plan_scope
           FROM memberships ms JOIN plans p ON p.id = ms.plan_id LEFT JOIN units u ON u.id = p.unit_id
          WHERE ms.member_id = $1 ORDER BY ms.created_at DESC`, [id]);
      const invoices = await sql.query(
        `SELECT id, kind, to_char(period_start,'YYYY-MM-DD') AS period_start, to_char(period_end,'YYYY-MM-DD') AS period_end,
                to_char(due_date,'YYYY-MM-DD') AS due_date, amount_cents, paid_cents, status, paid_at,
                (status = 'open' AND due_date < $2::date) AS overdue
           FROM invoices WHERE member_id = $1 ORDER BY due_date DESC, kind LIMIT 36`, [id, today]);
      const checkins = await sql.query(
        `SELECT c.id, c.checked_in_at, c.source, c.override_reason, u.name AS unit
           FROM checkins c JOIN units u ON u.id = c.unit_id WHERE c.member_id = $1 ORDER BY c.checked_in_at DESC LIMIT 20`, [id]);
      const stats = await sql.one(
        `SELECT count(*) FILTER (WHERE checked_in_at > now() - interval '30 days')::int AS last30,
                count(*)::int AS total FROM checkins WHERE member_id = $1`, [id]);
      const debt = await memberDebt(sql, id, today);
      return { member, memberships, invoices, checkins, stats, debt };
    });
  });

  app.patch('/api/members/:id', desk, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const body = memberSchema.partial().omit({ cpf: true }).parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const cur = await sql.one<any>(`SELECT home_unit_id, to_char(birth_date,'YYYY-MM-DD') AS birth_date, guardian_name, guardian_cpf FROM members WHERE id = $1`, [id]);
      assertUnit(req, cur.home_unit_id);
      if (body.homeUnitId) assertUnit(req, body.homeUnitId);
      checkMinor({
        birthDate: body.birthDate !== undefined ? body.birthDate : cur.birth_date,
        guardianName: body.guardianName !== undefined ? body.guardianName : cur.guardian_name,
        guardianCpf: body.guardianCpf !== undefined ? body.guardianCpf : cur.guardian_cpf,
      }, staffToday(req));
      const map: Record<string, string> = {
        name: 'name', email: 'email', phone: 'phone', birthDate: 'birth_date', guardianName: 'guardian_name',
        guardianCpf: 'guardian_cpf', medicalCertUntil: 'medical_cert_until', homeUnitId: 'home_unit_id', notes: 'notes',
      };
      const sets: string[] = [];
      const params: unknown[] = [id];
      for (const [k, col] of Object.entries(map)) {
        if ((body as any)[k] !== undefined) { params.push((body as any)[k]); sets.push(`${col} = $${params.length}`); }
      }
      if (!sets.length) return { ok: true };
      await sql.query(`UPDATE members SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, params);
      await audit(sql, req, 'aluno.alterado', 'member', id, Object.keys(body));
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- matrículas
  app.post('/api/members/:id/memberships', desk, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const body = enrollmentSchema.parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const m = await sql.one(`SELECT home_unit_id FROM members WHERE id = $1`, [id]);
      assertUnit(req, m.home_unit_id);
      const current = await sql.maybe(`SELECT id FROM memberships WHERE member_id = $1 AND status IN ('active','frozen')`, [id]);
      if (current) throw new BusinessError('matricula_vigente', 'O aluno já tem uma matrícula vigente. Cancele-a antes de trocar de plano.');
      return { id: await enroll(sql, req, id, body) };
    });
  });

  async function loadMembership(sql: Sql, req: FastifyRequest, id: string) {
    const ms = await sql.one(`SELECT ms.id, mb.home_unit_id FROM memberships ms JOIN members mb ON mb.id = ms.member_id WHERE ms.id = $1`, [id]);
    assertUnit(req, ms.home_unit_id);
  }

  app.post('/api/memberships/:id/freeze', desk, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const b = z.object({ from: isoDate, until: isoDate, reason: z.string().trim().min(3).max(200) }).parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      await loadMembership(sql, req, id);
      const r = await freezeMembership(sql, id, b.from, b.until);
      await audit(sql, req, 'matricula.trancada', 'membership', id, { ...b, ...r });
      return r;
    });
  });

  app.post('/api/memberships/:id/unfreeze', desk, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      await loadMembership(sql, req, id);
      await unfreezeMembership(sql, id);
      await generateInvoicesForMembership(sql, id, staffToday(req));
      await audit(sql, req, 'matricula.destrancada', 'membership', id);
      return { ok: true };
    });
  });

  app.post('/api/memberships/:id/cancel', desk, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const b = z.object({ reason: z.string().trim().min(3, 'Informe o motivo').max(300) }).parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      await loadMembership(sql, req, id);
      const r = await cancelMembership(sql, id, b.reason, staffToday(req));
      await audit(sql, req, 'matricula.cancelada', 'membership', id, { ...b, ...r });
      return r;
    });
  });
}

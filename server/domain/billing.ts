import type { Sql } from '../db/index.ts';
import { addDays, addMonthsOnDay, toISODate, type ISODate } from '../lib/dates.ts';

export class BusinessError extends Error {
  statusCode = 422;
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Quantos dias antes do vencimento a cobrança é emitida (para o aluno pagar adiantado). */
export const INVOICE_HORIZON_DAYS = 10;

interface MembershipRow {
  id: string;
  member_id: string;
  status: 'active' | 'frozen' | 'cancelled';
  start_date: unknown;
  billing_day: number;
  price_cents: number;
  discount_cents: number;
  frozen_from: unknown;
  frozen_until: unknown;
  cancelled_at: unknown;
  interval_months: number;
  plan_name: string;
  last_period: unknown;
  billing_from: unknown;
}

/**
 * Início do período k de uma matrícula. O período 0 começa na data da matrícula;
 * os seguintes caem no dia de vencimento, limitado ao fim do mês
 * (matrícula no dia 31 vence em 28/29 de fevereiro, e volta ao 31 em março).
 */
export function periodStart(startDate: ISODate, billingDay: number, intervalMonths: number, k: number): ISODate {
  if (k === 0) return startDate;
  return addMonthsOnDay(startDate, k * intervalMonths, billingDay);
}

/**
 * Gera as cobranças que faltam para uma matrícula até hoje + horizonte.
 * Idempotente: a chave única (membership_id, kind, period_start) faz com que
 * rodar duas vezes, ou em paralelo, nunca duplique cobrança.
 */
export async function generateInvoicesFor(sql: Sql, m: MembershipRow, today: ISODate): Promise<number> {
  if (m.status === 'cancelled') return 0;
  const start = toISODate(m.start_date);
  const limit = addDays(today, INVOICE_HORIZON_DAYS);
  const last = m.last_period ? toISODate(m.last_period) : null;
  const frozenFrom = m.frozen_from ? toISODate(m.frozen_from) : null;
  const frozenUntil = m.frozen_until ? toISODate(m.frozen_until) : null;
  const billingFrom = m.billing_from ? toISODate(m.billing_from) : null;
  const amount = m.price_cents - m.discount_cents;
  let created = 0;

  for (let k = 0; k < 600; k++) {
    const ps = periodStart(start, m.billing_day, m.interval_months, k);
    if (ps > limit) break;
    if (last && ps <= last) continue;
    // migração: matrícula antiga importada não pode gerar meses passados "em aberto"
    if (billingFrom && ps < billingFrom) continue;
    if (m.status === 'frozen' && frozenFrom && frozenUntil && ps >= frozenFrom && ps <= frozenUntil) continue;
    const pe = addDays(periodStart(start, m.billing_day, m.interval_months, k + 1), -1);
    const rows = await sql.query(
      `INSERT INTO invoices (tenant_id, membership_id, member_id, kind, period_start, period_end, due_date, amount_cents)
       VALUES (current_tenant(), $1, $2, 'recurring', $3, $4, $3, $5)
       ON CONFLICT (membership_id, kind, period_start) DO NOTHING RETURNING id`,
      [m.id, m.member_id, ps, pe, amount],
    );
    created += rows.length;
  }
  return created;
}

const MEMBERSHIP_SELECT = `
  SELECT ms.id, ms.member_id, ms.status, ms.start_date, ms.billing_day, ms.price_cents, ms.discount_cents,
         ms.frozen_from, ms.frozen_until, ms.cancelled_at, ms.billing_from, p.interval_months, p.name AS plan_name,
         (SELECT max(i.period_start) FROM invoices i WHERE i.membership_id = ms.id AND i.kind = 'recurring') AS last_period
    FROM memberships ms JOIN plans p ON p.id = ms.plan_id`;

/** Rotina de cobrança da academia inteira. Segura para rodar a qualquer momento. */
export async function generateAllInvoices(sql: Sql, today: ISODate) {
  const list = await sql.query<MembershipRow>(`${MEMBERSHIP_SELECT} WHERE ms.status IN ('active','frozen')`);
  let created = 0;
  for (const m of list) created += await generateInvoicesFor(sql, m, today);
  return { memberships: list.length, created };
}

export async function generateInvoicesForMembership(sql: Sql, membershipId: string, today: ISODate) {
  const m = await sql.one<MembershipRow>(`${MEMBERSHIP_SELECT} WHERE ms.id = $1`, [membershipId]);
  return generateInvoicesFor(sql, m, today);
}

export interface PaymentInput {
  invoiceId: string;
  amountCents: number;
  method: 'pix' | 'card' | 'boleto' | 'cash' | 'pos';
  source: 'provider' | 'manual';
  idempotencyKey: string;
  staffId?: string | null;
}

/**
 * Registra um pagamento. Idempotente pela chave (webhook repetido, clique
 * duplo no botão "receber"). Pagamento em cobrança cancelada é aceito
 * (o dinheiro entrou) mas aparece na conciliação para a dona decidir.
 */
export async function applyPayment(sql: Sql, p: PaymentInput) {
  if (!Number.isInteger(p.amountCents) || p.amountCents <= 0) throw new BusinessError('valor_invalido', 'Valor inválido');
  const inv = await sql.maybe<{ id: string; status: string; amount_cents: number }>(
    `SELECT id, status, amount_cents FROM invoices WHERE id = $1 FOR UPDATE`, [p.invoiceId],
  );
  if (!inv) throw new BusinessError('cobranca_inexistente', 'Cobrança não encontrada');

  const ins = await sql.query(
    `INSERT INTO payments (tenant_id, invoice_id, amount_cents, method, source, idempotency_key, received_by)
     VALUES (current_tenant(), $1, $2, $3, $4, $5, $6)
     ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id`,
    [p.invoiceId, p.amountCents, p.method, p.source, p.idempotencyKey, p.staffId ?? null],
  );
  if (ins.length === 0) return { duplicate: true, invoiceStatus: inv.status };

  const { total } = await sql.one<{ total: number }>(
    `SELECT coalesce(sum(amount_cents), 0)::int AS total FROM payments WHERE invoice_id = $1`, [p.invoiceId],
  );
  const becomesPaid = inv.status === 'open' && total >= inv.amount_cents;
  await sql.query(
    `UPDATE invoices SET paid_cents = $2,
            status = CASE WHEN $3 THEN 'paid' ELSE status END,
            paid_at = CASE WHEN $3 THEN now() ELSE paid_at END
      WHERE id = $1`,
    [p.invoiceId, total, becomesPaid],
  );
  return { duplicate: false, paymentId: (ins[0] as any).id as string, invoiceStatus: becomesPaid ? 'paid' : inv.status, paidCents: total };
}

/** Situação financeira do aluno, usada no check-in e na ficha. */
export async function memberDebt(sql: Sql, memberId: string, today: ISODate) {
  return sql.one<{ overdue_count: number; overdue_cents: number; oldest_due: string | null }>(
    `SELECT count(*)::int AS overdue_count,
            coalesce(sum(amount_cents - paid_cents), 0)::int AS overdue_cents,
            to_char(min(due_date), 'YYYY-MM-DD') AS oldest_due
       FROM invoices WHERE member_id = $1 AND status = 'open' AND due_date < $2::date`,
    [memberId, today],
  );
}

export async function freezeMembership(sql: Sql, id: string, from: ISODate, until: ISODate) {
  if (until < from) throw new BusinessError('periodo_invalido', 'A data final do trancamento é anterior à inicial');
  const ms = await sql.one<{ status: string }>(`SELECT status FROM memberships WHERE id = $1 FOR UPDATE`, [id]);
  if (ms.status !== 'active') throw new BusinessError('status_invalido', 'Só é possível trancar uma matrícula ativa');
  await sql.query(`UPDATE memberships SET status = 'frozen', frozen_from = $2, frozen_until = $3 WHERE id = $1`, [id, from, until]);
  // cobranças ainda abertas cujo período começa dentro do trancamento deixam de valer
  const cancelled = await sql.query(
    `UPDATE invoices SET status = 'cancelled'
      WHERE membership_id = $1 AND status = 'open' AND paid_cents = 0 AND kind = 'recurring'
        AND period_start BETWEEN $2 AND $3 RETURNING id`, [id, from, until],
  );
  return { cancelledInvoices: cancelled.length };
}

export async function unfreezeMembership(sql: Sql, id: string) {
  const ms = await sql.one<{ status: string }>(`SELECT status FROM memberships WHERE id = $1 FOR UPDATE`, [id]);
  if (ms.status !== 'frozen') throw new BusinessError('status_invalido', 'A matrícula não está trancada');
  await sql.query(`UPDATE memberships SET status = 'active' WHERE id = $1`, [id]);
}

/**
 * Cancelamento sem burocracia: cobranças futuras em aberto são canceladas;
 * cobranças já vencidas continuam devidas (a regra de multa é da academia).
 */
export async function cancelMembership(sql: Sql, id: string, reason: string, today: ISODate) {
  const ms = await sql.one<{ status: string }>(`SELECT status FROM memberships WHERE id = $1 FOR UPDATE`, [id]);
  if (ms.status === 'cancelled') throw new BusinessError('status_invalido', 'Matrícula já cancelada');
  await sql.query(
    `UPDATE memberships SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2 WHERE id = $1`, [id, reason],
  );
  const cancelled = await sql.query(
    `UPDATE invoices SET status = 'cancelled'
      WHERE membership_id = $1 AND status = 'open' AND paid_cents = 0 AND due_date >= $2 RETURNING id`, [id, today],
  );
  return { cancelledInvoices: cancelled.length };
}

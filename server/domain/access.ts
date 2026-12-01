import type { Sql } from '../db/index.ts';
import { memberDebt, BusinessError } from './billing.ts';
import { addDays, diffDays, toISODate, type ISODate } from '../lib/dates.ts';
import { verifyTotp } from '../lib/totp.ts';

/** Passagens repetidas dentro deste intervalo não contam de novo (evita inflar o BI). */
export const DEDUPE_MINUTES = 90;

export type DenyReason = 'sem_matricula' | 'trancada' | 'unidade_nao_coberta' | 'inadimplente';

const MESSAGES: Record<DenyReason, string> = {
  sem_matricula: 'Aluno sem matrícula ativa',
  trancada: 'Matrícula trancada',
  unidade_nao_coberta: 'O plano do aluno não cobre esta unidade',
  inadimplente: 'Mensalidade em atraso além da carência',
};
// O que a recepção pode liberar manualmente (com justificativa registrada)
const OVERRIDABLE: DenyReason[] = ['inadimplente', 'unidade_nao_coberta', 'trancada'];

export interface AccessDecision {
  allowed: boolean;
  reason?: DenyReason;
  message: string;
  overridable: boolean;
  warnings: string[];
  member: { id: string; name: string; home_unit: string };
  membership?: { id: string; plan: string; status: string };
  debt: { overdue_count: number; overdue_cents: number; oldest_due: string | null };
}

export async function evaluateAccess(
  sql: Sql, memberId: string, unitId: string, today: ISODate, graceDays: number,
): Promise<AccessDecision> {
  const m = await sql.maybe<any>(
    `SELECT mb.id, mb.name, mb.medical_cert_until, u.name AS home_unit,
            ms.id AS ms_id, ms.status AS ms_status, ms.frozen_until, p.name AS plan_name, p.unit_id AS plan_unit
       FROM members mb
       JOIN units u ON u.id = mb.home_unit_id
       LEFT JOIN memberships ms ON ms.member_id = mb.id AND ms.status IN ('active','frozen')
       LEFT JOIN plans p ON p.id = ms.plan_id
      WHERE mb.id = $1`, [memberId],
  );
  if (!m) throw new BusinessError('aluno_inexistente', 'Aluno não encontrado');

  const debt = await memberDebt(sql, memberId, today);
  const warnings: string[] = [];
  if (m.medical_cert_until && toISODate(m.medical_cert_until) < today) warnings.push('Atestado médico vencido');
  else if (m.medical_cert_until && diffDays(toISODate(m.medical_cert_until), today) <= 15) warnings.push('Atestado vence em breve');
  if (debt.overdue_count > 0) warnings.push(`${debt.overdue_count} cobrança(s) em atraso`);

  const base = {
    member: { id: m.id, name: m.name, home_unit: m.home_unit },
    membership: m.ms_id ? { id: m.ms_id, plan: m.plan_name, status: m.ms_status } : undefined,
    debt, warnings,
  };
  const deny = (reason: DenyReason): AccessDecision => ({
    ...base, allowed: false, reason, message: MESSAGES[reason], overridable: OVERRIDABLE.includes(reason),
  });

  if (!m.ms_id) return deny('sem_matricula');
  if (m.ms_status === 'frozen') return deny('trancada');
  if (m.plan_unit && m.plan_unit !== unitId) return deny('unidade_nao_coberta');
  if (debt.oldest_due && debt.oldest_due < addDays(today, -graceDays)) return deny('inadimplente');
  return { ...base, allowed: true, message: 'Acesso liberado', overridable: false };
}

export interface CheckinInput {
  memberId: string;
  unitId: string;
  source: 'qr' | 'code' | 'manual' | 'wellhub' | 'totalpass';
  staffId?: string | null;
  overrideReason?: string;
  today: ISODate;
  graceDays: number;
}

export async function registerCheckin(sql: Sql, input: CheckinInput) {
  const decision = await evaluateAccess(sql, input.memberId, input.unitId, input.today, input.graceDays);
  const override = input.overrideReason?.trim();
  if (!decision.allowed) {
    if (!override) return { ok: false as const, decision };
    if (!decision.overridable) throw new BusinessError('nao_liberavel', 'Este bloqueio não pode ser liberado pela recepção');
    if (override.length < 5) throw new BusinessError('justificativa_curta', 'Descreva o motivo da liberação');
  }

  const recent = await sql.maybe<{ checked_in_at: Date }>(
    `SELECT checked_in_at FROM checkins
      WHERE member_id = $1 AND checked_in_at > now() - make_interval(mins => $2)
      ORDER BY checked_in_at DESC LIMIT 1`, [input.memberId, DEDUPE_MINUTES],
  );
  if (recent) return { ok: true as const, duplicate: true, decision, checkedInAt: recent.checked_in_at };

  const row = await sql.one<{ id: string; checked_in_at: Date }>(
    `INSERT INTO checkins (tenant_id, unit_id, member_id, source, override_reason, staff_id)
     VALUES (current_tenant(), $1, $2, $3, $4, $5) RETURNING id, checked_in_at`,
    [input.unitId, input.memberId, input.source, decision.allowed ? null : override, input.staffId ?? null],
  );
  return { ok: true as const, duplicate: false, overridden: !decision.allowed, decision, checkinId: row.id, checkedInAt: row.checked_in_at };
}

/** QR do app: "AC1.<memberId>.<código>". */
export function parseQrPayload(payload: string) {
  const m = payload.trim().match(/^AC1\.([0-9a-f-]{36})\.(\d{6})$/i);
  return m ? { memberId: m[1], code: m[2] } : null;
}

export async function memberFromQr(sql: Sql, payload: string, now = Date.now()) {
  const parsed = parseQrPayload(payload);
  if (!parsed) throw new BusinessError('qr_invalido', 'QR code não reconhecido');
  const m = await sql.maybe<{ id: string; totp_secret: string }>(`SELECT id, totp_secret FROM members WHERE id = $1`, [parsed.memberId]);
  if (!m) throw new BusinessError('qr_invalido', 'QR code de outra academia ou aluno removido');
  if (!verifyTotp(m.totp_secret, parsed.code, now)) throw new BusinessError('qr_expirado', 'QR code expirado. Peça ao aluno para abrir o app de novo.');
  return m.id;
}

/**
 * Código de 6 dígitos digitado pela recepção (quando não há câmera).
 * Com muitos alunos pode haver colisão; nesse caso devolvemos os candidatos
 * para a recepção escolher pelo nome.
 */
export async function membersFromCode(sql: Sql, code: string, now = Date.now()) {
  if (!/^\d{6}$/.test(code)) throw new BusinessError('codigo_invalido', 'O código tem 6 dígitos');
  const rows = await sql.query<{ id: string; name: string; totp_secret: string }>(
    `SELECT mb.id, mb.name, mb.totp_secret FROM members mb
      WHERE EXISTS (SELECT 1 FROM memberships ms WHERE ms.member_id = mb.id AND ms.status IN ('active','frozen'))`,
  );
  return rows.filter((r) => verifyTotp(r.totp_secret, code, now)).map(({ id, name }) => ({ id, name }));
}

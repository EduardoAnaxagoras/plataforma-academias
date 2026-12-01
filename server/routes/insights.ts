import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireStaff, audit, staffToday } from '../app.ts';
import type { Sql } from '../db/index.ts';
import { addDays, type ISODate } from '../lib/dates.ts';

/** Treino médio estimado: quem entra numa hora ainda está no salão ~metade da hora seguinte. */
const STAY_CARRYOVER = 0.6;
/** Acima disso, um instrutor não consegue acompanhar os alunos com qualidade. */
export const STUDENTS_PER_INSTRUCTOR_LIMIT = 25;
const HOURS = Array.from({ length: 17 }, (_, i) => i + 6); // 6h às 22h

export async function occupancyMatrix(sql: Sql, unitId: string, today: ISODate, days: number, tz: string) {
  const from = addDays(today, -days);
  const rows = await sql.query<{ wd: number; h: number; n: number }>(
    `SELECT extract(dow FROM checked_in_at AT TIME ZONE $3)::int AS wd, extract(hour FROM checked_in_at AT TIME ZONE $3)::int AS h, count(*)::int AS n
       FROM checkins WHERE unit_id = $1 AND checked_in_at >= ($2::date::timestamp AT TIME ZONE $3) AND checked_in_at < ($4::date::timestamp AT TIME ZONE $3)
      GROUP BY 1, 2`, [unitId, from, tz, today]);
  // quantas vezes cada dia da semana aparece no intervalo (para tirar a média)
  const wdCount = Array(7).fill(0);
  for (let i = 1; i <= days; i++) wdCount[new Date(addDays(today, -i) + 'T12:00:00Z').getUTCDay()]++;
  const entries = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const r of rows) entries[r.wd][r.h] = r.n / Math.max(1, wdCount[r.wd]);
  const presence = entries.map((row) => row.map((v, h) => v + (h > 0 ? row[h - 1] * STAY_CARRYOVER : 0)));

  const shifts = await sql.query<{ weekday: number; start_h: number; end_h: number; staff_id: string; name: string }>(
    `SELECT sh.weekday, extract(hour FROM sh.start_time)::int AS start_h, extract(hour FROM sh.end_time)::int AS end_h, st.id AS staff_id, st.name
       FROM staff_shifts sh JOIN staff st ON st.id = sh.staff_id WHERE sh.unit_id = $1 AND st.role = 'instructor' AND st.active`, [unitId]);
  const staffing = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => [] as string[]));
  for (const s of shifts) for (let h = s.start_h; h < s.end_h; h++) staffing[s.weekday][h].push(s.name);
  return { entries, presence, staffing, shifts };
}

export async function insightRoutes(app: FastifyInstance) {
  const { db } = app;
  const managers = { preHandler: requireStaff('owner', 'manager') };

  app.get('/api/dashboard', managers, async (req) => {
    const q = z.object({ unitId: z.uuid().optional() }).parse(req.query);
    const today = staffToday(req);
    const tz = req.staff!.timezone;
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const u = q.unitId ? 'AND mb.home_unit_id = $2' : '';
      const params = q.unitId ? [today, q.unitId] : [today];
      const kpis = await sql.one(
        `SELECT
           (SELECT count(*) FROM memberships ms JOIN members mb ON mb.id = ms.member_id WHERE ms.status = 'active' ${u})::int AS active,
           (SELECT count(*) FROM memberships ms JOIN members mb ON mb.id = ms.member_id WHERE ms.status = 'frozen' ${u})::int AS frozen,
           (SELECT coalesce(sum((ms.price_cents - ms.discount_cents) / p.interval_months), 0) FROM memberships ms JOIN plans p ON p.id = ms.plan_id
              JOIN members mb ON mb.id = ms.member_id WHERE ms.status = 'active' ${u})::int AS mrr_cents,
           (SELECT count(DISTINCT i.member_id) FROM invoices i JOIN members mb ON mb.id = i.member_id WHERE i.status = 'open' AND i.due_date < $1::date ${u})::int AS overdue_members,
           (SELECT coalesce(sum(i.amount_cents - i.paid_cents), 0) FROM invoices i JOIN members mb ON mb.id = i.member_id WHERE i.status = 'open' AND i.due_date < $1::date ${u})::int AS overdue_cents,
           (SELECT count(*) FROM memberships ms JOIN members mb ON mb.id = ms.member_id WHERE ms.start_date >= date_trunc('month', $1::date) ${u})::int AS new_this_month,
           (SELECT count(*) FROM memberships ms JOIN members mb ON mb.id = ms.member_id WHERE ms.cancelled_at >= date_trunc('month', $1::date) ${u})::int AS cancelled_this_month,
           (SELECT count(*) FROM checkins c WHERE c.checked_in_at > now() - interval '30 days' ${q.unitId ? 'AND c.unit_id = $2' : ''})::int AS checkins_30d,
           (SELECT coalesce(sum(i.amount_cents - i.paid_cents), 0) FROM invoices i JOIN members mb ON mb.id = i.member_id WHERE i.status = 'open' AND i.due_date BETWEEN $1::date AND $1::date + 7 ${u})::int AS due_next_7d_cents`,
        params);

      const revenue = await sql.query(
        `SELECT to_char(date_trunc('month', p.created_at AT TIME ZONE ${q.unitId ? '$3' : '$2'}), 'YYYY-MM') AS month, sum(p.amount_cents)::int AS cents, count(*)::int AS payments
           FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN members mb ON mb.id = i.member_id
          WHERE p.created_at >= date_trunc('month', $1::date) - interval '11 months' ${u}
          GROUP BY 1 ORDER BY 1`, [...params, tz]);

      const byUnit = await sql.query(
        `SELECT un.id, un.name, un.capacity,
                (SELECT count(*) FROM memberships ms JOIN members mb ON mb.id = ms.member_id WHERE ms.status = 'active' AND mb.home_unit_id = un.id)::int AS active,
                (SELECT count(DISTINCT i.member_id) FROM invoices i JOIN members mb ON mb.id = i.member_id
                  WHERE i.status = 'open' AND i.due_date < $1::date AND mb.home_unit_id = un.id)::int AS overdue_members,
                (SELECT count(*) FROM checkins c WHERE c.unit_id = un.id AND c.checked_in_at > now() - interval '30 days')::int AS checkins_30d
           FROM units un ORDER BY un.name`, [today]);

      const methods = await sql.query(
        `SELECT p.method, sum(p.amount_cents)::int AS cents FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN members mb ON mb.id = i.member_id
          WHERE p.created_at > $1::date - 30 ${u} GROUP BY 1 ORDER BY 2 DESC`, params);

      const alerts: { level: 'alta' | 'media'; text: string; link?: string }[] = [];
      const absences = await sql.query(
        `SELECT a.date, st.name, a.reason FROM staff_absences a JOIN staff st ON st.id = a.staff_id
          WHERE a.date BETWEEN $1::date AND $1::date + 7
            ${q.unitId ? 'AND EXISTS (SELECT 1 FROM staff_shifts sh WHERE sh.staff_id = a.staff_id AND sh.unit_id = $2)' : ''}
          ORDER BY a.date`, params);
      for (const a of absences) alerts.push({ level: 'media', text: `${a.name} avisou ausência em ${new Date(a.date).toLocaleDateString('pt-BR', { timeZone: 'UTC', weekday: 'long', day: '2-digit', month: '2-digit' })}${a.reason ? ` (${a.reason})` : ''}`, link: '/lotacao' });
      const certs = await sql.one(
        `SELECT count(*)::int AS n FROM members mb JOIN memberships ms ON ms.member_id = mb.id AND ms.status = 'active'
          WHERE mb.medical_cert_until < $1::date ${u}`, params);
      if (certs.n > 0) alerts.push({ level: 'media', text: `${certs.n} alunos ativos com atestado médico vencido`, link: '/alunos' });
      const lost = await sql.one<{ n: number; cents: number }>(
        `SELECT count(*)::int AS n, coalesce(sum(acc.payout_cents), 0)::int AS cents
           FROM aggregator_checkins ac JOIN aggregator_accounts acc ON acc.unit_id = ac.unit_id AND acc.provider = ac.provider
          WHERE ac.status = 'expired' AND ac.received_at > $1::date - 7 ${q.unitId ? 'AND ac.unit_id = $2' : ''}`, params);
      if (lost.n > 0) alerts.unshift({ level: 'alta', text: `${lost.n} visita(s) de Wellhub/TotalPass expiraram sem validação nos últimos 7 dias (≈ ${(lost.cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} que não serão repassados)`, link: '/agregadores' });
      const stale = await sql.one<{ n: number }>(
        `SELECT count(DISTINCT w.member_id)::int AS n FROM workouts w JOIN members mb ON mb.id = w.member_id
           JOIN memberships ms ON ms.member_id = mb.id AND ms.status = 'active'
          WHERE w.active AND w.review_due < $1::date ${u}`, params);
      if (stale.n > 0) alerts.push({ level: 'media', text: `${stale.n} alunos ativos com ficha de treino vencida: hora de reavaliar`, link: '/alunos' });

      return { today, kpis, revenue, byUnit, methods, alerts };
    });
  });

  app.get('/api/occupancy', managers, async (req) => {
    const q = z.object({ unitId: z.uuid(), days: z.coerce.number().int().min(14).max(180).default(60) }).parse(req.query);
    const today = staffToday(req);
    const tz = req.staff!.timezone;
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const unit = await sql.one(`SELECT id, name, capacity FROM units WHERE id = $1`, [q.unitId]);
      const m = await occupancyMatrix(sql, q.unitId, today, q.days, tz);

      const slots: { weekday: number; hour: number; presence: number; instructors: number; ratio: number | null; level: 'ok' | 'atencao' | 'critico' }[] = [];
      const insights: { level: 'alta' | 'media' | 'info'; text: string }[] = [];
      for (let wd = 0; wd < 7; wd++) for (const h of HOURS) {
        const pres = m.presence[wd][h];
        const inst = m.staffing[wd][h].length;
        const ratio = inst ? pres / inst : null;
        const level = (inst === 0 && pres >= 5) || (ratio !== null && ratio > STUDENTS_PER_INSTRUCTOR_LIMIT * 1.3) ? 'critico'
          : ratio !== null && ratio > STUDENTS_PER_INSTRUCTOR_LIMIT ? 'atencao' : 'ok';
        slots.push({ weekday: wd, hour: h, presence: Math.round(pres * 10) / 10, instructors: inst, ratio: ratio && Math.round(ratio * 10) / 10, level });
      }
      const WD = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
      const critical = slots.filter((s) => s.level === 'critico').sort((a, b) => b.presence - a.presence);
      const grouped = new Map<string, number[]>();
      for (const s of critical) {
        const k = `${s.hour}`;
        grouped.set(k, [...(grouped.get(k) ?? []), s.weekday]);
      }
      for (const [h, wds] of [...grouped.entries()].slice(0, 4)) {
        const sample = critical.find((s) => String(s.hour) === h)!;
        insights.push({ level: 'alta', text: `${h}h às ${+h + 1}h (${[...wds].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((w) => WD[w]).join(', ')}): ~${Math.round(sample.presence)} alunos ${sample.instructors ? `para ${sample.instructors} instrutor(es)` : 'sem instrutor na escala'}. Vale reforçar a escala.` });
      }
      // horários vazios com instrutor escalado (onde dá para economizar)
      const idle = slots.filter((s) => s.instructors >= 2 && s.presence < 6 && s.weekday >= 1 && s.weekday <= 5);
      if (idle.length) {
        const hrs = [...new Set(idle.map((s) => s.hour))].sort((a, b) => a - b);
        insights.push({ level: 'info', text: `Movimento baixo com 2+ instrutores às ${hrs.map((h) => `${h}h`).join(', ')} em dias úteis: espaço para remanejar a escala.` });
      }
      // pico absoluto
      const peak = [...slots].sort((a, b) => b.presence - a.presence)[0];
      if (peak) insights.push({ level: 'info', text: `Pico da unidade: ${WD[peak.weekday]} às ${peak.hour}h, com ~${Math.round(peak.presence)} pessoas no salão${unit.capacity ? ` (${Math.round((peak.presence / unit.capacity) * 100)}% da capacidade)` : ''}.` });

      // ausências avisadas x lotação prevista
      const absences = await sql.query<any>(
        `SELECT to_char(a.date,'YYYY-MM-DD') AS date, a.reason, st.id AS staff_id, st.name
           FROM staff_absences a JOIN staff st ON st.id = a.staff_id
          WHERE a.date BETWEEN $1::date AND $1::date + 14
            AND EXISTS (SELECT 1 FROM staff_shifts sh WHERE sh.staff_id = st.id AND sh.unit_id = $2) ORDER BY a.date`, [today, q.unitId]);
      const absenceImpact = absences.map((a) => {
        const wd = new Date(a.date + 'T12:00:00Z').getUTCDay();
        const affected = m.shifts.filter((s) => s.staff_id === a.staff_id && s.weekday === wd);
        const hours: { hour: number; presence: number; remaining: number }[] = [];
        for (const s of affected) for (let h = s.start_h; h < s.end_h; h++) {
          hours.push({ hour: h, presence: Math.round(m.presence[wd][h]), remaining: m.staffing[wd][h].length - 1 });
        }
        const worst = [...hours].sort((x, y) => (y.presence / Math.max(1, y.remaining)) - (x.presence / Math.max(1, x.remaining)))[0];
        return { ...a, weekday: wd, hours, worst };
      });
      for (const a of absenceImpact) {
        if (a.worst && (a.worst.remaining === 0 || a.worst.presence / a.worst.remaining > STUDENTS_PER_INSTRUCTOR_LIMIT)) {
          insights.unshift({ level: 'alta', text: `${a.name} falta em ${a.date.split('-').reverse().join('/')}: às ${a.worst.hour}h a previsão é de ~${a.worst.presence} alunos com ${a.worst.remaining === 0 ? 'nenhum instrutor' : `${a.worst.remaining} instrutor(es)`}. Precisa de cobertura.` });
        }
      }
      return { unit, days: q.days, hours: HOURS, limit: STUDENTS_PER_INSTRUCTOR_LIMIT, slots, insights, absences: absenceImpact, assumption: `Presença estimada = entradas na hora + ${STAY_CARRYOVER * 100}% das entradas da hora anterior (treino médio de ~70 min).` };
    });
  });

  // ---------------------------------------------------------------- equipe
  app.get('/api/staff', managers, async (req) => db.withTenant(req.staff!.tenantId, async (sql) => {
    const staff = await sql.query(
      `SELECT st.id, st.name, st.email, st.role, st.active, st.cref, st.cref_verified_at,
              coalesce((SELECT json_agg(u.name ORDER BY u.name) FROM staff_units su JOIN units u ON u.id = su.unit_id WHERE su.staff_id = st.id), '[]') AS units,
              coalesce((SELECT json_agg(json_build_object('weekday', sh.weekday, 'start', to_char(sh.start_time,'HH24:MI'), 'end', to_char(sh.end_time,'HH24:MI'), 'unit', u.name) ORDER BY sh.weekday, sh.start_time)
                 FROM staff_shifts sh JOIN units u ON u.id = sh.unit_id WHERE sh.staff_id = st.id), '[]') AS shifts
         FROM staff st ORDER BY CASE st.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 WHEN 'reception' THEN 2 ELSE 3 END, st.name`);
    const absences = await sql.query(
      `SELECT a.id, to_char(a.date,'YYYY-MM-DD') AS date, a.reason, st.name, st.id AS staff_id FROM staff_absences a JOIN staff st ON st.id = a.staff_id
        WHERE a.date >= $1::date ORDER BY a.date`, [staffToday(req)]);
    return { staff, absences };
  }));

  app.post('/api/staff/absences', { preHandler: requireStaff() }, async (req) => {
    const b = z.object({ staffId: z.uuid().optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reason: z.string().trim().max(200).optional() }).parse(req.body);
    const s = req.staff!;
    // funcionário avisa a própria ausência; dona/gerente podem registrar para qualquer um
    const staffId = b.staffId && (s.role === 'owner' || s.role === 'manager') ? b.staffId : s.id;
    if (b.date < staffToday(req)) throw Object.assign(new Error('A data já passou'), { statusCode: 422, code: 'data_passada' });
    return db.withTenant(s.tenantId, async (sql) => {
      const r = await sql.one(
        `INSERT INTO staff_absences (tenant_id, staff_id, date, reason) VALUES (current_tenant(), $1, $2, $3)
         ON CONFLICT (staff_id, date) DO UPDATE SET reason = excluded.reason RETURNING id`, [staffId, b.date, b.reason ?? null]);
      await audit(sql, req, 'equipe.ausencia_avisada', 'staff', staffId, { date: b.date, reason: b.reason });
      return r;
    });
  });

  app.delete('/api/staff/absences/:id', managers, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      await sql.query(`DELETE FROM staff_absences WHERE id = $1`, [id]);
      await audit(sql, req, 'equipe.ausencia_removida', 'staff_absence', id);
      return { ok: true };
    });
  });

}

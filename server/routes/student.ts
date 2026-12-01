import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireMember, audit, staffToday } from '../app.ts';
import { memberDebt, BusinessError } from '../domain/billing.ts';
import { evaluateAccess } from '../domain/access.ts';
import { ensureCharge, receiptData } from './billing.ts';
import { loadWorkouts } from './workouts.ts';
import { library, annotateForUnit } from '../domain/workouts.ts';

/** API do app do aluno. Tudo é restrito ao próprio aluno logado. */
export async function studentRoutes(app: FastifyInstance) {
  const { db } = app;
  const auth = { preHandler: requireMember };

  app.get('/api/member/me', auth, async (req) => {
    const me = req.member!;
    const today = staffToday(req);
    return db.withTenant(me.tenantId, async (sql) => {
      const member = await sql.one(
        `SELECT mb.id, mb.name, mb.cpf, mb.email, mb.phone, mb.totp_secret, to_char(mb.medical_cert_until,'YYYY-MM-DD') AS medical_cert_until,
                u.id AS unit_id, u.name AS unit, t.name AS tenant
           FROM members mb JOIN units u ON u.id = mb.home_unit_id CROSS JOIN tenants t WHERE mb.id = $1`, [me.id]);
      const membership = await sql.maybe(
        `SELECT ms.id, ms.status, to_char(ms.start_date,'YYYY-MM-DD') AS start_date, to_char(ms.frozen_until,'YYYY-MM-DD') AS frozen_until,
                p.name AS plan, coalesce(u.name, 'Todas as unidades') AS scope,
                (SELECT to_char(min(due_date),'YYYY-MM-DD') FROM invoices i WHERE i.membership_id = ms.id AND i.status = 'open') AS next_due
           FROM memberships ms JOIN plans p ON p.id = ms.plan_id LEFT JOIN units u ON u.id = p.unit_id
          WHERE ms.member_id = $1 AND ms.status IN ('active','frozen')`, [me.id]);
      const debt = await memberDebt(sql, me.id, today);
      const access = await evaluateAccess(sql, me.id, member.unit_id, today, me.graceDays);
      const stats = await sql.one(
        `SELECT count(*) FILTER (WHERE checked_in_at > now() - interval '30 days')::int AS last30,
                count(*) FILTER (WHERE checked_in_at > date_trunc('week', now()))::int AS this_week,
                count(*)::int AS total FROM checkins WHERE member_id = $1`, [me.id]);
      return { member, membership, debt, access: { allowed: access.allowed, message: access.message, warnings: access.warnings }, stats, serverTime: Date.now() };
    });
  });

  app.get('/api/member/invoices', auth, async (req) => {
    const today = staffToday(req);
    return db.withTenant(req.member!.tenantId, (sql) => sql.query(
      `SELECT id, kind, to_char(due_date,'YYYY-MM-DD') AS due_date, to_char(period_start,'YYYY-MM-DD') AS period_start,
              to_char(period_end,'YYYY-MM-DD') AS period_end, amount_cents, paid_cents, status, paid_at,
              (status = 'open' AND due_date < $2::date) AS overdue
         FROM invoices WHERE member_id = $1 AND status <> 'cancelled' ORDER BY due_date DESC LIMIT 24`, [req.member!.id, today]));
  });

  app.post('/api/member/invoices/:id/pay', auth, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const { method } = z.object({ method: z.enum(['pix', 'boleto', 'card']).default('pix') }).parse(req.body ?? {});
    const me = req.member!;
    // garante que a cobrança é do próprio aluno antes de criar no provedor
    const own = await db.withTenant(me.tenantId, (sql) => sql.maybe(`SELECT id FROM invoices WHERE id = $1 AND member_id = $2`, [id, me.id]));
    if (!own) throw new BusinessError('cobranca_inexistente', 'Cobrança não encontrada');
    const charge = await ensureCharge(app, me.tenantId, id, method);
    await db.withTenant(me.tenantId, (sql) => audit(sql, req, 'aluno.gerou_pagamento', 'invoice', id, { method }));
    return charge;
  });

  app.get('/api/member/invoices/:id/receipt', auth, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return db.withTenant(req.member!.tenantId, async (sql) => {
      const own = await sql.maybe(`SELECT id FROM invoices WHERE id = $1 AND member_id = $2 AND status = 'paid'`, [id, req.member!.id]);
      if (!own) throw new BusinessError('recibo_indisponivel', 'Recibo disponível só para cobranças pagas');
      return receiptData(sql, id);
    });
  });

  /**
   * Fichas do aluno vistas a partir de uma unidade: se ele for treinar em outra
   * unidade da rede, cada exercício sem equipamento lá vem com um substituto.
   */
  app.get('/api/member/workouts', auth, async (req) => {
    const q = z.object({ unitId: z.uuid().optional() }).parse(req.query);
    return db.withTenant(req.member!.tenantId, async (sql) => {
      const home = await sql.one<{ home_unit_id: string }>(`SELECT home_unit_id FROM members WHERE id = $1`, [req.member!.id]);
      // unidades onde o plano do aluno vale
      const units = await sql.query<{ id: string; name: string }>(
        `SELECT u.id, u.name FROM units u WHERE EXISTS (
           SELECT 1 FROM memberships ms JOIN plans p ON p.id = ms.plan_id
            WHERE ms.member_id = $1 AND ms.status IN ('active','frozen') AND (p.unit_id IS NULL OR p.unit_id = u.id))
          OR u.id = $2 ORDER BY u.name`, [req.member!.id, home.home_unit_id]);
      const unitId = q.unitId && units.some((u) => u.id === q.unitId) ? q.unitId : home.home_unit_id;
      const lib = await library(sql, unitId);
      const workouts = (await loadWorkouts(sql, req.member!.id)).map((w: any) => ({ ...w, items: annotateForUnit(w.items, lib) }));
      return { unitId, homeUnitId: home.home_unit_id, units, workouts };
    });
  });

  app.post('/api/member/workout-logs', auth, async (req) => {
    const b = z.object({
      itemId: z.uuid(),
      loadKg: z.number().min(0).max(1000),
      reps: z.number().int().min(0).max(200).optional(),
    }).parse(req.body);
    return db.withTenant(req.member!.tenantId, async (sql) => {
      const own = await sql.maybe(
        `SELECT wi.id FROM workout_items wi JOIN workouts w ON w.id = wi.workout_id WHERE wi.id = $1 AND w.member_id = $2`, [b.itemId, req.member!.id]);
      if (!own) throw new BusinessError('exercicio_inexistente', 'Exercício não encontrado na sua ficha');
      // mesmo exercício registrado de novo em menos de 2 h: atualiza em vez de duplicar (toque duplo, rede instável)
      const recent = await sql.maybe<{ id: string }>(
        `SELECT id FROM workout_logs WHERE workout_item_id = $1 AND member_id = $2 AND performed_at > now() - interval '2 hours' ORDER BY performed_at DESC LIMIT 1`,
        [b.itemId, req.member!.id]);
      if (recent) {
        await sql.query(`UPDATE workout_logs SET load_kg = $2, reps = $3, performed_at = now() WHERE id = $1`, [recent.id, b.loadKg, b.reps ?? null]);
        return { id: recent.id, updated: true };
      }
      return sql.one(
        `INSERT INTO workout_logs (tenant_id, member_id, workout_item_id, load_kg, reps) VALUES (current_tenant(), $1, $2, $3, $4) RETURNING id`,
        [req.member!.id, b.itemId, b.loadKg, b.reps ?? null]);
    });
  });

  app.get('/api/member/checkins', auth, async (req) =>
    db.withTenant(req.member!.tenantId, (sql) => sql.query(
      `SELECT c.id, c.checked_in_at, u.name AS unit FROM checkins c JOIN units u ON u.id = c.unit_id
        WHERE c.member_id = $1 ORDER BY c.checked_in_at DESC LIMIT 60`, [req.member!.id])));
}

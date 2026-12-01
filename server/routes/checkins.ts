import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireStaff, assertUnit, audit, staffToday } from '../app.ts';
import { evaluateAccess, registerCheckin, memberFromQr, membersFromCode } from '../domain/access.ts';

export async function checkinRoutes(app: FastifyInstance) {
  const { db } = app;
  const desk = { preHandler: requireStaff('owner', 'manager', 'reception') };

  app.post('/api/checkins', desk, async (req) => {
    const b = z.object({
      unitId: z.uuid(),
      qr: z.string().max(200).optional(),
      memberId: z.uuid().optional(),
      source: z.enum(['manual', 'code', 'wellhub', 'totalpass']).default('manual'),
      overrideReason: z.string().trim().max(300).optional(),
    }).refine((v) => v.qr || v.memberId, 'Informe o QR code ou o aluno').parse(req.body);
    assertUnit(req, b.unitId);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const memberId = b.qr ? await memberFromQr(sql, b.qr) : b.memberId!;
      const r = await registerCheckin(sql, {
        memberId, unitId: b.unitId, source: b.qr ? 'qr' : b.source, staffId: req.staff!.id,
        overrideReason: b.overrideReason, today: staffToday(req), graceDays: req.staff!.graceDays,
      });
      if (r.ok && !r.duplicate && r.overridden) {
        await audit(sql, req, 'acesso.liberado_manualmente', 'member', memberId, { motivo_bloqueio: r.decision.reason, justificativa: b.overrideReason, unit: b.unitId });
      }
      return r;
    });
  });

  app.post('/api/checkins/code', desk, async (req) => {
    const b = z.object({ code: z.string().trim() }).parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => ({ candidates: await membersFromCode(sql, b.code) }));
  });

  app.get('/api/access', desk, async (req) => {
    const q = z.object({ memberId: z.uuid(), unitId: z.uuid() }).parse(req.query);
    assertUnit(req, q.unitId);
    return db.withTenant(req.staff!.tenantId, (sql) => evaluateAccess(sql, q.memberId, q.unitId, staffToday(req), req.staff!.graceDays));
  });

  app.get('/api/checkins/today', desk, async (req) => {
    const q = z.object({ unitId: z.uuid() }).parse(req.query);
    assertUnit(req, q.unitId);
    const tz = req.staff!.timezone;
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const items = await sql.query(
        `SELECT c.id, c.checked_in_at, c.source, c.override_reason, mb.id AS member_id, coalesce(mb.name, au.name, 'Visitante') AS name
           FROM checkins c LEFT JOIN members mb ON mb.id = c.member_id LEFT JOIN aggregator_users au ON au.id = c.aggregator_user_id
          WHERE c.unit_id = $1 AND c.checked_in_at >= (date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2)
          ORDER BY c.checked_in_at DESC LIMIT 40`, [q.unitId, tz]);
      const stats = await sql.one(
        `SELECT count(*)::int AS today,
                count(*) FILTER (WHERE checked_in_at > now() - interval '75 minutes')::int AS present_estimate
           FROM checkins WHERE unit_id = $1 AND checked_in_at >= (date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2)`, [q.unitId, tz]);
      return { items, stats };
    });
  });
}

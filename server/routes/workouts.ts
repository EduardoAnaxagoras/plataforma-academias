import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireStaff, assertUnit, audit, staffToday } from '../app.ts';
import type { Sql } from '../db/index.ts';
import { validateWorkout, adaptTemplate, defaultReviewDue } from '../domain/workouts.ts';

export async function loadWorkouts(sql: Sql, memberId: string) {
  return sql.query(
    `SELECT w.id, w.name, w.notes, w.goal, w.position, w.updated_at, w.unit_id, un.name AS unit,
            to_char(w.review_due,'YYYY-MM-DD') AS review_due, w.approved_at,
            st.name AS instructor, ap.name AS approved_by_name, ap.cref AS approved_by_cref,
            coalesce((SELECT json_agg(json_build_object(
                'id', wi.id, 'exercise_id', wi.exercise_id, 'exercise', wi.exercise, 'sets', wi.sets, 'reps', wi.reps,
                'load_kg', wi.load_kg, 'rest_seconds', wi.rest_seconds,
                'last_log', (SELECT json_build_object('load_kg', wl.load_kg, 'reps', wl.reps, 'at', wl.performed_at)
                               FROM workout_logs wl WHERE wl.workout_item_id = wi.id ORDER BY wl.performed_at DESC LIMIT 1),
                'history', (SELECT json_agg(h.load_kg ORDER BY h.performed_at) FROM (
                               SELECT wl.load_kg, wl.performed_at FROM workout_logs wl WHERE wl.workout_item_id = wi.id
                                ORDER BY wl.performed_at DESC LIMIT 12) h)
              ) ORDER BY wi.position) FROM workout_items wi WHERE wi.workout_id = w.id AND NOT wi.archived), '[]') AS items
       FROM workouts w
       LEFT JOIN staff st ON st.id = w.instructor_id
       LEFT JOIN staff ap ON ap.id = w.approved_by
       LEFT JOIN units un ON un.id = w.unit_id
      WHERE w.member_id = $1 AND w.active ORDER BY w.position, w.created_at`, [memberId]);
}

const itemSchema = z.object({
  exerciseId: z.uuid().nullable().optional(),
  exercise: z.string().trim().min(2).max(80),
  sets: z.number().int().min(1).max(20),
  reps: z.string().trim().min(1).max(30),
  loadKg: z.number().min(0).max(1000).nullable().optional(),
  restSeconds: z.number().int().min(0).max(600).nullable().optional(),
});
const workoutSchema = z.object({
  name: z.string().trim().min(2).max(80),
  notes: z.string().trim().max(500).nullable().optional(),
  goal: z.string().trim().max(60).nullable().optional(),
  unitId: z.uuid(),
  reviewDue: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  // o instrutor leu os avisos (atenção) e assume a ficha; bloqueios nunca passam
  acknowledgeWarnings: z.boolean().default(false),
  items: z.array(itemSchema).min(1, 'Adicione pelo menos um exercício').max(30),
});

export async function workoutRoutes(app: FastifyInstance) {
  const { db } = app;
  const trainers = { preHandler: requireStaff('owner', 'manager', 'instructor') };
  const anyStaff = { preHandler: requireStaff() };

  async function memberUnit(sql: Sql, memberId: string) {
    return (await sql.one<{ home_unit_id: string }>(`SELECT home_unit_id FROM members WHERE id = $1`, [memberId])).home_unit_id;
  }

  /**
   * Substitui os exercícios preservando o histórico de carga: exercício mantido
   * conserva o id e a evolução; o removido que já tem registros é arquivado.
   */
  async function writeItems(sql: Sql, workoutId: string, items: z.infer<typeof itemSchema>[]) {
    const existing = await sql.query<{ id: string; key: string; has_logs: boolean }>(
      `SELECT wi.id, coalesce(wi.exercise_id::text, lower(wi.exercise)) AS key,
              EXISTS (SELECT 1 FROM workout_logs wl WHERE wl.workout_item_id = wi.id) AS has_logs
         FROM workout_items wi WHERE wi.workout_id = $1`, [workoutId]);
    const pool = new Map<string, typeof existing>();
    for (const e of existing) pool.set(e.key, [...(pool.get(e.key) ?? []), e]);
    const kept = new Set<string>();
    for (const [i, it] of items.entries()) {
      const key = it.exerciseId ?? it.exercise.toLowerCase();
      const match = pool.get(key)?.shift();
      const vals = [it.exercise, it.sets, it.reps, it.loadKg ?? null, it.restSeconds ?? null, i, it.exerciseId ?? null];
      if (match) {
        kept.add(match.id);
        await sql.query(`UPDATE workout_items SET exercise=$2, sets=$3, reps=$4, load_kg=$5, rest_seconds=$6, position=$7, exercise_id=$8, archived=false WHERE id=$1`, [match.id, ...vals]);
      } else {
        await sql.query(
          `INSERT INTO workout_items (tenant_id, workout_id, exercise, sets, reps, load_kg, rest_seconds, position, exercise_id)
           VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`, [workoutId, ...vals]);
      }
    }
    for (const e of existing) {
      if (kept.has(e.id)) continue;
      if (e.has_logs) await sql.query(`UPDATE workout_items SET archived = true WHERE id = $1`, [e.id]);
      else await sql.query(`DELETE FROM workout_items WHERE id = $1`, [e.id]);
    }
  }

  /** Valida e devolve 422 com os problemas se não puder publicar. */
  async function check(sql: Sql, req: any, memberId: string, b: z.infer<typeof workoutSchema>) {
    const v = await validateWorkout(sql, { memberId, unitId: b.unitId, staffId: req.staff.id, items: b.items, today: staffToday(req) });
    const warnings = v.issues.filter((i) => i.level === 'atencao');
    if (!v.canPublish || (warnings.length && !b.acknowledgeWarnings)) {
      throw Object.assign(new Error(v.canPublish ? 'Revise os avisos antes de publicar' : v.issues.find((i) => i.level === 'bloqueio')!.message),
        { statusCode: 422, code: v.canPublish ? 'avisos_pendentes' : 'ficha_bloqueada', details: v });
    }
    return v;
  }

  app.post('/api/workouts/validate', trainers, async (req) => {
    const b = z.object({ memberId: z.uuid(), unitId: z.uuid(), items: z.array(itemSchema).max(30) }).parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      assertUnit(req, await memberUnit(sql, b.memberId));
      return validateWorkout(sql, { memberId: b.memberId, unitId: b.unitId, staffId: req.staff!.id, items: b.items, today: staffToday(req) });
    });
  });

  app.get('/api/members/:id/workouts', anyStaff, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      assertUnit(req, await memberUnit(sql, id));
      return loadWorkouts(sql, id);
    });
  });

  app.post('/api/members/:id/workouts', trainers, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const b = workoutSchema.parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      assertUnit(req, await memberUnit(sql, id));
      const v = await check(sql, req, id, b);
      const pos = await sql.one<{ n: number }>(`SELECT coalesce(max(position) + 1, 0)::int AS n FROM workouts WHERE member_id = $1 AND active`, [id]);
      const w = await sql.one<{ id: string }>(
        `INSERT INTO workouts (tenant_id, member_id, instructor_id, name, notes, goal, unit_id, review_due, approved_by, approved_at, position)
         VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $2, now(), $8) RETURNING id`,
        [id, req.staff!.id, b.name, b.notes ?? null, b.goal ?? null, b.unitId, b.reviewDue ?? defaultReviewDue(staffToday(req)), pos.n]);
      await writeItems(sql, w.id, b.items);
      await audit(sql, req, 'treino.criado', 'workout', w.id, { member: id, name: b.name, cref: v.professional.cref, avisos: v.issues.filter((i) => i.level === 'atencao').map((i) => i.code) });
      return { id: w.id };
    });
  });

  app.put('/api/workouts/:id', trainers, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const b = workoutSchema.parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const w = await sql.one<{ member_id: string }>(`SELECT member_id FROM workouts WHERE id = $1`, [id]);
      assertUnit(req, await memberUnit(sql, w.member_id));
      const v = await check(sql, req, w.member_id, b);
      await sql.query(
        `UPDATE workouts SET name = $2, notes = $3, goal = $4, unit_id = $5, review_due = $6, instructor_id = $7,
                approved_by = $7, approved_at = now(), updated_at = now() WHERE id = $1`,
        [id, b.name, b.notes ?? null, b.goal ?? null, b.unitId, b.reviewDue ?? defaultReviewDue(staffToday(req)), req.staff!.id]);
      await writeItems(sql, id, b.items);
      await audit(sql, req, 'treino.alterado', 'workout', id, { cref: v.professional.cref });
      return { ok: true };
    });
  });

  app.delete('/api/workouts/:id', trainers, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const w = await sql.one<{ member_id: string }>(`SELECT member_id FROM workouts WHERE id = $1`, [id]);
      assertUnit(req, await memberUnit(sql, w.member_id));
      await sql.query(`UPDATE workouts SET active = false, updated_at = now() WHERE id = $1`, [id]);
      await audit(sql, req, 'treino.arquivado', 'workout', id);
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- modelos de treino
  app.get('/api/workout-templates', trainers, async (req) =>
    db.withTenant(req.staff!.tenantId, (sql) => sql.query(
      `SELECT id, name, goal, level, jsonb_array_length(items) AS exercises FROM workout_templates ORDER BY name`)));

  app.post('/api/workout-templates/:id/adapt', trainers, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const { unitId } = z.object({ unitId: z.uuid() }).parse(req.body);
    return db.withTenant(req.staff!.tenantId, (sql) => adaptTemplate(sql, id, unitId));
  });

  app.post('/api/workout-templates', trainers, async (req) => {
    const b = z.object({
      name: z.string().trim().min(2).max(80), goal: z.string().trim().max(60).nullable().optional(),
      level: z.enum(['iniciante', 'intermediario', 'avancado']).default('iniciante'),
      items: z.array(z.object({ exerciseId: z.uuid(), sets: z.number().int().min(1).max(20), reps: z.string().min(1).max(30), restSeconds: z.number().int().nullable().optional() })).min(1),
    }).parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const r = await sql.one(
        `INSERT INTO workout_templates (tenant_id, name, goal, level, items, created_by) VALUES (current_tenant(), $1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, name) DO UPDATE SET goal = excluded.goal, level = excluded.level, items = excluded.items RETURNING id`,
        [b.name, b.goal ?? null, b.level, JSON.stringify(b.items.map((i) => ({ exercise_id: i.exerciseId, sets: i.sets, reps: i.reps, rest_seconds: i.restSeconds ?? 60 }))), req.staff!.id]);
      await audit(sql, req, 'treino.modelo_salvo', 'workout_template', r.id, { name: b.name });
      return r;
    });
  });
}

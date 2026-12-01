import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireStaff, assertUnit, audit } from '../app.ts';
import { library, substitutes } from '../domain/workouts.ts';

const CATEGORIES = ['cardio', 'maquina', 'peso_livre', 'acessorio', 'funcional'] as const;
const MUSCLES = ['peito', 'costas', 'ombros', 'biceps', 'triceps', 'quadriceps', 'posterior', 'gluteos', 'panturrilha', 'core', 'cardio', 'corpo_todo'] as const;

/** Formato do registro no CREF: número + categoria (G/P) + UF. Ex.: 012345-G/SP */
export const CREF_RE = /^\d{4,6}-[GP]\/[A-Z]{2}$/;

export async function equipmentRoutes(app: FastifyInstance) {
  const { db } = app;
  const anyStaff = { preHandler: requireStaff() };
  const managers = { preHandler: requireStaff('owner', 'manager') };
  const trainers = { preHandler: requireStaff('owner', 'manager', 'instructor') };

  app.get('/api/equipment/types', anyStaff, async (req) =>
    db.withTenant(req.staff!.tenantId, (sql) => sql.query(`SELECT id, name, category FROM equipment_types ORDER BY category, name`)));

  app.get('/api/equipment', anyStaff, async (req) => {
    const { unitId } = z.object({ unitId: z.uuid() }).parse(req.query);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const items = await sql.query(
        `SELECT ue.id, ue.equipment_type_id, et.name, et.category, ue.brand, ue.model, ue.quantity, ue.status, ue.notes, ue.updated_at,
                (SELECT count(*) FROM exercises e WHERE e.equipment_type_id = et.id)::int AS exercises
           FROM unit_equipment ue JOIN equipment_types et ON et.id = ue.equipment_type_id
          WHERE ue.unit_id = $1 ORDER BY et.category, et.name`, [unitId]);
      const lib = await library(sql, unitId);
      const coverage = {
        total: lib.length,
        available: lib.filter((e) => e.availability === 'ok' || e.availability === 'livre').length,
        maintenance: lib.filter((e) => e.availability === 'manutencao').length,
      };
      return { items, coverage };
    });
  });

  app.post('/api/equipment', managers, async (req) => {
    const b = z.object({
      unitId: z.uuid(),
      equipmentTypeId: z.uuid().optional(),
      newType: z.object({ name: z.string().trim().min(2).max(60), category: z.enum(CATEGORIES) }).optional(),
      brand: z.string().trim().max(60).nullable().optional(),
      model: z.string().trim().max(60).nullable().optional(),
      quantity: z.number().int().min(1).max(500).default(1),
    }).refine((v) => v.equipmentTypeId || v.newType, 'Escolha o tipo de equipamento').parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      let typeId = b.equipmentTypeId;
      if (!typeId) {
        typeId = (await sql.one<{ id: string }>(
          `INSERT INTO equipment_types (tenant_id, name, category) VALUES (current_tenant(), $1, $2)
           ON CONFLICT (tenant_id, name) DO UPDATE SET name = excluded.name RETURNING id`, [b.newType!.name, b.newType!.category])).id;
      }
      const r = await sql.one(
        `INSERT INTO unit_equipment (tenant_id, unit_id, equipment_type_id, brand, model, quantity) VALUES (current_tenant(), $1, $2, $3, $4, $5) RETURNING id`,
        [b.unitId, typeId, b.brand || null, b.model || null, b.quantity]);
      await audit(sql, req, 'equipamento.adicionado', 'unit_equipment', r.id, b);
      return r;
    });
  });

  // instrutor pode marcar "em manutenção" (é quem vê a máquina quebrada primeiro)
  app.patch('/api/equipment/:id', trainers, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const b = z.object({
      status: z.enum(['ok', 'manutencao']).optional(),
      quantity: z.number().int().min(1).max(500).optional(),
      brand: z.string().trim().max(60).nullable().optional(),
      model: z.string().trim().max(60).nullable().optional(),
      notes: z.string().trim().max(300).nullable().optional(),
    }).parse(req.body);
    const isManager = req.staff!.role === 'owner' || req.staff!.role === 'manager';
    if (!isManager && Object.keys(b).some((k) => k !== 'status' && k !== 'notes')) {
      throw Object.assign(new Error('Instrutor só pode alterar o status e a observação'), { statusCode: 403, code: 'sem_permissao' });
    }
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const cur = await sql.one<{ unit_id: string }>(`SELECT unit_id FROM unit_equipment WHERE id = $1`, [id]);
      assertUnit(req, cur.unit_id);
      await sql.query(
        `UPDATE unit_equipment SET status = coalesce($2, status), quantity = coalesce($3, quantity),
                brand = CASE WHEN $4::boolean THEN $5 ELSE brand END, model = CASE WHEN $6::boolean THEN $7 ELSE model END,
                notes = CASE WHEN $8::boolean THEN $9 ELSE notes END, updated_at = now() WHERE id = $1`,
        [id, b.status ?? null, b.quantity ?? null, b.brand !== undefined, b.brand ?? null, b.model !== undefined, b.model ?? null, b.notes !== undefined, b.notes ?? null]);
      await audit(sql, req, b.status === 'manutencao' ? 'equipamento.em_manutencao' : 'equipamento.alterado', 'unit_equipment', id, b);
      // fichas afetadas: quem usa exercício que depende deste equipamento nesta unidade
      const affected = await sql.one<{ n: number }>(
        `SELECT count(DISTINCT w.id)::int AS n FROM workouts w JOIN workout_items wi ON wi.workout_id = w.id JOIN exercises e ON e.id = wi.exercise_id
          WHERE w.active AND w.unit_id = $1 AND e.equipment_type_id = (SELECT equipment_type_id FROM unit_equipment WHERE id = $2)`, [cur.unit_id, id]);
      return { ok: true, affectedWorkouts: affected.n };
    });
  });

  app.delete('/api/equipment/:id', managers, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      await sql.query(`DELETE FROM unit_equipment WHERE id = $1`, [id]);
      await audit(sql, req, 'equipamento.removido', 'unit_equipment', id);
      return { ok: true };
    });
  });

  // ---------------------------------------------------------------- biblioteca de exercícios
  app.get('/api/exercises', anyStaff, async (req) => {
    const { unitId } = z.object({ unitId: z.uuid() }).parse(req.query);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const lib = await library(sql, unitId);
      return lib.map((e) => ({ ...e, substitutes: e.availability === 'ok' || e.availability === 'livre' ? [] : substitutes(e, lib) }));
    });
  });

  app.post('/api/exercises', trainers, async (req) => {
    const b = z.object({
      name: z.string().trim().min(2).max(80),
      muscleGroup: z.enum(MUSCLES),
      equipmentTypeId: z.uuid().nullable(),
      level: z.enum(['iniciante', 'intermediario', 'avancado']).default('iniciante'),
      cues: z.string().trim().max(400).nullable().optional(),
    }).parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const r = await sql.one(
        `INSERT INTO exercises (tenant_id, name, muscle_group, equipment_type_id, level, cues) VALUES (current_tenant(), $1, $2, $3, $4, $5) RETURNING id`,
        [b.name, b.muscleGroup, b.equipmentTypeId, b.level, b.cues ?? null]);
      await audit(sql, req, 'exercicio.criado', 'exercise', r.id, { name: b.name });
      return r;
    });
  });

  // ---------------------------------------------------------------- CREF da equipe
  app.patch('/api/staff/:id/cref', managers, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const b = z.object({
      cref: z.string().trim().toUpperCase().regex(CREF_RE, 'Formato do CREF: 012345-G/SP').nullable(),
      verified: z.boolean().default(false),
    }).parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      await sql.query(`UPDATE staff SET cref = $2, cref_verified_at = CASE WHEN $3 THEN now() ELSE NULL END WHERE id = $1`, [id, b.cref, b.verified && !!b.cref]);
      await audit(sql, req, 'equipe.cref_atualizado', 'staff', id, b);
      return { ok: true };
    });
  });
}

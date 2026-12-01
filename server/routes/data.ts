import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireStaff, audit, staffToday } from '../app.ts';
import type { Sql } from '../db/index.ts';
import { generateInvoicesForMembership } from '../domain/billing.ts';
import { parseCSV, toCSV } from '../lib/csv.ts';
import { isValidCPF, onlyDigits } from '../lib/cpf.ts';
import { ageOn, parseBRDate, parts, type ISODate } from '../lib/dates.ts';
import { newSecret } from '../lib/totp.ts';

/**
 * Tabelas exportáveis. A exportação é feita com RLS ativo, então só sai o que
 * é da academia. Segredos (hash de senha, segredo do QR) nunca saem.
 */
const EXPORT_TABLES: Record<string, string> = {
  unidades: `SELECT id, name, address, capacity, created_at FROM units ORDER BY name`,
  equipe: `SELECT id, name, email, role, active, created_at FROM staff ORDER BY name`,
  escalas: `SELECT sh.id, st.name AS staff, u.name AS unit, sh.weekday, sh.start_time, sh.end_time FROM staff_shifts sh JOIN staff st ON st.id = sh.staff_id JOIN units u ON u.id = sh.unit_id`,
  alunos: `SELECT mb.id, mb.name, mb.cpf, mb.email, mb.phone, mb.birth_date, mb.guardian_name, mb.guardian_cpf, mb.medical_cert_until, mb.notes, u.name AS unit, mb.source, mb.created_at FROM members mb JOIN units u ON u.id = mb.home_unit_id ORDER BY mb.name`,
  planos: `SELECT p.id, p.name, coalesce(u.name, 'Todas') AS unit, p.price_cents, p.interval_months, p.enrollment_fee_cents, p.active FROM plans p LEFT JOIN units u ON u.id = p.unit_id`,
  matriculas: `SELECT ms.id, ms.member_id, mb.cpf, p.name AS plan, ms.status, ms.start_date, ms.billing_day, ms.price_cents, ms.discount_cents, ms.terms_version, ms.terms_accepted_at, ms.frozen_from, ms.frozen_until, ms.cancelled_at, ms.cancel_reason FROM memberships ms JOIN members mb ON mb.id = ms.member_id JOIN plans p ON p.id = ms.plan_id`,
  cobrancas: `SELECT i.id, i.member_id, mb.cpf, i.kind, i.period_start, i.period_end, i.due_date, i.amount_cents, i.paid_cents, i.status, i.paid_at FROM invoices i JOIN members mb ON mb.id = i.member_id ORDER BY i.due_date`,
  pagamentos: `SELECT p.id, p.invoice_id, p.amount_cents, p.method, p.source, p.created_at FROM payments p ORDER BY p.created_at`,
  checkins: `SELECT c.id, c.member_id, u.name AS unit, c.checked_in_at, c.source, c.override_reason FROM checkins c JOIN units u ON u.id = c.unit_id ORDER BY c.checked_in_at`,
  treinos: `SELECT w.id, w.member_id, w.name AS workout, w.active, wi.exercise, wi.sets, wi.reps, wi.load_kg, wi.rest_seconds, wi.position FROM workouts w JOIN workout_items wi ON wi.workout_id = w.id ORDER BY w.member_id, w.position, wi.position`,
  registros_de_carga: `SELECT wl.id, wl.member_id, wi.exercise, wl.load_kg, wl.reps, wl.performed_at FROM workout_logs wl JOIN workout_items wi ON wi.id = wl.workout_item_id ORDER BY wl.performed_at`,
  auditoria: `SELECT id, actor_type, actor_id, action, entity, entity_id, data, ip, created_at FROM audit_log ORDER BY id`,
};

// ---------------------------------------------------------------- importação
const COLS = ['nome', 'cpf', 'email', 'telefone', 'nascimento', 'unidade', 'plano', 'inicio', 'dia_vencimento', 'responsavel', 'cpf_responsavel'] as const;
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/[\s-]+/g, '_');

interface ImportRow {
  line: number; name: string; cpf: string; email: string | null; phone: string | null; birth: ISODate | null;
  unitId: string; planId: string | null; start: ISODate | null; billingDay: number | null; guardian: string | null; guardianCpf: string | null;
}

export async function validateImport(sql: Sql, csv: string, today: ISODate) {
  const table = parseCSV(csv);
  if (table.length < 2) return { rows: [], errors: [{ line: 1, field: 'arquivo', message: 'A planilha está vazia ou só tem o cabeçalho' }], header: [] };
  const header = table[0].map(norm);
  const missing = ['nome', 'cpf', 'unidade'].filter((c) => !header.includes(c));
  if (missing.length) return { rows: [], errors: [{ line: 1, field: 'cabeçalho', message: `Colunas obrigatórias ausentes: ${missing.join(', ')}` }], header };

  const units = await sql.query<{ id: string; name: string }>(`SELECT id, name FROM units`);
  const plans = await sql.query<{ id: string; name: string }>(`SELECT id, name FROM plans WHERE active`);
  const existing = new Set((await sql.query<{ cpf: string }>(`SELECT cpf FROM members`)).map((r) => r.cpf));
  const unitBy = new Map(units.map((u) => [norm(u.name), u.id]));
  const planBy = new Map(plans.map((p) => [norm(p.name), p.id]));
  const seen = new Map<string, number>();
  const errors: { line: number; field: string; message: string }[] = [];
  const rows: ImportRow[] = [];

  table.slice(1).forEach((cells, i) => {
    const line = i + 2;
    const get = (c: (typeof COLS)[number]) => (header.indexOf(c) >= 0 ? (cells[header.indexOf(c)] ?? '').trim() : '');
    const err = (field: string, message: string) => errors.push({ line, field, message });
    const before = errors.length;

    const name = get('nome').replace(/\s+/g, ' ');
    if (name.length < 3) err('nome', 'Nome vazio ou muito curto');
    const cpf = onlyDigits(get('cpf')).padStart(11, '0'); // Excel costuma comer o zero à esquerda
    if (!isValidCPF(cpf)) err('cpf', `CPF inválido: "${get('cpf')}"`);
    else if (existing.has(cpf)) err('cpf', 'CPF já cadastrado no sistema');
    else if (seen.has(cpf)) err('cpf', `CPF repetido na planilha (linha ${seen.get(cpf)})`);
    seen.set(cpf, line);
    const email = get('email') || null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) err('email', `E-mail inválido: "${email}"`);
    const birthRaw = get('nascimento');
    const birth = birthRaw ? parseBRDate(birthRaw) : null;
    if (birthRaw && !birth) err('nascimento', `Data inválida: "${birthRaw}" (use dd/mm/aaaa)`);
    const guardian = get('responsavel') || null;
    const guardianCpf = onlyDigits(get('cpf_responsavel')) || null;
    if (birth && ageOn(birth, today) < 18 && (!guardian || !guardianCpf || !isValidCPF(guardianCpf))) err('responsavel', 'Menor de idade sem responsável com CPF válido');
    const unitId = unitBy.get(norm(get('unidade')));
    if (!unitId) err('unidade', `Unidade "${get('unidade')}" não existe. Use: ${units.map((u) => u.name).join(', ')}`);
    const planName = get('plano');
    const planId = planName ? planBy.get(norm(planName)) ?? null : null;
    if (planName && !planId) err('plano', `Plano "${planName}" não existe ou está inativo`);
    const startRaw = get('inicio');
    const start = startRaw ? parseBRDate(startRaw) : null;
    if (startRaw && !start) err('inicio', `Data inválida: "${startRaw}"`);
    if (planId && !start) err('inicio', 'Informe a data de início da matrícula');
    const dayRaw = get('dia_vencimento');
    const billingDay = dayRaw ? Number(dayRaw) : null;
    if (dayRaw && (!Number.isInteger(billingDay) || billingDay! < 1 || billingDay! > 31)) err('dia_vencimento', 'Dia de vencimento deve ser de 1 a 31');

    if (errors.length === before) {
      rows.push({ line, name, cpf, email, phone: get('telefone') || null, birth, unitId: unitId!, planId, start, billingDay, guardian, guardianCpf });
    }
  });
  return { rows, errors, header };
}

export async function dataRoutes(app: FastifyInstance) {
  const { db } = app;
  const owners = { preHandler: requireStaff('owner', 'manager') };

  app.post('/api/import/members', owners, async (req) => {
    const b = z.object({ csv: z.string().min(1).max(5_000_000), commit: z.boolean().default(false) }).parse(req.body);
    const today = staffToday(req);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const { rows, errors } = await validateImport(sql, b.csv, today);
      const preview = rows.slice(0, 8).map((r) => ({ line: r.line, name: r.name, cpf: r.cpf, plan: !!r.planId, start: r.start }));
      if (!b.commit) return { committed: false, valid: rows.length, errors, preview };
      // Tudo ou nada: se houver qualquer erro, nada é gravado. Corrija a planilha e envie de novo.
      if (errors.length) return { committed: false, valid: rows.length, errors, preview, message: 'Corrija os erros antes de importar' };

      let enrolled = 0;
      for (const r of rows) {
        const m = await sql.one<{ id: string }>(
          `INSERT INTO members (tenant_id, home_unit_id, name, cpf, email, phone, birth_date, guardian_name, guardian_cpf, totp_secret, source)
           VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, 'import') RETURNING id`,
          [r.unitId, r.name, r.cpf, r.email, r.phone, r.birth, r.guardian, r.guardianCpf, newSecret()]);
        if (r.planId && r.start) {
          const plan = await sql.one(`SELECT price_cents FROM plans WHERE id = $1`, [r.planId]);
          const ms = await sql.one<{ id: string }>(
            `INSERT INTO memberships (tenant_id, member_id, plan_id, start_date, billing_day, price_cents, terms_version, terms_accepted_at, billing_from, created_by)
             VALUES (current_tenant(), $1, $2, $3, $4, $5, 'migrado-sistema-anterior', $3::date, $6, $7) RETURNING id`,
            [m.id, r.planId, r.start, r.billingDay ?? parts(r.start).d, plan.price_cents, today, req.staff!.id]);
          await generateInvoicesForMembership(sql, ms.id, today);
          enrolled++;
        }
      }
      await audit(sql, req, 'importacao.alunos', null, null, { alunos: rows.length, matriculas: enrolled });
      return { committed: true, imported: rows.length, enrolled, errors: [] };
    });
  });

  app.get('/api/import/template.csv', owners, async (_req, reply) => {
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="modelo-importacao-alunos.csv"');
    return '﻿' + COLS.join(';') + '\r\nMaria da Silva;529.982.247-25;maria@exemplo.com;(11) 99999-0000;15/03/1990;Cajamar;Mensal Cajamar;10/01/2026;10;;\r\n';
  });

  app.get('/api/export/tables', owners, async () => Object.keys(EXPORT_TABLES));

  app.get('/api/export/full.json', { preHandler: requireStaff('owner') }, async (req, reply) => {
    const data = await db.withTenant(req.staff!.tenantId, async (sql) => {
      const out: Record<string, unknown> = { gerado_em: new Date().toISOString(), academia: await sql.one(`SELECT name, slug FROM tenants`) };
      for (const [name, q] of Object.entries(EXPORT_TABLES)) out[name] = await sql.query(q);
      await audit(sql, req, 'exportacao.completa', null, null);
      return out;
    });
    reply.header('content-disposition', `attachment; filename="exportacao-completa-${staffToday(req)}.json"`);
    return data;
  });

  app.get('/api/export/:table.csv', { preHandler: requireStaff('owner') }, async (req, reply) => {
    const { table } = z.object({ table: z.string() }).parse(req.params);
    const q = EXPORT_TABLES[table];
    if (!q) return reply.code(404).send({ code: 'nao_encontrado', message: 'Tabela inexistente' });
    const rows = await db.withTenant(req.staff!.tenantId, async (sql) => {
      await audit(sql, req, 'exportacao.tabela', null, table);
      return sql.query(q);
    });
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${table}-${staffToday(req)}.csv"`);
    return toCSV(rows);
  });

  app.get('/api/audit', owners, async (req) => {
    const q = z.object({ before: z.coerce.number().int().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const items = await sql.query(
        `SELECT a.id, a.actor_type, a.action, a.entity, a.entity_id, a.data, a.ip, a.created_at,
                coalesce(st.name, mb.name, 'Sistema') AS actor
           FROM audit_log a
           LEFT JOIN staff st ON a.actor_type = 'staff' AND st.id = a.actor_id
           LEFT JOIN members mb ON a.actor_type = 'member' AND mb.id = a.actor_id
          ${q.before ? 'WHERE a.id < $1' : ''} ORDER BY a.id DESC LIMIT ${q.limit}`, q.before ? [q.before] : []);
      return { items, next: items.length === q.limit ? (items[items.length - 1] as any).id : null };
    });
  });
}

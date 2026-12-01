import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireStaff, assertUnit, audit, staffToday } from '../app.ts';
import { applyPayment, generateAllInvoices, BusinessError } from '../domain/billing.ts';
import { processWebhook, reconcile } from '../domain/payments.ts';
import type { Sql } from '../db/index.ts';
import { config } from '../config.ts';

/** Cria (ou reaproveita) a cobrança no provedor para uma fatura. */
export async function ensureCharge(app: FastifyInstance, tenantId: string, invoiceId: string, method: 'pix' | 'card' | 'boleto') {
  const inv = await app.db.withTenant(tenantId, (sql) => sql.one<any>(
    `SELECT id, status, amount_cents, paid_cents, provider_charge_id, pix_code FROM invoices WHERE id = $1`, [invoiceId]));
  if (inv.status !== 'open') throw new BusinessError('cobranca_fechada', inv.status === 'paid' ? 'Esta cobrança já está paga' : 'Esta cobrança foi cancelada');
  if (inv.provider_charge_id) return { chargeId: inv.provider_charge_id, pixCode: inv.pix_code, amountCents: inv.amount_cents - inv.paid_cents };
  const charge = await app.db.system((sql) => app.provider.createCharge(sql, { tenantId, invoiceId, amountCents: inv.amount_cents - inv.paid_cents, method }));
  await app.db.withTenant(tenantId, (sql) => sql.query(
    `UPDATE invoices SET provider = $2, provider_charge_id = $3, pix_code = $4 WHERE id = $1 AND provider_charge_id IS NULL`,
    [invoiceId, app.provider.name, charge.chargeId, charge.pixCode ?? null]));
  return { chargeId: charge.chargeId, pixCode: charge.pixCode, amountCents: inv.amount_cents - inv.paid_cents };
}

export async function receiptData(sql: Sql, invoiceId: string) {
  return sql.one(
    `SELECT i.id, i.kind, to_char(i.period_start,'DD/MM/YYYY') AS period_start, to_char(i.period_end,'DD/MM/YYYY') AS period_end,
            i.amount_cents, i.paid_cents, i.paid_at, i.status, mb.name AS member, mb.cpf, t.name AS tenant, u.name AS unit, u.address,
            (SELECT json_agg(json_build_object('method', p.method, 'amount_cents', p.amount_cents, 'at', p.created_at) ORDER BY p.created_at)
               FROM payments p WHERE p.invoice_id = i.id) AS payments
       FROM invoices i JOIN members mb ON mb.id = i.member_id JOIN units u ON u.id = mb.home_unit_id CROSS JOIN tenants t
      WHERE i.id = $1`, [invoiceId]);
}

export async function billingRoutes(app: FastifyInstance) {
  const { db } = app;
  const desk = { preHandler: requireStaff('owner', 'manager', 'reception') };
  const managers = { preHandler: requireStaff('owner', 'manager') };

  app.get('/api/invoices', desk, async (req) => {
    const q = z.object({
      status: z.enum(['overdue', 'open', 'due_soon', 'paid', 'cancelled']).default('overdue'),
      unitId: z.uuid().optional(),
      q: z.string().trim().max(80).optional(),
      offset: z.coerce.number().int().min(0).default(0),
      limit: z.coerce.number().int().min(1).max(100).default(50),
    }).parse(req.query);
    assertUnit(req, q.unitId);
    const today = staffToday(req);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const params: unknown[] = [today];
      const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
      const where: string[] = [];
      if (q.status === 'overdue') where.push(`i.status = 'open' AND i.due_date < $1::date`);
      if (q.status === 'open') where.push(`i.status = 'open'`);
      if (q.status === 'due_soon') where.push(`i.status = 'open' AND i.due_date BETWEEN $1::date AND $1::date + 7`);
      if (q.status === 'paid') where.push(`i.status = 'paid'`);
      if (q.status === 'cancelled') where.push(`i.status = 'cancelled'`);
      if (q.unitId) where.push(`mb.home_unit_id = ${p(q.unitId)}`);
      else if (req.staff!.unitIds) where.push(`mb.home_unit_id = ANY(${p(req.staff!.unitIds)}::uuid[])`);
      if (q.q) where.push(`f_norm(mb.name) LIKE '%' || f_norm(${p(q.q)}) || '%'`);
      const order = q.status === 'paid' ? 'i.paid_at DESC' : 'i.due_date ASC, mb.name';
      const from = `FROM invoices i JOIN members mb ON mb.id = i.member_id JOIN units u ON u.id = mb.home_unit_id WHERE ${where.join(' AND ')}`;
      const items = await sql.query(
        `SELECT i.id, i.kind, to_char(i.due_date,'YYYY-MM-DD') AS due_date, i.amount_cents, i.paid_cents, i.status, i.paid_at,
                ($1::date - i.due_date) AS days_late, mb.id AS member_id, mb.name AS member, mb.phone, u.name AS unit,
                to_char(i.period_start,'YYYY-MM-DD') AS period_start
         ${from} ORDER BY ${order} OFFSET ${q.offset} LIMIT ${q.limit}`, params);
      const summary = await sql.one(`SELECT count(*)::int AS count, coalesce(sum(i.amount_cents - i.paid_cents),0)::int AS cents ${from}`, params);
      return { items, summary };
    });
  });

  // Recebimento manual (dinheiro, maquininha própria, Pix direto na chave da academia)
  app.post('/api/invoices/:id/payments', desk, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const b = z.object({
      method: z.enum(['pix', 'card', 'cash', 'pos', 'boleto']),
      amountCents: z.number().int().positive(),
      idempotencyKey: z.string().min(8).max(100),
    }).parse(req.body);
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const inv = await sql.one(`SELECT i.status, mb.home_unit_id FROM invoices i JOIN members mb ON mb.id = i.member_id WHERE i.id = $1`, [id]);
      assertUnit(req, inv.home_unit_id);
      if (inv.status === 'cancelled') throw new BusinessError('cobranca_cancelada', 'Cobrança cancelada não pode receber pagamento manual');
      if (inv.status === 'paid') throw new BusinessError('cobranca_paga', 'Esta cobrança já está paga');
      const r = await applyPayment(sql, { invoiceId: id, amountCents: b.amountCents, method: b.method, source: 'manual', idempotencyKey: `manual:${b.idempotencyKey}`, staffId: req.staff!.id });
      if (!r.duplicate) await audit(sql, req, 'pagamento.manual', 'invoice', id, { method: b.method, amount_cents: b.amountCents });
      return r;
    });
  });

  app.get('/api/invoices/:id/receipt', desk, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return db.withTenant(req.staff!.tenantId, (sql) => receiptData(sql, id));
  });

  app.post('/api/invoices/:id/charge', desk, async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const { method } = z.object({ method: z.enum(['pix', 'card', 'boleto']).default('pix') }).parse(req.body ?? {});
    return ensureCharge(app, req.staff!.tenantId, id, method);
  });

  app.post('/api/billing/run', managers, async (req) => {
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const r = await generateAllInvoices(sql, staffToday(req));
      await audit(sql, req, 'cobranca.rotina_manual', null, null, r);
      return r;
    });
  });

  app.get('/api/reconciliation', managers, async (req) => reconcile(db, app.provider, req.staff!.tenantId));

  // Corrige "webhook perdido": aplica o pagamento que o provedor confirma (mesma chave do webhook => sem duplicar)
  app.post('/api/reconciliation/apply', managers, async (req) => {
    const b = z.object({ chargeId: z.string().min(3) }).parse(req.body);
    const paid = (await db.system((sql) => app.provider.listPaid(sql, req.staff!.tenantId))).find((p) => p.chargeId === b.chargeId);
    if (!paid) throw new BusinessError('nao_confirmado', 'O provedor não confirma pagamento para esta cobrança');
    // (consultas de sistema ficam FORA da transação da academia: o banco embutido tem uma conexão só)
    const method = (await db.system((s) => s.one<{ method: any }>(`SELECT method FROM mock_provider_charges WHERE id = $1`, [b.chargeId]))).method;
    return db.withTenant(req.staff!.tenantId, async (sql) => {
      const inv = await sql.one<{ id: string }>(`SELECT id FROM invoices WHERE provider = $1 AND provider_charge_id = $2`, [app.provider.name, b.chargeId]);
      const r = await applyPayment(sql, { invoiceId: inv.id, amountCents: paid.amountCents, method, source: 'provider', idempotencyKey: `${app.provider.name}:charge:${b.chargeId}` });
      await audit(sql, req, 'conciliacao.pagamento_aplicado', 'invoice', inv.id, { charge: b.chargeId });
      return r;
    });
  });

  // ---------------------------------------------------------------- webhooks do provedor
  app.post('/api/webhooks/mock', async (req) => {
    return processWebhook(db, app.provider, req.rawBody ?? '', req.headers['x-signature'] as string | undefined);
  });

  // ---------------------------------------------------------------- simulador (só desenvolvimento)
  if (!config.isProd) {
    app.post('/api/dev/simulate-payment', async (req) => {
      const b = z.object({ chargeId: z.string(), loseWebhook: z.boolean().default(false), duplicateWebhook: z.boolean().default(false) }).parse(req.body);
      const { body, signature } = await db.system((sql) => app.provider.simulatePay(sql, b.chargeId));
      if (b.loseWebhook) return { delivered: false, note: 'Webhook "perdido" de propósito: veja a conciliação' };
      const deliver = () => app.inject({ method: 'POST', url: '/api/webhooks/mock', headers: { 'content-type': 'application/json', 'x-signature': signature }, payload: body });
      const r1 = await deliver();
      const r2 = b.duplicateWebhook ? await deliver() : null;
      return { delivered: true, first: r1.json(), second: r2?.json() };
    });
  }
}

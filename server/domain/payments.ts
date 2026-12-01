import type { Database, Sql } from '../db/index.ts';
import { hmac, safeEqual, newToken } from '../lib/crypto.ts';
import { applyPayment, BusinessError } from './billing.ts';

/**
 * Contrato com o provedor de pagamento. A academia usa a PRÓPRIA conta no
 * provedor (a plataforma nunca segura o dinheiro do aluno). Para plugar
 * Asaas/Efí/Pagar.me etc., implemente esta interface.
 */
export interface ProviderEvent {
  eventId: string;
  type: 'charge.paid';
  chargeId: string;
  amountCents: number;
  method: 'pix' | 'card' | 'boleto';
  paidAt: string;
}

export interface PaymentProvider {
  readonly name: string;
  createCharge(sql: Sql, args: { tenantId: string; invoiceId: string; amountCents: number; method: 'pix' | 'card' | 'boleto' }):
    Promise<{ chargeId: string; pixCode?: string; boletoLine?: string }>;
  verifySignature(rawBody: string, signature: string | undefined): boolean;
  parseEvent(body: any): ProviderEvent;
  /** Cobranças que o provedor diz estarem pagas (para conciliação). */
  listPaid(sql: Sql, tenantId: string): Promise<{ chargeId: string; amountCents: number; paidAt: string }[]>;
}

// ---------------------------------------------------------------------
// Provedor SIMULADO para desenvolvimento local
// ---------------------------------------------------------------------
export class MockProvider implements PaymentProvider {
  readonly name = 'mock';
  private secret: string;
  constructor(secret: string) {
    this.secret = secret;
  }

  async createCharge(sql: Sql, a: { tenantId: string; invoiceId: string; amountCents: number; method: 'pix' | 'card' | 'boleto' }) {
    const chargeId = `ch_${newToken().slice(0, 18)}`;
    await sql.query(
      `INSERT INTO mock_provider_charges (id, tenant_id, invoice_id, method, amount_cents) VALUES ($1,$2,$3,$4,$5)`,
      [chargeId, a.tenantId, a.invoiceId, a.method, a.amountCents],
    );
    const value = (a.amountCents / 100).toFixed(2);
    // Formato parecido com o "copia e cola" real, mas NÃO é um Pix válido.
    const pixCode = `00020126580014BR.GOV.BCB.PIX0136SIMULACAO-${chargeId}5204000053039865406${value.length.toString().padStart(2, '0')}${value}5802BR5913ACADEMIA DEMO6009SAO PAULO6304ABCD`;
    const boletoLine = `00190.00009 01234.567890 12345.678901 1 ${String(a.amountCents).padStart(14, '0')}`;
    return { chargeId, pixCode, boletoLine };
  }

  sign(rawBody: string) {
    return hmac(this.secret, rawBody);
  }

  verifySignature(rawBody: string, signature: string | undefined) {
    return !!signature && safeEqual(this.sign(rawBody), signature);
  }

  parseEvent(body: any): ProviderEvent {
    if (!body || body.type !== 'charge.paid' || typeof body.id !== 'string' || typeof body.data?.charge_id !== 'string') {
      throw new BusinessError('evento_invalido', 'Evento de webhook inválido');
    }
    return {
      eventId: body.id, type: 'charge.paid', chargeId: body.data.charge_id,
      amountCents: Number(body.data.amount_cents), method: body.data.method, paidAt: body.data.paid_at,
    };
  }

  /** Simula o aluno pagando: atualiza o "livro do provedor" e devolve o webhook assinado. */
  async simulatePay(sql: Sql, chargeId: string) {
    const ch = await sql.maybe<any>(`UPDATE mock_provider_charges SET status = 'paid', paid_at = now()
                                      WHERE id = $1 RETURNING *`, [chargeId]);
    if (!ch) throw new BusinessError('cobranca_inexistente', 'Cobrança do provedor não encontrada');
    const body = JSON.stringify({
      id: `evt_${newToken().slice(0, 18)}`, type: 'charge.paid',
      data: { charge_id: ch.id, amount_cents: ch.amount_cents, method: ch.method, paid_at: new Date(ch.paid_at).toISOString() },
    });
    return { body, signature: this.sign(body) };
  }

  async listPaid(sql: Sql, tenantId: string) {
    const rows = await sql.query<any>(
      `SELECT id, amount_cents, paid_at FROM mock_provider_charges WHERE tenant_id = $1 AND status = 'paid'`, [tenantId],
    );
    return rows.map((r) => ({ chargeId: r.id, amountCents: r.amount_cents, paidAt: new Date(r.paid_at).toISOString() }));
  }
}

/**
 * Processa um webhook. Garantias:
 *  - assinatura HMAC conferida antes de qualquer coisa;
 *  - o mesmo evento entregue N vezes é aplicado uma vez só;
 *  - erro fica registrado em webhook_events para a conciliação e para reprocesso.
 */
export async function processWebhook(db: Database, provider: PaymentProvider, rawBody: string, signature: string | undefined) {
  if (!provider.verifySignature(rawBody, signature)) {
    throw Object.assign(new Error('Assinatura inválida'), { statusCode: 401 });
  }
  const ev = provider.parseEvent(JSON.parse(rawBody));

  const target = await db.system(async (sql) => {
    const inserted = await sql.query(
      `INSERT INTO webhook_events (provider, event_id, payload) VALUES ($1, $2, $3)
       ON CONFLICT (provider, event_id) DO NOTHING RETURNING event_id`,
      [provider.name, ev.eventId, rawBody],
    );
    const already = inserted.length === 0
      ? await sql.maybe(`SELECT processed_at FROM webhook_events WHERE provider = $1 AND event_id = $2`, [provider.name, ev.eventId])
      : null;
    if (already?.processed_at) return { duplicate: true as const };
    const inv = await sql.maybe<{ id: string; tenant_id: string }>(
      `SELECT id, tenant_id FROM invoices WHERE provider = $1 AND provider_charge_id = $2`, [provider.name, ev.chargeId],
    );
    if (!inv) {
      await sql.query(`UPDATE webhook_events SET error = 'cobranca_nao_encontrada' WHERE provider = $1 AND event_id = $2`, [provider.name, ev.eventId]);
      return { duplicate: false as const, invoice: null };
    }
    await sql.query(`UPDATE webhook_events SET tenant_id = $3 WHERE provider = $1 AND event_id = $2`, [provider.name, ev.eventId, inv.tenant_id]);
    return { duplicate: false as const, invoice: inv };
  });
  if (target.duplicate) return { status: 'duplicate' };
  if (!target.invoice) return { status: 'unmatched' };

  const { invoice } = target;
  const result = await db.withTenant(invoice.tenant_id, async (sql) => {
    const r = await applyPayment(sql, {
      invoiceId: invoice.id, amountCents: ev.amountCents, method: ev.method, source: 'provider',
      // chave por cobrança (não por evento): webhook e reprocesso da conciliação
      // usam a mesma chave, então nunca contam o mesmo pagamento duas vezes
      idempotencyKey: `${provider.name}:charge:${ev.chargeId}`,
    });
    await sql.query(
      `INSERT INTO audit_log (tenant_id, actor_type, action, entity, entity_id, data)
       VALUES (current_tenant(), 'system', 'pagamento.recebido', 'invoice', $1, $2)`,
      [invoice.id, JSON.stringify({ provider: provider.name, event: ev.eventId, amount_cents: ev.amountCents })],
    );
    return r;
  });
  await db.system((sql) => sql.query(
    `UPDATE webhook_events SET processed_at = now(), error = NULL WHERE provider = $1 AND event_id = $2`, [provider.name, ev.eventId],
  ));
  return { status: result.duplicate ? 'duplicate' : 'applied', invoiceStatus: result.invoiceStatus };
}

/**
 * Conciliação: compara o que o provedor diz com o que o sistema registrou.
 * Cada divergência vira uma linha que a dona (ou o suporte) resolve.
 */
export async function reconcile(db: Database, provider: PaymentProvider, tenantId: string) {
  const providerPaid = await db.system((sql) => provider.listPaid(sql, tenantId));
  return db.withTenant(tenantId, async (sql) => {
    const issues: { type: string; severity: 'alta' | 'media'; invoice_id?: string; member?: string; detail: string; fixable?: boolean; charge_id?: string }[] = [];

    if (providerPaid.length) {
      const ids = providerPaid.map((p) => p.chargeId);
      const ours = await sql.query<any>(
        `SELECT i.id, i.provider_charge_id, i.status, i.amount_cents, i.paid_cents, mb.name
           FROM invoices i JOIN members mb ON mb.id = i.member_id
          WHERE i.provider = $1 AND i.provider_charge_id = ANY($2::text[])`, [provider.name, ids],
      );
      const byCharge = new Map(ours.map((o) => [o.provider_charge_id, o]));
      for (const p of providerPaid) {
        const o = byCharge.get(p.chargeId);
        if (!o) issues.push({ type: 'pago_sem_cobranca', severity: 'alta', detail: `Provedor recebeu ${p.amountCents} centavos na cobrança ${p.chargeId}, sem cobrança correspondente no sistema`, charge_id: p.chargeId });
        else if (o.status === 'open' && o.paid_cents < p.amountCents) issues.push({ type: 'webhook_perdido', severity: 'alta', invoice_id: o.id, member: o.name, detail: 'O provedor confirma o pagamento, mas o sistema ainda mostra a cobrança em aberto (webhook não chegou ou falhou)', fixable: true, charge_id: p.chargeId });
        else if (p.amountCents !== o.amount_cents) issues.push({ type: 'valor_divergente', severity: 'media', invoice_id: o.id, member: o.name, detail: `Pago ${p.amountCents} centavos, cobrança de ${o.amount_cents}` });
      }
    }

    const mismatched = await sql.query<any>(
      `SELECT i.id, i.status, i.amount_cents, i.paid_cents, mb.name FROM invoices i JOIN members mb ON mb.id = i.member_id
        WHERE (i.status = 'paid' AND i.paid_cents <> i.amount_cents)
           OR (i.status = 'cancelled' AND i.paid_cents > 0)
           OR (i.status = 'open' AND i.paid_cents > 0)
        LIMIT 200`,
    );
    for (const i of mismatched) {
      if (i.status === 'cancelled') issues.push({ type: 'pago_em_cancelada', severity: 'alta', invoice_id: i.id, member: i.name, detail: `Recebido ${i.paid_cents} centavos em cobrança cancelada: decidir estorno ou crédito` });
      else if (i.status === 'open') issues.push({ type: 'pagamento_parcial', severity: 'media', invoice_id: i.id, member: i.name, detail: `Pago ${i.paid_cents} de ${i.amount_cents} centavos` });
      else issues.push({ type: i.paid_cents > i.amount_cents ? 'pago_a_maior' : 'pago_a_menor', severity: 'media', invoice_id: i.id, member: i.name, detail: `Pago ${i.paid_cents} de ${i.amount_cents} centavos` });
    }
    return { checked_at: new Date().toISOString(), provider_paid_count: providerPaid.length, issues };
  }).then(async (r) => {
    const failed = await db.system((sql) => sql.query<any>(
      `SELECT event_id, error, received_at FROM webhook_events WHERE tenant_id = $1 AND processed_at IS NULL`, [tenantId],
    ));
    for (const f of failed) r.issues.push({ type: 'webhook_com_erro', severity: 'alta', detail: `Evento ${f.event_id}: ${f.error ?? 'não processado'}` });
    return r;
  });
}

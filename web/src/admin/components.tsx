import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { api, idemKey } from '../lib/api';
import { money, parseMoney, date, METHOD_LABEL, firstName, whatsappLink, todayISO } from '../lib/format';
import { Button, Field, Modal, useToast, errMsg } from '../ui';

/** Receber pagamento manual. A chave de idempotência nasce quando o modal abre: clique duplo não cobra duas vezes. */
export function ReceiveModal({ invoice, onClose }: { invoice: { id: string; amount_cents: number; paid_cents: number; member?: string; due_date: string } | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const remaining = invoice ? invoice.amount_cents - invoice.paid_cents : 0;
  const [method, setMethod] = useState('pix');
  const [value, setValue] = useState('');
  const key = useMemo(() => idemKey(), [invoice?.id]);
  const cents = value ? parseMoney(value) : remaining;
  const m = useMutation({
    mutationFn: () => api.post(`/api/invoices/${invoice!.id}/payments`, { method, amountCents: cents, idempotencyKey: key }),
    onSuccess: (r: any) => {
      toast(r.invoiceStatus === 'paid' ? 'Pagamento registrado. Cobrança quitada.' : 'Pagamento parcial registrado.', 'ok');
      qc.invalidateQueries({ queryKey: ['invoices'] });
      qc.invalidateQueries({ queryKey: ['member'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['members'] });
      setValue('');
      onClose();
    },
    onError: (e) => toast(errMsg(e), 'bad'),
  });
  const invalid = !cents || cents <= 0 || cents > remaining * 2;
  return (
    <Modal open={!!invoice} onClose={onClose} title="Receber pagamento" footer={
      <>
        <Button onClick={onClose}>Cancelar</Button>
        <Button variant="primary" loading={m.isPending} disabled={invalid} onClick={() => m.mutate()}>Confirmar {cents ? money(cents) : ''}</Button>
      </>
    }>
      {invoice && (
        <div className="col" style={{ gap: 14 }}>
          <div className="muted">{invoice.member ? <b style={{ color: 'var(--text)' }}>{invoice.member}</b> : null} · vencimento {date(invoice.due_date)} · em aberto <b style={{ color: 'var(--text)' }}>{money(remaining)}</b></div>
          <Field label="Forma de pagamento">
            <div className="row wrap" style={{ gap: 6 }}>
              {['pix', 'cash', 'pos', 'card'].map((k) => (
                <button key={k} type="button" className={`btn sm ${method === k ? 'primary' : ''}`} onClick={() => setMethod(k)}>{METHOD_LABEL[k]}</button>
              ))}
            </div>
          </Field>
          <Field label="Valor recebido" hint="Deixe em branco para o valor total em aberto">
            <input className="input" inputMode="decimal" placeholder={money(remaining)} value={value} onChange={(e) => setValue(e.target.value)} />
          </Field>
          {cents && cents < remaining && <div className="alert warn">Pagamento parcial: a cobrança continua em aberto com {money(remaining - cents)}.</div>}
        </div>
      )}
    </Modal>
  );
}

export function whatsappReminder(member: { name: string; phone?: string | null }, inv: { amount_cents: number; paid_cents?: number; due_date: string }, tenant: string) {
  const overdue = inv.due_date < todayISO();
  const text = overdue
    ? `Olá, ${firstName(member.name)}! Aqui é da ${tenant}. Notamos que a mensalidade de ${money(inv.amount_cents - (inv.paid_cents ?? 0))} com vencimento em ${date(inv.due_date)} ainda está em aberto. Você pode pagar pelo app ou aqui na recepção. Qualquer dúvida, é só responder.`
    : `Olá, ${firstName(member.name)}! Aqui é da ${tenant}. Lembrete: sua mensalidade de ${money(inv.amount_cents)} vence em ${date(inv.due_date)}. Dá para pagar com Pix pelo app.`;
  return whatsappLink(member.phone, text);
}

/** Formulário de matrícula (plano, início, vencimento, desconto, aceite dos termos). */
export function EnrollFields({ value, onChange, unitId }: { value: EnrollValue; onChange: (v: EnrollValue) => void; unitId?: string }) {
  const plans = useQuery({ queryKey: ['plans'], queryFn: () => api.get<any[]>('/api/plans') });
  const available = (plans.data ?? []).filter((p) => p.active && (!p.unit_id || !unitId || p.unit_id === unitId));
  const plan = available.find((p) => p.id === value.planId);
  const set = (patch: Partial<EnrollValue>) => onChange({ ...value, ...patch });
  const discount = value.discount ? parseMoney(value.discount) ?? 0 : 0;
  return (
    <div className="col" style={{ gap: 14 }}>
      <Field label="Plano">
        <select className="select" value={value.planId} onChange={(e) => set({ planId: e.target.value })} required>
          <option value="">Selecione…</option>
          {available.map((p) => (
            <option key={p.id} value={p.id}>{p.name} · {money(p.price_cents)}{p.interval_months > 1 ? ` a cada ${p.interval_months} meses` : '/mês'}{p.unit_id ? '' : ' · todas as unidades'}</option>
          ))}
        </select>
      </Field>
      <div className="grid grid-2">
        <Field label="Início"><input className="input" type="date" value={value.startDate} onChange={(e) => set({ startDate: e.target.value })} /></Field>
        <Field label="Desconto por cobrança (R$)" hint="Opcional"><input className="input" inputMode="decimal" placeholder="0,00" value={value.discount} onChange={(e) => set({ discount: e.target.value })} /></Field>
      </div>
      {plan && (
        <div className="alert info">
          <div>
            <b>{money(plan.price_cents - discount)}</b> {plan.interval_months > 1 ? `a cada ${plan.interval_months} meses` : 'por mês'}, vencendo todo dia {Number(value.startDate.slice(8, 10)) || '—'}
            {plan.enrollment_fee_cents > 0 && value.chargeFee && <> · taxa de matrícula de <b>{money(plan.enrollment_fee_cents)}</b></>}
          </div>
        </div>
      )}
      {plan?.enrollment_fee_cents > 0 && (
        <label className="check"><input type="checkbox" checked={value.chargeFee} onChange={(e) => set({ chargeFee: e.target.checked })} /> Cobrar taxa de matrícula</label>
      )}
      <label className="check">
        <input type="checkbox" checked={value.terms} onChange={(e) => set({ terms: e.target.checked })} />
        <span>O aluno leu e aceitou o contrato e a política de privacidade da academia (versão e data ficam registradas).</span>
      </label>
    </div>
  );
}
export interface EnrollValue { planId: string; startDate: string; discount: string; chargeFee: boolean; terms: boolean }
export const emptyEnroll = (): EnrollValue => ({ planId: '', startDate: todayISO(), discount: '', chargeFee: true, terms: false });
export function enrollPayload(v: EnrollValue) {
  return { planId: v.planId, startDate: v.startDate, discountCents: v.discount ? parseMoney(v.discount) ?? 0 : 0, chargeEnrollmentFee: v.chargeFee, termsAccepted: v.terms };
}

export function BackLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link href={href} className="faint no-print" style={{ fontSize: 14, display: 'inline-block', marginBottom: 8 }}>← {children}</Link>;
}

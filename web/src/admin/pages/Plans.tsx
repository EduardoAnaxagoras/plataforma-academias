import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { money, parseMoney, n } from '../../lib/format';
import { Badge, Button, Card, ErrorBox, Field, LoadingRows, Modal, useToast, errMsg } from '../../ui';
import { useSession } from '../session';

export default function Plans() {
  const s = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['plans'], queryFn: () => api.get<any[]>('/api/plans') });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get('/api/settings') });
  const [form, setForm] = useState<null | { name: string; unitId: string; price: string; interval: string; fee: string }>(null);
  const [grace, setGrace] = useState<string>('');

  const invalidate = () => { qc.invalidateQueries({ queryKey: ['plans'] }); };
  const create = useMutation({
    mutationFn: () => api.post('/api/plans', { name: form!.name, unitId: form!.unitId || null, priceCents: parseMoney(form!.price), intervalMonths: Number(form!.interval), enrollmentFeeCents: form!.fee ? parseMoney(form!.fee) : 0 }),
    onSuccess: () => { toast('Plano criado', 'ok'); setForm(null); invalidate(); },
    onError: (e) => toast(errMsg(e), 'bad'),
  });
  const toggle = useMutation({
    mutationFn: (p: any) => api.patch(`/api/plans/${p.id}`, { active: !p.active }),
    onSuccess: invalidate,
    onError: (e) => toast(errMsg(e), 'bad'),
  });
  const saveGrace = useMutation({
    mutationFn: () => api.patch('/api/settings', { graceDays: Number(grace) }),
    onSuccess: () => { toast('Carência atualizada', 'ok'); qc.invalidateQueries({ queryKey: ['settings'] }); qc.invalidateQueries({ queryKey: ['me'] }); },
    onError: (e) => toast(errMsg(e), 'bad'),
  });

  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const price = form ? parseMoney(form.price) : null;
  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Planos e regras</h1><p>Mudar o preço de um plano não altera matrículas existentes: o preço fica congelado no contrato de cada aluno.</p></div>
        <Button variant="primary" onClick={() => setForm({ name: '', unitId: '', price: '', interval: '1', fee: '' })}>+ Novo plano</Button>
      </div>
      <Card pad={false}>
        {!q.data ? <LoadingRows /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Plano</th><th>Vale em</th><th className="right">Preço</th><th className="right">Equivale/mês</th><th className="right">Taxa de matrícula</th><th className="right">Alunos ativos</th><th /></tr></thead>
            <tbody>
              {q.data.map((p) => (
                <tr key={p.id} style={{ opacity: p.active ? 1 : 0.55 }}>
                  <td style={{ fontWeight: 600 }}>{p.name} {!p.active && <Badge>inativo</Badge>}</td>
                  <td>{p.unit_name ?? <Badge tone="brand">Todas as unidades</Badge>}</td>
                  <td className="right num">{money(p.price_cents)}{p.interval_months > 1 && <span className="faint"> / {p.interval_months} meses</span>}</td>
                  <td className="right num muted">{money(Math.round(p.price_cents / p.interval_months))}</td>
                  <td className="right num">{p.enrollment_fee_cents ? money(p.enrollment_fee_cents) : '—'}</td>
                  <td className="right num">{n(p.active_members)}</td>
                  <td className="right"><Button size="sm" variant="ghost" onClick={() => toggle.mutate(p)}>{p.active ? 'Desativar' : 'Reativar'}</Button></td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </Card>

      {s.can('owner') && (
        <Card title="Regra de inadimplência">
          <div className="row wrap" style={{ gap: 12, alignItems: 'flex-end' }}>
            <Field label="Dias de carência antes de bloquear a entrada" hint="Bloquear no 1º dia gera atrito na porta; nunca bloquear incentiva o calote.">
              <input className="input" type="number" min={0} max={60} style={{ width: 120 }} value={grace || settings.data?.grace_days || ''} onChange={(e) => setGrace(e.target.value)} />
            </Field>
            <Button loading={saveGrace.isPending} disabled={!grace || Number(grace) === settings.data?.grace_days} onClick={() => saveGrace.mutate()}>Salvar</Button>
          </div>
        </Card>
      )}

      <Modal open={!!form} onClose={() => setForm(null)} title="Novo plano" footer={
        <><Button onClick={() => setForm(null)}>Cancelar</Button><Button variant="primary" loading={create.isPending} disabled={!form?.name.trim() || !price || price <= 0} onClick={() => create.mutate()}>Criar plano</Button></>
      }>
        {form && (
          <div className="col" style={{ gap: 14 }}>
            <Field label="Nome"><input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Ex.: Semestral Rede" autoFocus /></Field>
            <div className="grid grid-2">
              <Field label="Vale em"><select className="select" value={form.unitId} onChange={(e) => setForm({ ...form, unitId: e.target.value })}>
                <option value="">Todas as unidades</option>{s.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select></Field>
              <Field label="Cobrança a cada"><select className="select" value={form.interval} onChange={(e) => setForm({ ...form, interval: e.target.value })}>
                <option value="1">1 mês</option><option value="3">3 meses</option><option value="6">6 meses</option><option value="12">12 meses</option>
              </select></Field>
              <Field label="Preço por cobrança (R$)" hint={price && Number(form.interval) > 1 ? `${money(Math.round(price / Number(form.interval)))} por mês` : undefined}><input className="input" inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} placeholder="99,90" /></Field>
              <Field label="Taxa de matrícula (R$)" hint="Opcional"><input className="input" inputMode="decimal" value={form.fee} onChange={(e) => setForm({ ...form, fee: e.target.value })} placeholder="0,00" /></Field>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { relative } from '../../lib/format';
import { Badge, Button, Card, ErrorBox, Field, LoadingRows, Modal, Stat, useToast, errMsg } from '../../ui';
import { useSession, useRequiredUnit, UnitPicker } from '../session';

const CAT_LABEL: Record<string, string> = { cardio: 'Cardio', maquina: 'Máquinas', peso_livre: 'Peso livre', acessorio: 'Acessórios', funcional: 'Funcional' };

export default function Equipment() {
  const s = useSession();
  const unitId = useRequiredUnit()!;
  const unit = s.units.find((u) => u.id === unitId);
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['equipment', unitId], queryFn: () => api.get('/api/equipment', { unitId }) });
  const types = useQuery({ queryKey: ['equipment-types'], queryFn: () => api.get<any[]>('/api/equipment/types') });
  const [adding, setAdding] = useState<null | { typeId: string; newName: string; newCat: string; brand: string; model: string; quantity: number }>(null);
  const manager = s.can('owner', 'manager');

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['equipment', unitId] });
    qc.invalidateQueries({ queryKey: ['exercises'] });
    qc.invalidateQueries({ queryKey: ['validate'] });
  };
  const patch = useMutation({
    mutationFn: ({ id, body }: { id: string; body: any }) => api.patch(`/api/equipment/${id}`, body),
    onSuccess: (r: any, v) => {
      invalidate();
      if (v.body.status === 'manutencao') toast(r.affectedWorkouts ? `Marcado em manutenção. ${r.affectedWorkouts} ficha(s) usam este equipamento: os instrutores vão ver o aviso.` : 'Marcado em manutenção.');
      else if (v.body.status === 'ok') toast('Equipamento de volta ao uso', 'ok');
    },
    onError: (e) => toast(errMsg(e), 'bad'),
  });
  const add = useMutation({
    mutationFn: () => api.post('/api/equipment', {
      unitId, quantity: adding!.quantity, brand: adding!.brand || null, model: adding!.model || null,
      ...(adding!.typeId === '__new' ? { newType: { name: adding!.newName, category: adding!.newCat } } : { equipmentTypeId: adding!.typeId }),
    }),
    onSuccess: () => { toast('Equipamento adicionado', 'ok'); setAdding(null); invalidate(); qc.invalidateQueries({ queryKey: ['equipment-types'] }); },
    onError: (e) => toast(errMsg(e), 'bad'),
  });
  const del = useMutation({ mutationFn: (id: string) => api.del(`/api/equipment/${id}`), onSuccess: invalidate });

  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const items: any[] = q.data?.items ?? [];
  const byCat: Record<string, any[]> = {};
  for (const i of items) (byCat[i.category] ??= []).push(i);
  const missing = (types.data ?? []).filter((t) => !items.some((i) => i.equipment_type_id === t.id));

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Equipamentos · {unit?.name}</h1>
          <p>O que cada unidade tem define quais exercícios entram na ficha. Máquina quebrada? Marque "em manutenção" e os instrutores são avisados.</p>
        </div>
        <div className="row wrap"><UnitPicker />{manager && <Button variant="primary" onClick={() => setAdding({ typeId: '', newName: '', newCat: 'maquina', brand: '', model: '', quantity: 1 })}>+ Equipamento</Button>}</div>
      </div>

      {q.data && (
        <div className="grid grid-3">
          <Stat label="Equipamentos cadastrados" value={items.reduce((a, i) => a + i.quantity, 0)} sub={`${items.length} tipos diferentes`} />
          <Stat label="Exercícios possíveis aqui" value={`${q.data.coverage.available} de ${q.data.coverage.total}`} sub="da biblioteca da rede" />
          <Stat label="Em manutenção" value={items.filter((i) => i.status === 'manutencao').length} tone={items.some((i) => i.status === 'manutencao') ? 'warn' : undefined} sub={`afeta ${q.data.coverage.maintenance} exercício(s)`} />
        </div>
      )}

      {!q.data ? <div className="card"><LoadingRows /></div> : Object.entries(byCat).map(([cat, list]) => (
        <Card key={cat} title={CAT_LABEL[cat] ?? cat} pad={false}>
          <table className="table" style={{ tableLayout: 'fixed' }}>
            <colgroup><col style={{ width: '28%' }} /><col style={{ width: 60 }} /><col /><col style={{ width: 190 }} /><col style={{ width: 200 }} /></colgroup>
            <tbody>
              {list.map((i) => (
                <tr key={i.id}>
                  <td><div style={{ fontWeight: 600 }}>{i.name}</div>{(i.brand || i.model) && <div className="faint" style={{ fontSize: 12.5 }}>{[i.brand, i.model].filter(Boolean).join(' · ')}</div>}</td>
                  <td className="num">{i.quantity}×</td>
                  <td className="faint" style={{ fontSize: 13 }}>{i.exercises} exercício(s) usam{i.notes ? ` · ${i.notes}` : ''}</td>
                  <td>{i.status === 'manutencao' ? <Badge tone="warn">Em manutenção · {relative(i.updated_at)}</Badge> : <Badge tone="ok">Em uso</Badge>}</td>
                  <td className="right">
                    <div className="row end">
                      {i.status === 'ok'
                        ? <Button size="sm" onClick={() => patch.mutate({ id: i.id, body: { status: 'manutencao', notes: prompt('O que aconteceu? (opcional)') || i.notes } })}>Marcar manutenção</Button>
                        : <Button size="sm" variant="primary" onClick={() => patch.mutate({ id: i.id, body: { status: 'ok', notes: null } })}>Voltou ao uso</Button>}
                      {manager && <Button size="sm" variant="ghost" aria-label="Remover" onClick={() => confirm(`Remover ${i.name} desta unidade?`) && del.mutate(i.id)}>✕</Button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ))}

      <Modal open={!!adding} onClose={() => setAdding(null)} title={`Adicionar equipamento em ${unit?.name}`} footer={
        <><Button onClick={() => setAdding(null)}>Cancelar</Button>
          <Button variant="primary" loading={add.isPending} disabled={!adding?.typeId || (adding.typeId === '__new' && adding.newName.trim().length < 2)} onClick={() => add.mutate()}>Adicionar</Button></>
      }>
        {adding && (
          <div className="col" style={{ gap: 14 }}>
            <Field label="Tipo">
              <select className="select" value={adding.typeId} onChange={(e) => setAdding({ ...adding, typeId: e.target.value })}>
                <option value="">Selecione…</option>
                {missing.length > 0 && <optgroup label="Ainda não tem nesta unidade">{missing.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>}
                <optgroup label="Já tem (adicionar outra marca/modelo)">{(types.data ?? []).filter((t) => !missing.includes(t)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>
                <option value="__new">+ Outro tipo de equipamento…</option>
              </select>
            </Field>
            {adding.typeId === '__new' && (
              <div className="grid grid-2">
                <Field label="Nome do equipamento"><input className="input" value={adding.newName} onChange={(e) => setAdding({ ...adding, newName: e.target.value })} placeholder="Ex.: Hack machine" /></Field>
                <Field label="Categoria"><select className="select" value={adding.newCat} onChange={(e) => setAdding({ ...adding, newCat: e.target.value })}>
                  {Object.entries(CAT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select></Field>
              </div>
            )}
            <div className="grid grid-3" style={{ gridTemplateColumns: '1fr 1fr 90px' }}>
              <Field label="Marca" hint="Opcional"><input className="input" value={adding.brand} onChange={(e) => setAdding({ ...adding, brand: e.target.value })} /></Field>
              <Field label="Modelo" hint="Opcional"><input className="input" value={adding.model} onChange={(e) => setAdding({ ...adding, model: e.target.value })} /></Field>
              <Field label="Qtd."><input className="input" type="number" min={1} value={adding.quantity} onChange={(e) => setAdding({ ...adding, quantity: Math.max(1, Number(e.target.value) || 1) })} /></Field>
            </div>
            {adding.typeId === '__new' && <p className="faint" style={{ fontSize: 12.5 }}>Equipamento novo ainda não tem exercícios na biblioteca. Um instrutor pode cadastrar os exercícios dele depois.</p>}
          </div>
        )}
      </Modal>
    </div>
  );
}

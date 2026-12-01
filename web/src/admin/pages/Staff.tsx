import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { ROLE_LABEL, WEEKDAYS, date, todayISO, addDaysISO } from '../../lib/format';
import { Badge, Button, Card, ErrorBox, Field, LoadingRows, Modal, useToast, errMsg } from '../../ui';

function summarizeShifts(shifts: any[]) {
  const byKey = new Map<string, number[]>();
  for (const s of shifts) {
    const k = `${s.start}–${s.end} · ${s.unit}`;
    byKey.set(k, [...(byKey.get(k) ?? []), s.weekday]);
  }
  return [...byKey.entries()].map(([k, wds]) => `${wds.map((w) => WEEKDAYS[w]).join(', ')} ${k}`);
}

export default function Staff() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['staff'], queryFn: () => api.get('/api/staff') });
  const [absence, setAbsence] = useState<{ staffId: string; date: string; reason: string } | null>(null);
  const [cref, setCref] = useState<{ id: string; name: string; cref: string; verified: boolean } | null>(null);
  const saveCref = useMutation({
    mutationFn: () => api.patch(`/api/staff/${cref!.id}/cref`, { cref: cref!.cref.trim() || null, verified: cref!.verified }),
    onSuccess: () => { toast('CREF atualizado', 'ok'); setCref(null); qc.invalidateQueries({ queryKey: ['staff'] }); },
    onError: (e) => toast(errMsg(e), 'bad'),
  });
  const add = useMutation({
    mutationFn: (b: any) => api.post('/api/staff/absences', b),
    onSuccess: () => { toast('Ausência registrada. O impacto aparece em Lotação.', 'ok'); setAbsence(null); qc.invalidateQueries({ queryKey: ['staff'] }); qc.invalidateQueries({ queryKey: ['occupancy'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); },
    onError: (e) => toast(errMsg(e), 'bad'),
  });
  const del = useMutation({
    mutationFn: (id: string) => api.del(`/api/staff/absences/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['staff'] }); qc.invalidateQueries({ queryKey: ['occupancy'] }); },
  });

  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Equipe</h1><p>Papéis, escalas e ausências avisadas.</p></div>
        <Button variant="primary" onClick={() => setAbsence({ staffId: '', date: addDaysISO(todayISO(), 1), reason: '' })}>Registrar ausência</Button>
      </div>

      <Card title="Próximas ausências" pad={false}>
        {!q.data ? <LoadingRows rows={2} /> : q.data.absences.length === 0 ? <div className="empty">Nenhuma ausência avisada.</div> : (
          <table className="table"><tbody>
            {q.data.absences.map((a: any) => (
              <tr key={a.id}><td className="num" style={{ width: 160 }}>{WEEKDAYS[new Date(a.date + 'T12:00:00Z').getUTCDay()]} {date(a.date)}</td><td style={{ fontWeight: 600 }}>{a.name}</td><td className="muted">{a.reason ?? '—'}</td>
                <td className="right"><Button size="sm" variant="ghost" onClick={() => del.mutate(a.id)}>Remover</Button></td></tr>
            ))}
          </tbody></table>
        )}
      </Card>

      <Card title="Pessoas" pad={false}>
        {!q.data ? <LoadingRows /> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Nome</th><th>Papel</th><th>CREF</th><th>Unidades</th><th>Escala</th></tr></thead>
              <tbody>
                {q.data.staff.map((p: any) => (
                  <tr key={p.id}>
                    <td><div style={{ fontWeight: 600 }}>{p.name}</div><div className="faint" style={{ fontSize: 12 }}>{p.email}</div></td>
                    <td><Badge tone={p.role === 'owner' ? 'brand' : p.role === 'instructor' ? 'info' : undefined}>{ROLE_LABEL[p.role]}</Badge></td>
                    <td>
                      <button className="btn ghost sm" style={{ padding: '0 6px' }} onClick={() => setCref({ id: p.id, name: p.name, cref: p.cref ?? '', verified: !!p.cref_verified_at })} title="Editar CREF">
                        {p.cref ? <><span className="mono">{p.cref}</span> {p.cref_verified_at ? <Badge tone="ok">conferido</Badge> : <Badge tone="warn">a conferir</Badge>}</> : <span className="faint">{p.role === 'instructor' ? 'cadastrar' : '—'}</span>}
                      </button>
                    </td>
                    <td className="muted">{p.units.length ? p.units.join(', ') : 'Todas'}</td>
                    <td className="muted" style={{ fontSize: 13 }}>{p.shifts.length ? summarizeShifts(p.shifts).map((l) => <div key={l}>{l}</div>) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="faint" style={{ fontSize: 13 }}>Cada funcionário também pode avisar a própria ausência pelo menu "Avisar ausência" no login dele.</p>

      <Modal open={!!cref} onClose={() => setCref(null)} title={`CREF de ${cref?.name ?? ''}`} footer={
        <><Button onClick={() => setCref(null)}>Cancelar</Button><Button variant="primary" loading={saveCref.isPending} onClick={() => saveCref.mutate()}>Salvar</Button></>
      }>
        {cref && (
          <div className="col" style={{ gap: 14 }}>
            <p className="muted">Só profissionais com CREF publicam fichas de treino (Lei 9.696/98). A ficha sai assinada com nome e número.</p>
            <Field label="Número do CREF" hint="Formato: 012345-G/SP"><input className="input mono" value={cref.cref} onChange={(e) => setCref({ ...cref, cref: e.target.value.toUpperCase() })} placeholder="012345-G/SP" /></Field>
            <label className="check"><input type="checkbox" checked={cref.verified} onChange={(e) => setCref({ ...cref, verified: e.target.checked })} /> Conferi o registro no site do CREF da região</label>
          </div>
        )}
      </Modal>

      <Modal open={!!absence} onClose={() => setAbsence(null)} title="Registrar ausência" footer={
        <><Button onClick={() => setAbsence(null)}>Cancelar</Button><Button variant="primary" loading={add.isPending} disabled={!absence?.staffId || !absence.date} onClick={() => add.mutate({ ...absence, reason: absence!.reason || undefined })}>Registrar</Button></>
      }>
        {absence && q.data && (
          <div className="col" style={{ gap: 14 }}>
            <Field label="Quem"><select className="select" value={absence.staffId} onChange={(e) => setAbsence({ ...absence, staffId: e.target.value })}>
              <option value="">Selecione…</option>
              {q.data.staff.filter((p: any) => p.role !== 'owner').map((p: any) => <option key={p.id} value={p.id}>{p.name} ({ROLE_LABEL[p.role]})</option>)}
            </select></Field>
            <Field label="Data"><input className="input" type="date" min={todayISO()} value={absence.date} onChange={(e) => setAbsence({ ...absence, date: e.target.value })} /></Field>
            <Field label="Motivo" hint="Opcional"><input className="input" value={absence.reason} onChange={(e) => setAbsence({ ...absence, reason: e.target.value })} /></Field>
          </div>
        )}
      </Modal>
    </div>
  );
}

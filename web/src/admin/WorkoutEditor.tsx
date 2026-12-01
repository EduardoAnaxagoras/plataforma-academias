import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { relative, date, todayISO, addDaysISO } from '../lib/format';
import { Badge, Button, ErrorBox, Field, Modal, Empty, LoadingRows, useToast, errMsg, Sparkline, useDebounced } from '../ui';
import { useSession } from './session';

export const MUSCLE_LABEL: Record<string, string> = {
  peito: 'Peito', costas: 'Costas', ombros: 'Ombros', biceps: 'Bíceps', triceps: 'Tríceps', quadriceps: 'Quadríceps',
  posterior: 'Posterior de coxa', gluteos: 'Glúteos', panturrilha: 'Panturrilha', core: 'Core / abdômen', cardio: 'Cardio', corpo_todo: 'Corpo todo',
};
const AVAIL_LABEL: Record<string, string> = { ausente: 'sem equipamento aqui', manutencao: 'em manutenção', ok: '', livre: '' };

type Item = { exerciseId: string | null; exercise: string; sets: number; reps: string; loadKg: number | null; restSeconds: number | null };
type Draft = { id?: string; name: string; goal: string; notes: string; unitId: string; reviewDue: string; items: Item[] };
type Issue = { level: 'bloqueio' | 'atencao' | 'info'; code: string; message: string; itemIndex?: number; substitutes?: { id: string; name: string; equipment: string }[] };

function ReviewBadge({ due }: { due: string | null }) {
  if (!due) return null;
  const t = todayISO();
  if (due < t) return <Badge tone="bad">Ficha vencida em {date(due)}</Badge>;
  const days = Math.round((Date.parse(due) - Date.parse(t)) / 86400000);
  return <Badge tone={days <= 7 ? 'warn' : undefined}>Revisar até {date(due)}</Badge>;
}

export function WorkoutEditor({ memberId, homeUnitId, memberNotes }: { memberId: string; homeUnitId: string; memberNotes?: string | null }) {
  const s = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['workouts', memberId], queryFn: () => api.get<any[]>(`/api/members/${memberId}/workouts`) });
  const [draft, setDraft] = useState<Draft | null>(null);
  const canEdit = s.can('owner', 'manager', 'instructor');
  const archive = useMutation({
    mutationFn: (id: string) => api.del(`/api/workouts/${id}`),
    onSuccess: () => { toast('Ficha arquivada'); qc.invalidateQueries({ queryKey: ['workouts', memberId] }); },
  });

  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <LoadingRows rows={4} />;

  const newDraft = (): Draft => ({
    name: `Treino ${String.fromCharCode(65 + q.data!.length)}`, goal: 'Hipertrofia', notes: '',
    unitId: homeUnitId, reviewDue: addDaysISO(todayISO(), 56), items: [],
  });
  const fromWorkout = (w: any): Draft => ({
    id: w.id, name: w.name, goal: w.goal ?? '', notes: w.notes ?? '', unitId: w.unit_id ?? homeUnitId,
    reviewDue: w.review_due ?? addDaysISO(todayISO(), 56),
    items: w.items.map((i: any) => ({ exerciseId: i.exercise_id, exercise: i.exercise, sets: i.sets, reps: i.reps, loadKg: i.load_kg === null ? null : Number(i.load_kg), restSeconds: i.rest_seconds })),
  });

  return (
    <div className="stack">
      {canEdit && <div className="row end"><Button variant="primary" onClick={() => setDraft(newDraft())}>+ Nova ficha</Button></div>}
      {q.data.length === 0 && <Empty icon="☰" title="Nenhuma ficha de treino">Monte a primeira ficha para o aluno ver no app.</Empty>}
      <div className="grid grid-2">
        {q.data.map((w) => (
          <div key={w.id} className="card">
            <div className="card-head" style={{ alignItems: 'flex-start' }}>
              <div>
                <h3>{w.name}</h3>
                <div className="faint" style={{ fontSize: 12 }}>
                  {w.unit ? `Montada para ${w.unit}` : 'Sem unidade'} · atualizada {relative(w.updated_at)}
                </div>
                <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                  {w.approved_by_cref ? <Badge tone="ok">✓ {w.approved_by_name} · CREF {w.approved_by_cref}</Badge> : <Badge tone="warn">Sem assinatura profissional</Badge>}
                  <ReviewBadge due={w.review_due} />
                </div>
              </div>
              {canEdit && <div className="row">
                <Button size="sm" onClick={() => setDraft(fromWorkout(w))}>Editar</Button>
                <Button size="sm" variant="ghost" onClick={() => confirm('Arquivar esta ficha?') && archive.mutate(w.id)} aria-label="Arquivar">✕</Button>
              </div>}
            </div>
            <div className="card-body" style={{ paddingTop: 6, paddingBottom: 6 }}>
              {w.notes && <p className="faint" style={{ fontSize: 13, padding: '6px 0' }}>{w.notes}</p>}
              {w.items.map((i: any, idx: number) => (
                <div key={i.id} className="exercise" style={{ padding: '9px 0' }}>
                  <div className="idx">{idx + 1}</div>
                  <div className="grow"><div style={{ fontWeight: 550 }}>{i.exercise}</div><div className="faint" style={{ fontSize: 13 }}>{i.sets} × {i.reps}{i.load_kg ? ` · ${Number(i.load_kg)} kg` : ''}</div></div>
                  {i.history?.length > 1 && <div title="Evolução da carga registrada pelo aluno"><Sparkline values={i.history.map(Number)} /><div className="faint" style={{ fontSize: 11, textAlign: 'right' }}>{Number(i.last_log?.load_kg)} kg</div></div>}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      {draft && <EditorModal draft={draft} setDraft={setDraft} memberId={memberId} memberNotes={memberNotes} onSaved={() => { setDraft(null); qc.invalidateQueries({ queryKey: ['workouts', memberId] }); }} />}
    </div>
  );
}

function EditorModal({ draft, setDraft, memberId, memberNotes, onSaved }: {
  draft: Draft; setDraft: (d: Draft | null) => void; memberId: string; memberNotes?: string | null; onSaved: () => void;
}) {
  const s = useSession();
  const toast = useToast();
  const [ack, setAck] = useState(false);
  const [changes, setChanges] = useState<{ from: string; to: string | null; reason: string }[]>([]);
  const lib = useQuery({ queryKey: ['exercises', draft.unitId], queryFn: () => api.get<any[]>('/api/exercises', { unitId: draft.unitId }) });
  const templates = useQuery({ queryKey: ['workout-templates'], queryFn: () => api.get<any[]>('/api/workout-templates') });
  const byId = useMemo(() => new Map((lib.data ?? []).map((e) => [e.id, e])), [lib.data]);
  const grouped = useMemo(() => {
    const g: Record<string, any[]> = {};
    for (const e of lib.data ?? []) (g[e.muscle_group] ??= []).push(e);
    return g;
  }, [lib.data]);

  // validação ao vivo (mesma regra que o servidor aplica ao publicar)
  const payloadItems = draft.items.filter((i) => i.exercise.trim());
  const key = useDebounced(JSON.stringify({ u: draft.unitId, i: payloadItems.map((i) => [i.exerciseId, i.exercise, i.sets, i.reps]) }), 350);
  const validation = useQuery({
    queryKey: ['validate', memberId, key],
    queryFn: () => api.post<{ issues: Issue[]; canPublish: boolean; professional: { name: string; cref: string | null } }>('/api/workouts/validate', { memberId, unitId: draft.unitId, items: payloadItems }),
    placeholderData: (p) => p,
  });
  const issues = validation.data?.issues ?? [];
  const warnings = issues.filter((i) => i.level === 'atencao');
  useEffect(() => setAck(false), [key]);

  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const setItem = (idx: number, patch: Partial<Item>) => set({ items: draft.items.map((it, i) => (i === idx ? { ...it, ...patch } : it)) });
  const blank = (): Item => ({ exerciseId: null, exercise: '', sets: 3, reps: '10-12', loadKg: null, restSeconds: 60 });
  const pickExercise = (idx: number, id: string) => {
    const e = byId.get(id);
    setItem(idx, { exerciseId: id || null, exercise: e?.name ?? '' });
  };
  const swap = (idx: number, sub: { id: string; name: string }) => setItem(idx, { exerciseId: sub.id, exercise: sub.name });

  async function applyTemplate(id: string) {
    if (!id) return;
    if (draft.items.some((i) => i.exercise) && !confirm('Substituir os exercícios atuais pelos do modelo?')) return;
    try {
      const r = await api.post(`/api/workout-templates/${id}/adapt`, { unitId: draft.unitId });
      set({ name: draft.id ? draft.name : r.name, goal: r.goal ?? draft.goal, items: r.items });
      setChanges(r.changes);
    } catch (e) { toast(errMsg(e), 'bad'); }
  }

  const save = useMutation({
    mutationFn: () => {
      const body = { name: draft.name, goal: draft.goal || null, notes: draft.notes || null, unitId: draft.unitId, reviewDue: draft.reviewDue, acknowledgeWarnings: ack, items: payloadItems };
      return draft.id ? api.put(`/api/workouts/${draft.id}`, body) : api.post(`/api/members/${memberId}/workouts`, body);
    },
    onSuccess: () => { toast('Ficha publicada. O aluno já vê no app.', 'ok'); onSaved(); },
    onError: (e) => toast(e instanceof ApiError ? e.message : errMsg(e), 'bad'),
  });

  const issuesFor = (idx: number) => issues.filter((i) => i.itemIndex === idx);
  const general = issues.filter((i) => i.itemIndex === undefined);
  const pro = validation.data?.professional;
  const unitName = s.units.find((u) => u.id === draft.unitId)?.name;

  return (
    <Modal wide open onClose={() => setDraft(null)} title={draft.id ? 'Editar ficha' : 'Nova ficha'} footer={
      <div className="row between grow wrap" style={{ gap: 10 }}>
        <div className="faint" style={{ fontSize: 12.5 }}>
          {pro?.cref ? <>Assinada por <b style={{ color: 'var(--text)' }}>{pro.name}</b> · CREF {pro.cref}</> : <span style={{ color: 'var(--bad)' }}>Seu usuário não tem CREF: não pode publicar fichas.</span>}
        </div>
        <div className="row">
          {warnings.length > 0 && validation.data?.canPublish && (
            <label className="check" style={{ fontSize: 13 }}><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> Li os {warnings.length} aviso(s) e assumo a ficha</label>
          )}
          <Button onClick={() => setDraft(null)}>Cancelar</Button>
          <Button variant="primary" loading={save.isPending}
            disabled={!draft.name.trim() || payloadItems.length === 0 || !validation.data?.canPublish || (warnings.length > 0 && !ack) || validation.isFetching}
            onClick={() => save.mutate()}>Publicar ficha</Button>
        </div>
      </div>
    }>
      <div className="col" style={{ gap: 14 }}>
        {memberNotes && <div className="alert warn"><div><b>Observações do aluno:</b> {memberNotes}</div></div>}
        <div className="grid grid-4" style={{ gridTemplateColumns: '2fr 1fr 1fr 1fr' }}>
          <Field label="Nome da ficha"><input className="input" value={draft.name} onChange={(e) => set({ name: e.target.value })} /></Field>
          <Field label="Objetivo">
            <select className="select" value={draft.goal} onChange={(e) => set({ goal: e.target.value })}>
              {['Hipertrofia', 'Emagrecimento', 'Condicionamento', 'Adaptação', 'Força', 'Reabilitação / mobilidade', 'Saúde e bem-estar'].map((g) => <option key={g}>{g}</option>)}
            </select>
          </Field>
          <Field label="Unidade" hint="O treino é conferido contra os equipamentos daqui">
            <select className="select" value={draft.unitId} onChange={(e) => set({ unitId: e.target.value })}>
              {s.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </Field>
          <Field label="Revisar até"><input className="input" type="date" min={todayISO()} value={draft.reviewDue} onChange={(e) => set({ reviewDue: e.target.value })} /></Field>
        </div>
        <div className="row wrap" style={{ gap: 10 }}>
          <select className="select" style={{ maxWidth: 320 }} value="" onChange={(e) => applyTemplate(e.target.value)} aria-label="Usar modelo">
            <option value="">Começar de um modelo…</option>
            {(templates.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.name} ({t.exercises} exercícios)</option>)}
          </select>
          <span className="faint" style={{ fontSize: 12.5 }}>O modelo é adaptado aos equipamentos de {unitName}.</span>
        </div>
        {changes.length > 0 && (
          <div className="alert info"><div>
            <b>Modelo adaptado para {unitName}:</b>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{changes.map((c, i) => <li key={i}>{c.from} → {c.to ?? 'removido (sem substituto)'} <span className="faint">({c.reason})</span></li>)}</ul>
          </div></div>
        )}

        <table className="table">
          <thead><tr><th>Exercício</th><th style={{ width: 70 }}>Séries</th><th style={{ width: 95 }}>Repetições</th><th style={{ width: 85 }}>Carga (kg)</th><th style={{ width: 85 }}>Descanso (s)</th><th style={{ width: 36 }} /></tr></thead>
          <tbody>
            {draft.items.map((it, idx) => {
              const ex = it.exerciseId ? byId.get(it.exerciseId) : undefined;
              const its = issuesFor(idx);
              return (
                <tr key={idx} style={its.some((i) => i.level === 'bloqueio') ? { background: 'var(--bad-soft)' } : its.some((i) => i.level === 'atencao') ? { background: 'var(--warn-soft)' } : undefined}>
                  <td>
                    <select className="select" value={it.exerciseId ?? ''} onChange={(e) => pickExercise(idx, e.target.value)} aria-label={`Exercício ${idx + 1}`}>
                      <option value="">{it.exerciseId || !it.exercise ? 'Escolha o exercício…' : `${it.exercise} (fora da biblioteca)`}</option>
                      {Object.entries(grouped).map(([g, list]) => (
                        <optgroup key={g} label={MUSCLE_LABEL[g] ?? g}>
                          {list.map((e) => <option key={e.id} value={e.id}>{e.name}{e.equipment ? ` · ${e.equipment}` : ' · peso do corpo'}{AVAIL_LABEL[e.availability] ? ` (${AVAIL_LABEL[e.availability]})` : ''}</option>)}
                        </optgroup>
                      ))}
                    </select>
                    {its.map((i, k) => (
                      <div key={k} style={{ fontSize: 12.5, marginTop: 6, color: i.level === 'bloqueio' ? 'var(--bad)' : i.level === 'atencao' ? 'var(--warn)' : 'var(--text-2)' }}>
                        {i.message}
                        {i.substitutes?.map((sub) => <button key={sub.id} type="button" className="btn sm" style={{ marginLeft: 6, height: 24 }} onClick={() => swap(idx, sub)}>Trocar por {sub.name}</button>)}
                      </div>
                    ))}
                    {ex?.cues && !its.length && <div className="faint" style={{ fontSize: 12, marginTop: 4 }}>{ex.cues}</div>}
                  </td>
                  <td><input className="input" type="number" min={1} max={20} value={it.sets} onChange={(e) => setItem(idx, { sets: Number(e.target.value) || 1 })} /></td>
                  <td><input className="input" value={it.reps} onChange={(e) => setItem(idx, { reps: e.target.value })} /></td>
                  <td><input className="input" type="number" min={0} step={0.5} value={it.loadKg ?? ''} onChange={(e) => setItem(idx, { loadKg: e.target.value === '' ? null : Number(e.target.value) })} /></td>
                  <td><input className="input" type="number" min={0} step={15} value={it.restSeconds ?? ''} onChange={(e) => setItem(idx, { restSeconds: e.target.value === '' ? null : Number(e.target.value) })} /></td>
                  <td><button className="btn ghost sm" type="button" aria-label="Remover exercício" onClick={() => set({ items: draft.items.filter((_, i) => i !== idx) })}>✕</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="row"><Button type="button" size="sm" onClick={() => set({ items: [...draft.items, blank()] })}>+ Exercício</Button>
          {lib.data && <span className="faint" style={{ fontSize: 12.5 }}>{lib.data.filter((e) => e.availability === 'ok' || e.availability === 'livre').length} de {lib.data.length} exercícios da biblioteca disponíveis em {unitName}.</span>}
        </div>

        <div className="card card-pad" style={{ background: 'var(--surface-2)' }}>
          <div className="row between" style={{ marginBottom: general.length ? 8 : 0 }}>
            <h3>Conferência da ficha</h3>
            {validation.isFetching ? <span className="spinner faint" /> : validation.data && (
              validation.data.canPublish
                ? <Badge tone={warnings.length ? 'warn' : 'ok'}>{warnings.length ? `${warnings.length} aviso(s)` : 'Tudo certo'}</Badge>
                : <Badge tone="bad">Bloqueada</Badge>
            )}
          </div>
          {general.map((i, k) => (
            <div key={k} className={`alert ${i.level === 'bloqueio' ? 'bad' : i.level === 'atencao' ? 'warn' : 'info'}`} style={{ marginTop: 6, padding: '8px 12px' }}>
              <div>{i.message}</div>
            </div>
          ))}
          {!general.length && !issues.some((i) => i.itemIndex !== undefined) && payloadItems.length > 0 && <p className="muted" style={{ fontSize: 13 }}>Equipamentos disponíveis, volume e perfil do aluno conferidos.</p>}
        </div>
        <Field label="Observações para o aluno"><input className="input" value={draft.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Aquecimento, cuidados, cadência…" /></Field>
      </div>
    </Modal>
  );
}

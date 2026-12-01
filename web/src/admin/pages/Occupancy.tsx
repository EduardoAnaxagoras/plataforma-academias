import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { api } from '../../lib/api';
import { WEEKDAYS, date } from '../../lib/format';
import { Card, ErrorBox, Skeleton, Segmented, Badge } from '../../ui';
import { useSession, useRequiredUnit, UnitPicker } from '../session';

/** Escala de cor sequencial (claro -> marca), legível nos dois temas. */
function heatColor(v: number, max: number) {
  const t = max ? Math.min(1, v / max) : 0;
  return `color-mix(in oklab, var(--brand) ${Math.round(8 + t * 82)}%, var(--surface))`;
}

export default function Occupancy() {
  const s = useSession();
  const unitId = useRequiredUnit()!;
  const [days, setDays] = useState<'30' | '60' | '120'>('60');
  const [view, setView] = useState<'presence' | 'ratio'>('presence');
  const q = useQuery({ queryKey: ['occupancy', unitId, days], queryFn: () => api.get('/api/occupancy', { unitId, days }) });

  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  const order = [1, 2, 3, 4, 5, 6, 0];
  const slot = (wd: number, h: number) => d?.slots.find((x: any) => x.weekday === wd && x.hour === h);
  const max = d ? Math.max(...d.slots.map((x: any) => (view === 'presence' ? x.presence : x.ratio ?? 0))) : 1;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Lotação e escala · {d?.unit.name ?? s.units.find((u) => u.id === unitId)?.name}</h1>
          <p>Cruza os check-ins com a escala dos instrutores para mostrar onde reforçar e onde dá para economizar.</p>
        </div>
        <div className="row wrap">
          <UnitPicker />
          <Segmented value={days} onChange={setDays} items={[{ value: '30', label: '30 dias' }, { value: '60', label: '60 dias' }, { value: '120', label: '120 dias' }]} />
        </div>
      </div>

      <Card title="Recomendações">
        {!d ? <Skeleton h={80} /> : d.insights.length === 0 ? <p className="muted">Nada fora do normal.</p> : (
          <div className="col" style={{ gap: 8 }}>
            {d.insights.map((i: any, idx: number) => (
              <div key={idx} className={`alert ${i.level === 'alta' ? 'bad' : i.level === 'media' ? 'warn' : 'info'}`}>
                <span aria-hidden>{i.level === 'alta' ? '●' : i.level === 'info' ? 'i' : '▲'}</span><div>{i.text}</div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title={view === 'presence' ? 'Pessoas no salão por horário (média)' : 'Alunos por instrutor'} actions={
        <Segmented value={view} onChange={setView} items={[{ value: 'presence', label: 'Lotação' }, { value: 'ratio', label: 'Alunos/instrutor' }]} />
      }>
        {!d ? <Skeleton h={260} /> : (
          <>
            <div className="table-wrap">
              <div className="heat" style={{ gridTemplateColumns: `44px repeat(${d.hours.length}, minmax(34px, 1fr))`, minWidth: 720 }}>
                <div />
                {d.hours.map((h: number) => <div key={h} className="lbl">{h}h</div>)}
                {order.map((wd) => (
                  <Row key={wd} wd={wd} hours={d.hours} slot={slot} max={max} view={view} />
                ))}
              </div>
            </div>
            <div className="row wrap" style={{ gap: 16, marginTop: 14, fontSize: 12.5 }}>
              <span className="row" style={{ gap: 6 }}><span style={{ width: 14, height: 14, borderRadius: 3, outline: '2px solid var(--bad)', outlineOffset: -2 }} /> crítico (sem instrutor ou &gt; {Math.round(d.limit * 1.3)} alunos/instrutor)</span>
              <span className="row" style={{ gap: 6 }}><span style={{ width: 14, height: 14, borderRadius: 3, outline: '2px dashed var(--warn)', outlineOffset: -2 }} /> atenção (&gt; {d.limit})</span>
              <span className="faint">{d.assumption}</span>
            </div>
          </>
        )}
      </Card>

      <Card title="Ausências avisadas (próximos 14 dias)" actions={<Link href="/equipe" className="btn sm">Gerenciar equipe</Link>}>
        {!d ? <Skeleton h={60} /> : d.absences.length === 0 ? <p className="muted">Ninguém avisou ausência nesta unidade.</p> : (
          <table className="table">
            <thead><tr><th>Data</th><th>Quem</th><th>Motivo</th><th>Pior horário sem essa pessoa</th></tr></thead>
            <tbody>
              {d.absences.map((a: any) => {
                const bad = a.worst && (a.worst.remaining === 0 || a.worst.presence / a.worst.remaining > d.limit);
                return (
                  <tr key={a.date + a.staff_id}>
                    <td className="num">{WEEKDAYS[a.weekday]} {date(a.date)}</td>
                    <td style={{ fontWeight: 600 }}>{a.name}</td>
                    <td className="muted">{a.reason ?? '—'}</td>
                    <td>{a.worst ? <Badge tone={bad ? 'bad' : 'ok'}>{a.worst.hour}h: ~{a.worst.presence} alunos, {a.worst.remaining} instrutor(es)</Badge> : <span className="faint">fora da escala</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}

function Row({ wd, hours, slot, max, view }: { wd: number; hours: number[]; slot: (wd: number, h: number) => any; max: number; view: 'presence' | 'ratio' }) {
  return (
    <>
      <div className="lbl" style={{ justifyContent: 'start' }}>{WEEKDAYS[wd]}</div>
      {hours.map((h) => {
        const x = slot(wd, h);
        const v = view === 'presence' ? x?.presence ?? 0 : x?.ratio ?? 0;
        const label = view === 'presence' ? Math.round(v) : x?.instructors ? Math.round(v) : x?.presence >= 5 ? '!' : '';
        const dark = max && v / max > 0.55;
        return (
          <div key={h} className={`cell ${x?.level === 'critico' ? 'crit' : x?.level === 'atencao' ? 'warn' : ''}`}
            style={{ background: v ? heatColor(v, max) : 'var(--surface-2)', color: dark ? '#fff' : 'var(--text-2)' }}
            title={`${WEEKDAYS[wd]} ${h}h · ~${x?.presence ?? 0} pessoas · ${x?.instructors ?? 0} instrutor(es)${x?.ratio ? ` · ${x.ratio} por instrutor` : ''}`}>
            {v >= 1 || label === '!' ? label : ''}
          </div>
        );
      })}
    </>
  );
}

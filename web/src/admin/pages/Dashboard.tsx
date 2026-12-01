import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { api } from '../../lib/api';
import { money, moneyShort, n, pct, monthLabel, METHOD_LABEL } from '../../lib/format';
import { Card, Stat, ErrorBox, Skeleton, Badge } from '../../ui';
import { useSession } from '../session';

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
}

export default function Dashboard() {
  const s = useSession();
  const q = useQuery({ queryKey: ['dashboard', s.unitId], queryFn: () => api.get('/api/dashboard', { unitId: s.unitId }) });
  const unitName = s.unitId ? s.units.find((u) => u.id === s.unitId)?.name : 'todas as unidades';

  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  const k = d?.kpis;
  const delinquency = k && k.active ? k.overdue_members / k.active : 0;
  const maxRev = d ? Math.max(1, ...d.revenue.map((r: any) => r.cents)) : 1;
  const methodsTotal = d ? d.methods.reduce((a: number, m: any) => a + m.cents, 0) : 0;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>{greeting()}, {s.staff.name.split(' ')[0]}</h1>
          <p>Resumo de {unitName}.</p>
        </div>
        <div className="row">
          <Link href="/alunos/novo" className="btn primary">+ Novo aluno</Link>
        </div>
      </div>

      {!k ? (
        <div className="grid grid-4">{Array.from({ length: 4 }, (_, i) => <div key={i} className="card card-pad"><Skeleton h={14} w="50%" /><Skeleton h={30} w="70%" style={{ marginTop: 10 }} /></div>)}</div>
      ) : (
        <div className="grid grid-4">
          <Stat label="Alunos ativos" value={n(k.active)} sub={`${n(k.frozen)} trancados · +${k.new_this_month} / −${k.cancelled_this_month} no mês`} />
          <Stat label="Receita recorrente (mês)" value={moneyShort(k.mrr_cents)} sub={`ticket médio ${money(k.active ? k.mrr_cents / k.active : 0)}`} />
          <Stat label="Inadimplência" value={pct(delinquency)} tone={delinquency > 0.08 ? 'bad' : delinquency > 0.04 ? 'warn' : 'ok'}
            sub={<Link href="/cobrancas">{n(k.overdue_members)} alunos · {money(k.overdue_cents)} em atraso →</Link>} />
          <Stat label="Check-ins (30 dias)" value={n(k.checkins_30d)} sub={`média de ${n(Math.round(k.checkins_30d / 26))} por dia aberto`} />
        </div>
      )}

      {d?.alerts?.length > 0 && (
        <div className="col">
          {d.alerts.map((a: any, i: number) => (
            <div key={i} className={`alert ${a.level === 'alta' ? 'bad' : 'warn'}`}>
              <span aria-hidden>{a.level === 'alta' ? '●' : '▲'}</span>
              <div className="grow">{a.text}</div>
              {a.link && <Link href={a.link} className="btn sm">Ver</Link>}
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-2-1">
        <Card title="Receita recebida por mês" actions={k && <span className="faint" style={{ fontSize: 13 }}>a receber em 7 dias: <b>{money(k.due_next_7d_cents)}</b></span>}>
          {!d ? <Skeleton h={160} /> : d.revenue.length === 0 ? <div className="faint">Sem pagamentos ainda.</div> : (
            <div className="bars" role="img" aria-label="Receita por mês">
              {d.revenue.map((r: any) => (
                <div key={r.month} className="bar" title={`${monthLabel(r.month)}${r.month === d.today.slice(0, 7) ? ' (mês em andamento)' : ''}: ${money(r.cents)} (${r.payments} pagamentos)`}>
                  <div style={{ height: `${(r.cents / maxRev) * 100}%`, ...(r.month === d.today.slice(0, 7) ? { opacity: 0.4, backgroundImage: 'repeating-linear-gradient(45deg, transparent 0 4px, rgb(255 255 255 / .25) 4px 8px)' } : {}) }} />
                  <span>{monthLabel(r.month)}{r.month === d.today.slice(0, 7) ? '*' : ''}</span>
                </div>
              ))}
            </div>
          )}
          {d && <div className="faint" style={{ fontSize: 12, marginTop: 8 }}>* mês em andamento</div>}
        </Card>
        <Card title="Como os alunos pagam (30 dias)">
          {!d ? <Skeleton h={140} /> : (
            <div className="col" style={{ gap: 12 }}>
              {d.methods.map((m: any) => (
                <div key={m.method}>
                  <div className="row between" style={{ fontSize: 14 }}><span>{METHOD_LABEL[m.method] ?? m.method}</span><span className="num faint">{pct(m.cents / methodsTotal)}</span></div>
                  <div style={{ height: 6, background: 'var(--surface-2)', borderRadius: 4, marginTop: 4 }}>
                    <div style={{ width: `${(m.cents / methodsTotal) * 100}%`, height: '100%', background: 'var(--brand)', borderRadius: 4 }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Card title="Por unidade" pad={false}>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Unidade</th><th className="right">Ativos</th><th className="right">Inadimplentes</th><th className="right">Check-ins 30d</th><th className="right">Visitas por aluno/mês</th><th /></tr></thead>
            <tbody>
              {(d?.byUnit ?? []).map((u: any) => {
                const rate = u.active ? u.overdue_members / u.active : 0;
                return (
                  <tr key={u.id}>
                    <td style={{ fontWeight: 600 }}>{u.name}</td>
                    <td className="right num">{n(u.active)}</td>
                    <td className="right num">{n(u.overdue_members)} <Badge tone={rate > 0.08 ? 'bad' : rate > 0.04 ? 'warn' : 'ok'}>{pct(rate)}</Badge></td>
                    <td className="right num">{n(u.checkins_30d)}</td>
                    <td className="right num">{u.active ? (u.checkins_30d / u.active).toFixed(1) : '—'}</td>
                    <td className="right"><button className="btn sm" onClick={() => s.setUnitId(u.id)}>Filtrar</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

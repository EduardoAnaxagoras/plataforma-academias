import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { api } from '../../lib/api';
import { date, money, n, METHOD_LABEL } from '../../lib/format';
import { Badge, Button, ErrorBox, LoadingRows, Empty, Tabs, useDebounced } from '../../ui';
import { useSession } from '../session';
import { ReceiveModal, whatsappReminder } from '../components';

type Status = 'overdue' | 'due_soon' | 'open' | 'paid';
const PAGE = 50;

export default function Invoices() {
  const s = useSession();
  const [status, setStatus] = useState<Status>('overdue');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [receive, setReceive] = useState<any>(null);
  const dq = useDebounced(q.trim(), 250);
  const list = useQuery({
    queryKey: ['invoices', status, s.unitId, dq, page],
    queryFn: () => api.get('/api/invoices', { status, unitId: s.unitId, q: dq, offset: page * PAGE, limit: PAGE }),
    placeholderData: (p) => p,
  });
  const change = (v: Status) => { setStatus(v); setPage(0); };
  const d = list.data;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Cobranças</h1>
          <p>{d ? <>{n(d.summary.count)} cobranças · <b style={{ color: 'var(--text)' }}>{money(d.summary.cents)}</b>{status === 'paid' ? ' recebidos' : ' em aberto'}</> : 'Carregando…'}</p>
        </div>
        {s.can('owner', 'manager') && <Link href="/conciliacao" className="btn">Conciliação com o provedor</Link>}
      </div>

      <div className="card">
        <div className="row between wrap" style={{ padding: '0 8px 0 8px', gap: 12 }}>
          <Tabs value={status} onChange={change} items={[
            { value: 'overdue', label: 'Em atraso' }, { value: 'due_soon', label: 'Vencem em 7 dias' }, { value: 'open', label: 'Todas em aberto' }, { value: 'paid', label: 'Pagas' },
          ]} />
          <input className="input" type="search" placeholder="Filtrar por aluno…" style={{ maxWidth: 260, height: 34, margin: '8px 6px' }} value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
        </div>
        {list.error ? <div className="card-body"><ErrorBox error={list.error} onRetry={() => list.refetch()} /></div>
          : !d ? <LoadingRows />
          : d.items.length === 0 ? <Empty icon="✓" title={status === 'overdue' ? 'Nenhuma cobrança em atraso' : 'Nada por aqui'} />
          : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Aluno</th><th>Unidade</th><th>Vencimento</th><th className="right">Valor</th><th>Situação</th><th /></tr></thead>
                <tbody>
                  {d.items.map((i: any) => (
                    <tr key={i.id}>
                      <td><Link href={`/alunos/${i.member_id}`} style={{ color: 'inherit', fontWeight: 600 }}>{i.member}</Link>{i.kind === 'enrollment' && <div className="faint" style={{ fontSize: 12 }}>Taxa de matrícula</div>}</td>
                      <td className="muted">{i.unit}</td>
                      <td className="num">{date(i.due_date)}</td>
                      <td className="right num">{money(i.amount_cents - (i.status === 'paid' ? 0 : i.paid_cents))}</td>
                      <td>
                        {i.status === 'paid' ? <Badge tone="ok">Pago em {new Date(i.paid_at).toLocaleDateString('pt-BR')}</Badge>
                          : i.days_late > 0 ? <Badge tone={i.days_late > s.tenant.grace_days ? 'bad' : 'warn'}>{i.days_late} {i.days_late === 1 ? 'dia' : 'dias'} de atraso{i.days_late > s.tenant.grace_days ? ' · bloqueado' : ''}</Badge>
                          : <Badge tone="warn">{i.days_late === 0 ? 'Vence hoje' : `Vence em ${-i.days_late} dias`}</Badge>}
                      </td>
                      <td className="right">
                        <div className="row end">
                          {i.status === 'open' && (() => { const l = whatsappReminder({ name: i.member, phone: i.phone }, i, s.tenant.name); return l && <a className="btn sm ghost" href={l} target="_blank" rel="noreferrer" title="Abre o WhatsApp com a mensagem pronta">Lembrar</a>; })()}
                          {i.status === 'open' && <Button size="sm" onClick={() => setReceive(i)}>Receber</Button>}
                          {i.status === 'paid' && <Link href={`/recibo/${i.id}`} className="btn sm ghost">Recibo</Link>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        {d && d.summary.count > PAGE && (
          <div className="row between" style={{ padding: 12, borderTop: '1px solid var(--border)' }}>
            <span className="faint" style={{ fontSize: 13 }}>{page * PAGE + 1}–{Math.min((page + 1) * PAGE, d.summary.count)} de {n(d.summary.count)}</span>
            <div className="row">
              <Button size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Anterior</Button>
              <Button size="sm" disabled={(page + 1) * PAGE >= d.summary.count} onClick={() => setPage(page + 1)}>Próxima</Button>
            </div>
          </div>
        )}
      </div>
      <p className="faint" style={{ fontSize: 13 }}>
        Alunos com atraso acima de {s.tenant.grace_days} dias são bloqueados na entrada (a recepção pode liberar com justificativa).
        Formas aceitas na recepção: {['pix', 'cash', 'pos', 'card'].map((k) => METHOD_LABEL[k]).join(', ')}.
      </p>
      <ReceiveModal invoice={receive} onClose={() => setReceive(null)} />
    </div>
  );
}

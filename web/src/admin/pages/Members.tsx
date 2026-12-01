import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'wouter';
import { api } from '../../lib/api';
import { cpfMask, n, relative, money } from '../../lib/format';
import { Badge, ErrorBox, LoadingRows, Empty, Segmented, useDebounced } from '../../ui';
import { useSession } from '../session';

type Status = 'all' | 'active' | 'overdue' | 'frozen' | 'cancelled';

export function MembershipBadge({ status, overdue }: { status: string | null; overdue?: number }) {
  if (overdue && overdue > 0) return <Badge tone="bad">Em atraso</Badge>;
  if (status === 'active') return <Badge tone="ok">Ativo</Badge>;
  if (status === 'frozen') return <Badge tone="info">Trancado</Badge>;
  return <Badge>Sem matrícula</Badge>;
}

export default function Members() {
  const s = useSession();
  const [, navigate] = useLocation();
  const [q, setQ] = useState(() => sessionStorage.getItem('members:q') ?? '');
  const [status, setStatus] = useState<Status>(() => (sessionStorage.getItem('members:status') as Status) ?? 'all');
  const dq = useDebounced(q.trim(), 250);
  useEffect(() => { sessionStorage.setItem('members:q', q); sessionStorage.setItem('members:status', status); }, [q, status]);

  const list = useInfiniteQuery({
    queryKey: ['members', s.unitId, dq, status],
    queryFn: ({ pageParam }) => api.get('/api/members', { q: dq, status, unitId: s.unitId, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: any) => last.nextCursor ?? undefined,
    placeholderData: (prev) => prev,
  });

  // carrega a próxima página ao chegar perto do fim da lista
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => {
      if (e[0].isIntersecting && list.hasNextPage && !list.isFetchingNextPage) list.fetchNextPage();
    }, { rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  }, [list.hasNextPage, list.isFetchingNextPage, list.fetchNextPage]);

  const items = list.data?.pages.flatMap((p: any) => p.items) ?? [];
  const total = list.data?.pages[0]?.total;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Alunos</h1>
          <p>{total !== undefined ? `${n(total)} ${total === 1 ? 'aluno' : 'alunos'}` : 'Carregando…'}</p>
        </div>
        {s.can('owner', 'manager', 'reception') && <Link href="/alunos/novo" className="btn primary">+ Novo aluno</Link>}
      </div>

      <div className="row wrap" style={{ gap: 12 }}>
        <input
          className="input" style={{ maxWidth: 380 }} type="search" placeholder="Buscar por nome ou CPF…"
          value={q} onChange={(e) => setQ(e.target.value)} autoFocus aria-label="Buscar aluno"
        />
        <Segmented value={status} onChange={setStatus} items={[
          { value: 'all', label: 'Todos' }, { value: 'active', label: 'Ativos' }, { value: 'overdue', label: 'Em atraso' },
          { value: 'frozen', label: 'Trancados' }, { value: 'cancelled', label: 'Sem matrícula' },
        ]} />
        {list.isFetching && !list.isFetchingNextPage && <span className="spinner faint" aria-label="Atualizando" />}
      </div>

      <div className="card">
        {list.error ? <div className="card-body"><ErrorBox error={list.error} onRetry={() => list.refetch()} /></div>
          : list.isLoading ? <LoadingRows rows={8} />
          : items.length === 0 ? <Empty icon="⌕" title="Nenhum aluno encontrado">{dq ? 'Tente outro nome ou parte do CPF.' : 'Cadastre o primeiro aluno ou importe uma planilha.'}</Empty>
          : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Nome</th><th>CPF</th><th>Unidade</th><th>Plano</th><th>Situação</th><th>Último treino</th></tr></thead>
                <tbody>
                  {items.map((m: any) => (
                    <tr key={m.id} className="clickable" onClick={() => navigate(`/alunos/${m.id}`)}>
                      <td><Link href={`/alunos/${m.id}`} style={{ color: 'inherit', fontWeight: 600 }} onClick={(e) => e.stopPropagation()}>{m.name}</Link></td>
                      <td className="mono faint">{cpfMask(m.cpf)}</td>
                      <td>{m.unit}</td>
                      <td className="muted">{m.plan ?? '—'}</td>
                      <td><MembershipBadge status={m.status} overdue={m.overdue_count} />{m.overdue_count > 0 && <span className="faint num" style={{ fontSize: 12, marginLeft: 6 }}>{money(m.overdue_cents)}</span>}</td>
                      <td className="faint">{relative(m.last_checkin)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div ref={sentinel} style={{ padding: 12, textAlign: 'center' }} className="faint">
                {list.isFetchingNextPage ? <span className="spinner" /> : list.hasNextPage ? '' : items.length > 20 ? 'Fim da lista' : ''}
              </div>
            </div>
          )}
      </div>
    </div>
  );
}

import { useInfiniteQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { Button, Card, ErrorBox, LoadingRows, Badge } from '../../ui';

const ACTION_LABEL: Record<string, string> = {
  login: 'Entrou no sistema', 'aluno.criado': 'Cadastrou aluno', 'aluno.alterado': 'Alterou dados de aluno', 'matricula.criada': 'Criou matrícula',
  'matricula.trancada': 'Trancou matrícula', 'matricula.destrancada': 'Destrancou matrícula', 'matricula.cancelada': 'Cancelou matrícula',
  'pagamento.manual': 'Recebeu pagamento na recepção', 'pagamento.recebido': 'Pagamento confirmado pelo provedor', 'acesso.liberado_manualmente': 'Liberou acesso bloqueado',
  'plano.criado': 'Criou plano', 'plano.alterado': 'Alterou plano', 'config.carencia_alterada': 'Alterou carência de inadimplência',
  'importacao.alunos': 'Importou planilha de alunos', 'exportacao.completa': 'Exportou todos os dados', 'exportacao.tabela': 'Exportou tabela',
  'treino.criado': 'Criou ficha de treino', 'treino.alterado': 'Alterou ficha de treino', 'treino.arquivado': 'Arquivou ficha', 'equipe.ausencia_avisada': 'Avisou ausência',
  'equipe.ausencia_removida': 'Removeu ausência', 'conciliacao.pagamento_aplicado': 'Aplicou pagamento pela conciliação', 'cobranca.rotina_manual': 'Rodou rotina de cobrança',
  'aluno.gerou_pagamento': 'Aluno gerou Pix/boleto no app', 'sistema.dados_demo_gerados': 'Dados de demonstração gerados',
};
const SENSITIVE = ['acesso.liberado_manualmente', 'exportacao.completa', 'config.carencia_alterada', 'matricula.cancelada', 'conciliacao.pagamento_aplicado'];

export default function Audit() {
  const q = useInfiniteQuery({
    queryKey: ['audit'],
    queryFn: ({ pageParam }) => api.get('/api/audit', { before: pageParam }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (l: any) => l.next ?? undefined,
  });
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const items = q.data?.pages.flatMap((p: any) => p.items) ?? [];
  return (
    <div className="stack">
      <div className="page-head"><div><h1>Auditoria</h1><p>Quem fez o quê e quando. O registro não pode ser apagado nem alterado pelo sistema.</p></div></div>
      <Card pad={false}>
        {q.isLoading ? <LoadingRows /> : (
          <table className="table">
            <thead><tr><th>Quando</th><th>Quem</th><th>Ação</th><th>Detalhes</th></tr></thead>
            <tbody>{items.map((a: any) => (
              <tr key={a.id}>
                <td className="num faint" style={{ whiteSpace: 'nowrap' }}>{dateTime(a.created_at)}</td>
                <td>{a.actor}{a.actor_type !== 'staff' && <span className="faint"> ({a.actor_type === 'member' ? 'aluno' : 'sistema'})</span>}</td>
                <td>{SENSITIVE.includes(a.action) ? <Badge tone="warn">{ACTION_LABEL[a.action] ?? a.action}</Badge> : ACTION_LABEL[a.action] ?? a.action}</td>
                <td className="mono faint" style={{ fontSize: 12, maxWidth: 380 }}><div className="ellipsis">{a.data ? JSON.stringify(a.data) : ''}</div></td>
              </tr>
            ))}</tbody>
          </table>
        )}
        {q.hasNextPage && <div style={{ padding: 12, textAlign: 'center' }}><Button onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage}>Carregar mais</Button></div>}
      </Card>
    </div>
  );
}

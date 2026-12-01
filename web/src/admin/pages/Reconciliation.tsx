import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { api } from '../../lib/api';
import { dateTime, n } from '../../lib/format';
import { Badge, Button, Card, ErrorBox, LoadingRows, useToast, errMsg } from '../../ui';

const TYPE_LABEL: Record<string, string> = {
  webhook_perdido: 'Pagamento confirmado pelo provedor, não registrado aqui',
  pago_sem_cobranca: 'Pagamento sem cobrança correspondente',
  valor_divergente: 'Valor diferente do cobrado',
  pago_em_cancelada: 'Pagamento em cobrança cancelada',
  pagamento_parcial: 'Pagamento parcial',
  pago_a_maior: 'Pago a mais',
  pago_a_menor: 'Pago a menos',
  webhook_com_erro: 'Aviso do provedor com erro',
};

export default function Reconciliation() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['reconciliation'], queryFn: () => api.get('/api/reconciliation') });
  const apply = useMutation({
    mutationFn: (chargeId: string) => api.post('/api/reconciliation/apply', { chargeId }),
    onSuccess: () => { toast('Pagamento aplicado', 'ok'); qc.invalidateQueries({ queryKey: ['reconciliation'] }); qc.invalidateQueries({ queryKey: ['invoices'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); },
    onError: (e) => toast(errMsg(e), 'bad'),
  });
  const run = useMutation({
    mutationFn: () => api.post('/api/billing/run'),
    onSuccess: (r: any) => { toast(r.created ? `${r.created} cobranças geradas` : 'Nenhuma cobrança nova: tudo em dia', 'ok'); qc.invalidateQueries({ queryKey: ['invoices'] }); },
    onError: (e) => toast(errMsg(e), 'bad'),
  });

  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Conciliação</h1><p>Compara o que o provedor de pagamento recebeu com o que está registrado aqui. Meta: zero divergências.</p></div>
        <div className="row">
          <Button onClick={() => run.mutate()} loading={run.isPending} title="A rotina já roda sozinha a cada hora; é segura para rodar de novo">Rodar rotina de cobrança</Button>
          <Button variant="primary" onClick={() => q.refetch()} loading={q.isFetching}>Conferir agora</Button>
        </div>
      </div>
      <div className="alert info"><div>Ambiente local: o provedor é <b>simulado</b>. No app do aluno, pague uma cobrança com "simular pagamento com webhook perdido" para ver uma divergência aparecer aqui.</div></div>
      <Card title={d ? (d.issues.length ? `${n(d.issues.length)} divergência(s)` : 'Tudo conciliado') : 'Conferindo…'} actions={d && <span className="faint" style={{ fontSize: 13 }}>conferido {dateTime(d.checked_at)} · {n(d.provider_paid_count)} pagamentos no provedor</span>} pad={false}>
        {!d ? <LoadingRows rows={3} /> : d.issues.length === 0 ? <div className="empty"><div className="icon">✓</div>Nenhuma diferença entre o provedor e o sistema.</div> : (
          <table className="table">
            <thead><tr><th>Gravidade</th><th>Tipo</th><th>Aluno</th><th>Detalhe</th><th /></tr></thead>
            <tbody>{d.issues.map((i: any, idx: number) => (
              <tr key={idx}>
                <td><Badge tone={i.severity === 'alta' ? 'bad' : 'warn'}>{i.severity}</Badge></td>
                <td style={{ fontWeight: 600 }}>{TYPE_LABEL[i.type] ?? i.type}</td>
                <td>{i.member ?? '—'}</td>
                <td className="muted" style={{ fontSize: 13 }}>{i.detail}</td>
                <td className="right">{i.fixable && i.charge_id ? <Button size="sm" variant="primary" loading={apply.isPending && apply.variables === i.charge_id} onClick={() => apply.mutate(i.charge_id)}>Aplicar pagamento</Button> : i.invoice_id ? <Link className="btn sm" href={`/recibo/${i.invoice_id}`}>Ver</Link> : null}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Card>
    </div>
  );
}

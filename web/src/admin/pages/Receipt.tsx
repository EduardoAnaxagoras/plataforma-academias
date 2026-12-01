import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { cpfMask, dateTime, money, METHOD_LABEL } from '../../lib/format';
import { Button, ErrorBox, LoadingRows } from '../../ui';

export function ReceiptView({ r }: { r: any }) {
  return (
    <div className="card card-pad" style={{ maxWidth: 560 }}>
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <div><h2>{r.tenant}</h2><div className="faint" style={{ fontSize: 13 }}>Unidade {r.unit}{r.address ? ` · ${r.address}` : ''}</div></div>
        <div style={{ textAlign: 'right' }}><div style={{ fontWeight: 700, fontSize: 18 }}>RECIBO</div><div className="faint mono" style={{ fontSize: 11 }}>{r.id.slice(0, 8).toUpperCase()}</div></div>
      </div>
      <hr style={{ border: 0, borderTop: '1px solid var(--border)', margin: '18px 0' }} />
      <p style={{ lineHeight: 1.7 }}>
        Recebemos de <b>{r.member}</b> (CPF {cpfMask(r.cpf)}) a quantia de <b>{money(r.paid_cents)}</b>,
        referente a {r.kind === 'enrollment' ? 'taxa de matrícula' : <>mensalidade do período de <b>{r.period_start}</b> a <b>{r.period_end}</b></>}.
      </p>
      <table className="table" style={{ marginTop: 14 }}>
        <thead><tr><th>Data</th><th>Forma</th><th className="right">Valor</th></tr></thead>
        <tbody>{(r.payments ?? []).map((p: any, i: number) => <tr key={i}><td>{dateTime(p.at)}</td><td>{METHOD_LABEL[p.method] ?? p.method}</td><td className="right num">{money(p.amount_cents)}</td></tr>)}</tbody>
      </table>
      <p className="faint" style={{ fontSize: 12, marginTop: 18 }}>Documento sem valor fiscal. Emitido em {dateTime(new Date())}.</p>
    </div>
  );
}

export default function Receipt({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['receipt', id], queryFn: () => api.get(`/api/invoices/${id}/receipt`) });
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <LoadingRows />;
  return (
    <div className="stack">
      <div className="row no-print"><Button onClick={() => history.back()}>← Voltar</Button><Button variant="primary" onClick={() => print()}>Imprimir / salvar PDF</Button></div>
      <ReceiptView r={q.data} />
    </div>
  );
}

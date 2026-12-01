import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { n } from '../../lib/format';
import { Button, Card, useToast, errMsg } from '../../ui';
import { useSession } from '../session';

const TABLE_LABEL: Record<string, string> = {
  unidades: 'Unidades', equipe: 'Equipe', escalas: 'Escalas', alunos: 'Alunos', planos: 'Planos', matriculas: 'Matrículas',
  cobrancas: 'Cobranças', pagamentos: 'Pagamentos', checkins: 'Check-ins', treinos: 'Treinos', registros_de_carga: 'Registros de carga', auditoria: 'Auditoria',
};

export default function DataPage() {
  const s = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const [csv, setCsv] = useState<string | null>(null);
  const [fileName, setFileName] = useState('');
  const [report, setReport] = useState<any>(null);
  const tables = useQuery({ queryKey: ['export-tables'], queryFn: () => api.get<string[]>('/api/export/tables'), enabled: s.can('owner') });

  const run = useMutation({
    mutationFn: (commit: boolean) => api.post('/api/import/members', { csv, commit }),
    onSuccess: (r: any) => {
      setReport(r);
      if (r.committed) {
        toast(`${n(r.imported)} alunos importados`, 'ok');
        qc.invalidateQueries({ queryKey: ['members'] });
        qc.invalidateQueries({ queryKey: ['dashboard'] });
        setCsv(null);
      }
    },
    onError: (e) => toast(errMsg(e), 'bad'),
  });

  async function onFile(f: File | undefined) {
    if (!f) return;
    if (f.size > 5_000_000) return toast('Arquivo maior que 5 MB. Divida a planilha.', 'bad');
    const buf = await f.arrayBuffer();
    // Excel em português costuma salvar CSV em Windows-1252: tenta UTF-8 e cai para latin1 se houver caracteres inválidos
    let text = new TextDecoder('utf-8').decode(buf);
    if (text.includes('�')) text = new TextDecoder('windows-1252').decode(buf);
    setCsv(text);
    setFileName(f.name);
    setReport(null);
  }

  return (
    <div className="stack">
      <div className="page-head"><div><h1>Importar e exportar</h1><p>Migração vinda do sistema anterior e exportação completa dos seus dados, a qualquer momento.</p></div></div>

      <Card title="1. Importar alunos de planilha" actions={<a className="btn sm" href="/api/import/template.csv">Baixar modelo</a>}>
        <div className="col" style={{ gap: 14 }}>
          <p className="muted">
            Colunas aceitas: <span className="mono">nome, cpf, unidade</span> (obrigatórias) e <span className="mono">email, telefone, nascimento, plano, inicio, dia_vencimento, responsavel, cpf_responsavel</span>.
            Primeiro o sistema <b>simula</b> e mostra os erros linha a linha; nada é gravado até você confirmar, e a importação é tudo-ou-nada.
            Matrículas importadas só geram cobranças a partir de hoje (o histórico de pagamentos do sistema anterior é importado à parte).
          </p>
          <label className="btn" style={{ alignSelf: 'flex-start' }}>
            Escolher arquivo CSV
            <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} />
          </label>
          {csv && (
            <div className="row wrap">
              <span className="muted">{fileName} · {n(csv.split(/\r?\n/).filter(Boolean).length - 1)} linhas</span>
              <Button variant="primary" loading={run.isPending && !run.variables} onClick={() => run.mutate(false)}>Simular importação</Button>
            </div>
          )}
          {report && !report.committed && (
            <div className="col" style={{ gap: 10 }}>
              <div className={`alert ${report.errors.length ? 'warn' : 'ok'}`}>
                <div className="grow"><b>{n(report.valid)} linhas válidas</b>{report.errors.length > 0 && <> e <b>{n(report.errors.length)} com erro</b>. Corrija a planilha e envie de novo.</>}</div>
                {report.errors.length === 0 && report.valid > 0 && <Button variant="primary" loading={run.isPending} onClick={() => run.mutate(true)}>Importar {n(report.valid)} alunos</Button>}
              </div>
              {report.errors.length > 0 && (
                <div className="card" style={{ maxHeight: 320, overflow: 'auto' }}>
                  <table className="table"><thead><tr><th>Linha</th><th>Campo</th><th>Problema</th></tr></thead>
                    <tbody>{report.errors.slice(0, 300).map((e: any, i: number) => <tr key={i}><td className="num">{e.line}</td><td className="mono">{e.field}</td><td>{e.message}</td></tr>)}</tbody>
                  </table>
                </div>
              )}
            </div>
          )}
          {report?.committed && <div className="alert ok">Importação concluída: {n(report.imported)} alunos, {n(report.enrolled)} matrículas.</div>}
        </div>
      </Card>

      {s.can('owner') && (
        <Card title="2. Exportar todos os dados" actions={<a className="btn primary sm" href="/api/export/full.json">Exportação completa (JSON)</a>}>
          <p className="muted" style={{ marginBottom: 14 }}>
            Os dados são da academia. Exporte quando quiser, sem pedir ao suporte e sem multa. Senhas e segredos de acesso nunca saem. Cada exportação fica registrada na auditoria.
          </p>
          <div className="row wrap" style={{ gap: 8 }}>
            {(tables.data ?? []).map((t) => <a key={t} className="btn sm" href={`/api/export/${t}.csv`}>{TABLE_LABEL[t] ?? t} (CSV)</a>)}
          </div>
        </Card>
      )}
    </div>
  );
}

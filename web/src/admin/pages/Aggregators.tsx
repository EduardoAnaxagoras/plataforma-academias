import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { money, n, pct, relative, parseMoney, firstName } from '../../lib/format';
import { Badge, Button, Card, ErrorBox, LoadingRows, Segmented, Stat, useToast, errMsg } from '../../ui';
import { useSession } from '../session';

const LABEL: Record<string, string> = { wellhub: 'Wellhub', totalpass: 'TotalPass' };

export default function Aggregators() {
  const s = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const [days, setDays] = useState<'30' | '60'>('30');
  const q = useQuery({ queryKey: ['aggregators', s.unitId, days], queryFn: () => api.get('/api/aggregators/summary', { unitId: s.unitId, days }) });
  const health = useQuery({ queryKey: ['health'], queryFn: () => api.get('/api/health'), staleTime: Infinity });
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: any }) => api.patch(`/api/aggregators/accounts/${id}`, body),
    onSuccess: () => { toast('Configuração salva', 'ok'); qc.invalidateQueries({ queryKey: ['aggregators'] }); },
    onError: (e) => toast(errMsg(e), 'bad'),
  });
  const simulate = useMutation({
    mutationFn: (b: any) => api.post('/api/dev/aggregator-checkin', b),
    onSuccess: (r: any) => {
      const msg: Record<string, string> = { validated: 'validada automaticamente', pending: 'na fila da recepção', rejected: 'recusada (já veio hoje)', duplicate: 'duplicada, ignorada' };
      toast(`${r.user}: visita ${msg[r.status] ?? r.status}`, r.status === 'validated' ? 'ok' : undefined);
      qc.invalidateQueries({ queryKey: ['aggregators'] });
      qc.invalidateQueries({ queryKey: ['aggregator-queue'] });
      qc.invalidateQueries({ queryKey: ['checkins-today'] });
    },
    onError: (e) => toast(errMsg(e), 'bad'),
  });

  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  const tot = d ? d.byProvider.reduce((a: any, p: any) => ({
    validated: a.validated + p.validated, revenue: a.revenue + p.revenue_cents, lost: a.lost + p.lost_cents, expired: a.expired + p.expired, users: a.users + p.users, automatic: a.automatic + p.automatic,
  }), { validated: 0, revenue: 0, lost: 0, expired: 0, users: 0, automatic: 0 }) : null;
  const unitName = s.unitId ? s.units.find((u) => u.id === s.unitId)?.name : 'todas as unidades';
  const simUnit = s.unitId ?? s.units[0]?.id;

  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Wellhub e TotalPass</h1><p>Visitas de agregadores em {unitName}: validação automática, receita estimada e quem dá para converter em aluno direto.</p></div>
        <Segmented value={days} onChange={setDays} items={[{ value: '30', label: '30 dias' }, { value: '60', label: '60 dias' }]} />
      </div>

      {health.data?.demo && (
        <div className="alert info">
          <div className="grow">Ambiente local: os agregadores são <b>simulados</b>. Gere uma visita como se o aluno tivesse feito check-in no app do agregador:</div>
          <div className="row wrap">
            <Button size="sm" loading={simulate.isPending} onClick={() => simulate.mutate({ unitId: simUnit, provider: 'wellhub' })}>Visita Wellhub</Button>
            <Button size="sm" onClick={() => simulate.mutate({ unitId: s.units.find((u) => u.name === 'Jordanésia')?.id ?? simUnit, provider: 'totalpass', newUser: true })}>TotalPass em Jordanésia (manual)</Button>
            <Button size="sm" onClick={() => simulate.mutate({ unitId: simUnit, provider: 'wellhub', newUser: true, failValidation: 1 })}>Wellhub fora do ar</Button>
          </div>
        </div>
      )}

      {!tot ? <div className="card"><LoadingRows rows={2} /></div> : (
        <div className="grid grid-4">
          <Stat label="Visitas validadas" value={n(tot.validated)} sub={`${pct(d.totalVisits ? tot.validated / d.totalVisits : 0)} de todas as entradas · ${n(tot.users)} pessoas`} />
          <Stat label="Repasse estimado" value={money(tot.revenue)} sub="valor por visita configurável abaixo" />
          <Stat label="Validadas sem a recepção" value={pct(tot.validated ? tot.automatic / tot.validated : 0)} sub="automático, sem abrir portal do agregador" tone="ok" />
          <Stat label="Perdidas (não validadas a tempo)" value={money(tot.lost)} tone={tot.expired ? 'bad' : 'ok'} sub={`${n(tot.expired)} visita(s) expiraram`} />
        </div>
      )}

      {d && (
        <div className="grid grid-2">
          {d.byProvider.map((p: any) => (
            <Card key={p.provider} title={LABEL[p.provider]}>
              <div className="row wrap" style={{ gap: 24 }}>
                <div className="stat"><div className="label">Validadas</div><div className="value">{n(p.validated)}</div></div>
                <div className="stat"><div className="label">Recusadas</div><div className="value">{n(p.rejected)}</div></div>
                <div className="stat"><div className="label">Expiradas</div><div className="value" style={{ color: p.expired ? 'var(--bad)' : undefined }}>{n(p.expired)}</div></div>
                <div className="stat"><div className="label">Repasse est.</div><div className="value" style={{ fontSize: 20 }}>{money(p.revenue_cents)}</div></div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Card title="Frequentadores fiéis via agregador" pad={false} actions={d?.cheapestPlanCents && <span className="faint" style={{ fontSize: 13 }}>plano mais barato: {money(d.cheapestPlanCents)}/mês</span>}>
        {!d ? <LoadingRows /> : d.candidates.length === 0 ? <div className="empty">Ninguém com 8+ visitas no mês ainda.</div> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Visitante</th><th>Via</th><th>Unidade</th><th className="right">Visitas (30d)</th><th className="right">Repasse est.</th><th>Leitura</th><th /></tr></thead>
            <tbody>{d.candidates.map((c: any) => {
              const better = d.cheapestPlanCents && d.cheapestPlanCents > c.payout_cents;
              const msg = `Olá, ${firstName(c.name ?? '')}! Vimos que você treina bastante aqui pela ${LABEL[c.provider]} (${c.visits} visitas no mês). Que tal conhecer nosso plano direto? Você ganha ficha de treino personalizada no app, acompanhamento do instrutor e acesso às 3 unidades. Posso te mandar os valores?`;
              return (
                <tr key={c.id}>
                  <td><div style={{ fontWeight: 600 }}>{c.name ?? 'Sem nome'}</div><div className="faint" style={{ fontSize: 12 }}>última visita {relative(c.last_visit)}</div></td>
                  <td><Badge tone={c.provider === 'wellhub' ? 'brand' : 'info'}>{LABEL[c.provider]}</Badge></td>
                  <td className="muted">{c.unit}</td>
                  <td className="right num">{c.visits}</td>
                  <td className="right num">{money(c.payout_cents)}</td>
                  <td style={{ fontSize: 13 }}>{better
                    ? <span style={{ color: 'var(--ok)' }}>Plano direto rende +{money(d.cheapestPlanCents - c.payout_cents)}/mês: convide</span>
                    : <span className="muted" title="Pelo valor de repasse configurado, este aluno rende mais pelo agregador do que no plano mais barato">Rende mais pelo agregador: foque em retenção</span>}</td>
                  <td className="right">{better && <Button size="sm" onClick={() => navigator.clipboard?.writeText(msg).then(() => toast('Mensagem copiada', 'ok'))}>Copiar convite</Button>}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </Card>

      <Card title="Contas por unidade" pad={false}>
        {!d ? <LoadingRows rows={3} /> : (
          <table className="table">
            <thead><tr><th>Unidade</th><th>Agregador</th><th>ID da unidade no agregador</th><th>Validação</th><th>Repasse por visita (estimado)</th><th>Ativa</th></tr></thead>
            <tbody>{d.accounts.map((a: any) => (
              <tr key={a.id}>
                <td style={{ fontWeight: 600 }}>{a.unit}</td>
                <td>{LABEL[a.provider]}</td>
                <td className="mono faint">{a.external_gym_id}</td>
                <td><select className="select" style={{ height: 32, width: 'auto' }} value={a.mode} onChange={(e) => update.mutate({ id: a.id, body: { mode: e.target.value } })}>
                  <option value="auto">Automática</option><option value="manual">Manual (recepção)</option>
                </select></td>
                <td><input className="input" style={{ height: 32, width: 110 }} defaultValue={(a.payout_cents / 100).toFixed(2).replace('.', ',')}
                  onBlur={(e) => { const c = parseMoney(e.target.value); if (c !== null && c !== a.payout_cents) update.mutate({ id: a.id, body: { payoutCents: c } }); }} /></td>
                <td><input type="checkbox" checked={a.enabled} onChange={(e) => update.mutate({ id: a.id, body: { enabled: e.target.checked } })} aria-label="Ativa" /></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Card>
      <p className="faint" style={{ fontSize: 13 }}>
        Como funciona: o aluno faz check-in no app do agregador, o agregador avisa este sistema e a visita é validada na hora (o Wellhub exige validação em até 20 minutos; sem ela, a academia não recebe).
        Se o agregador estiver fora do ar, o sistema tenta de novo sozinho. Os valores de repasse aqui são estimativas para o painel: confira no contrato de cada agregador.
      </p>
    </div>
  );
}

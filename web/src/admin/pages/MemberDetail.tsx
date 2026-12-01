import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { api } from '../../lib/api';
import { cpfMask, date, dateTime, money, relative, todayISO, addDaysISO, phoneMask, whatsappLink, firstName } from '../../lib/format';
import { Badge, Button, Card, ErrorBox, Field, Modal, Tabs, Empty, LoadingRows, useToast, errMsg, } from '../../ui';
import { useSession } from '../session';
import { WorkoutEditor } from '../WorkoutEditor';
import { ReceiveModal, whatsappReminder, EnrollFields, emptyEnroll, enrollPayload, BackLink } from '../components';

const SOURCE_LABEL: Record<string, string> = { qr: 'QR code', code: 'Código', manual: 'Recepção', wellhub: 'Wellhub', totalpass: 'TotalPass' };

export default function MemberDetail({ id }: { id: string }) {
  const s = useSession();
  const q = useQuery({ queryKey: ['member', id], queryFn: () => api.get(`/api/members/${id}`) });
  const [tab, setTab] = useState<'cobrancas' | 'treinos' | 'acessos'>(s.staff.role === 'instructor' ? 'treinos' : 'cobrancas');
  const [receive, setReceive] = useState<any>(null);
  const [modal, setModal] = useState<null | 'freeze' | 'cancel' | 'enroll' | 'edit'>(null);

  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <div className="card"><LoadingRows rows={8} /></div>;
  const { member: m, memberships, invoices, checkins, stats, debt } = q.data;
  const current = memberships.find((x: any) => x.status === 'active' || x.status === 'frozen');
  const desk = s.can('owner', 'manager', 'reception');
  const certExpired = m.medical_cert_until && m.medical_cert_until < todayISO();
  const wa = whatsappLink(m.phone, `Olá, ${firstName(m.name)}!`);

  return (
    <div className="stack">
      <div>
        <BackLink href="/alunos">Alunos</BackLink>
        <div className="page-head" style={{ marginBottom: 0 }}>
          <div>
            <div className="row wrap" style={{ gap: 10 }}>
              <h1>{m.name}</h1>
              {current?.status === 'active' && debt.overdue_count === 0 && <Badge tone="ok">Ativo</Badge>}
              {current?.status === 'frozen' && <Badge tone="info">Trancado até {date(current.frozen_until)}</Badge>}
              {debt.overdue_count > 0 && <Badge tone="bad">Em atraso</Badge>}
              {!current && <Badge>Sem matrícula</Badge>}
            </div>
            <p className="row wrap" style={{ gap: 14 }}>
              <span className="mono">{cpfMask(m.cpf)}</span>
              <span>{m.unit}</span>
              {m.phone && <span>{phoneMask(m.phone)}{wa && <> · <a href={wa} target="_blank" rel="noreferrer">WhatsApp</a></>}</span>}
              {m.email && <span>{m.email}</span>}
            </p>
          </div>
          {desk && (
            <div className="row wrap">
              <Button onClick={() => setModal('edit')}>Editar dados</Button>
              {!current && <Button variant="primary" onClick={() => setModal('enroll')}>Matricular</Button>}
            </div>
          )}
        </div>
      </div>

      {debt.overdue_count > 0 && (
        <div className="alert bad">
          <div className="grow"><b>{money(debt.overdue_cents)} em atraso</b> em {debt.overdue_count} cobrança(s), a mais antiga de {date(debt.oldest_due)}.</div>
          {desk && <Button size="sm" onClick={() => setTab('cobrancas')}>Ver cobranças</Button>}
        </div>
      )}
      {certExpired && <div className="alert warn">Atestado médico vencido em {date(m.medical_cert_until)}.</div>}
      {m.guardian_name && <div className="alert info"><div>Menor de idade · responsável: <b>{m.guardian_name}</b> ({cpfMask(m.guardian_cpf ?? '')})</div></div>}

      <div className="grid grid-2">
        <Card title="Matrícula" actions={desk && current && (
          <>
            {current.status === 'active' && <Button size="sm" onClick={() => setModal('freeze')}>Trancar</Button>}
            {current.status === 'frozen' && <UnfreezeButton id={current.id} memberId={id} />}
            <Button size="sm" variant="danger" onClick={() => setModal('cancel')}>Cancelar</Button>
          </>
        )}>
          {current ? (
            <div className="col" style={{ gap: 6 }}>
              <div style={{ fontSize: 18, fontWeight: 650 }}>{current.plan}</div>
              <div className="muted">{current.plan_scope}</div>
              <div style={{ marginTop: 6 }}>
                <b>{money(current.price_cents - current.discount_cents)}</b>{current.interval_months > 1 ? ` a cada ${current.interval_months} meses` : '/mês'}
                {current.discount_cents > 0 && <span className="faint"> (desconto de {money(current.discount_cents)})</span>}
              </div>
              <div className="faint" style={{ fontSize: 13 }}>Desde {date(current.start_date)} · vence todo dia {current.billing_day} · contrato {current.terms_version} aceito em {dateTime(current.terms_accepted_at)}</div>
            </div>
          ) : (
            <Empty icon="—" title="Sem matrícula vigente">{memberships[0]?.cancelled_at && <>Cancelada em {dateTime(memberships[0].cancelled_at)}: {memberships[0].cancel_reason}</>}</Empty>
          )}
        </Card>
        <Card title="Frequência">
          <div className="row" style={{ gap: 28 }}>
            <div className="stat"><div className="label">Últimos 30 dias</div><div className="value">{stats.last30}</div></div>
            <div className="stat"><div className="label">Total</div><div className="value">{stats.total}</div></div>
            <div className="stat"><div className="label">Última visita</div><div className="value" style={{ fontSize: 18 }}>{relative(checkins[0]?.checked_in_at)}</div></div>
          </div>
          {stats.last30 === 0 && current?.status === 'active' && <div className="alert warn" style={{ marginTop: 12 }}>Sem treinar há 30 dias: risco de cancelamento. Vale um contato.</div>}
        </Card>
      </div>

      <div className="card">
        <div style={{ padding: '0 8px' }}>
          <Tabs value={tab} onChange={setTab} items={[
            ...(desk ? [{ value: 'cobrancas' as const, label: `Cobranças` }] : []),
            { value: 'treinos', label: 'Treinos' },
            { value: 'acessos', label: 'Acessos' },
          ]} />
        </div>
        {tab === 'cobrancas' && desk && (
          invoices.length === 0 ? <Empty title="Nenhuma cobrança" /> : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Vencimento</th><th>Referência</th><th className="right">Valor</th><th>Situação</th><th /></tr></thead>
                <tbody>
                  {invoices.map((i: any) => (
                    <tr key={i.id}>
                      <td className="num">{date(i.due_date)}</td>
                      <td className="muted">{i.kind === 'enrollment' ? 'Taxa de matrícula' : `${date(i.period_start)} a ${date(i.period_end)}`}</td>
                      <td className="right num">{money(i.amount_cents)}{i.paid_cents > 0 && i.paid_cents < i.amount_cents && <div className="faint" style={{ fontSize: 12 }}>pago {money(i.paid_cents)}</div>}</td>
                      <td>{i.status === 'paid' ? <Badge tone="ok">Pago {i.paid_at ? new Date(i.paid_at).toLocaleDateString('pt-BR') : ''}</Badge>
                        : i.status === 'cancelled' ? <Badge>Cancelada</Badge>
                        : i.overdue ? <Badge tone="bad">Atrasada</Badge> : <Badge tone="warn">Em aberto</Badge>}</td>
                      <td className="right">
                        <div className="row end">
                          {i.status === 'open' && (() => { const l = whatsappReminder(m, i, s.tenant.name); return l && <a className="btn sm ghost" href={l} target="_blank" rel="noreferrer">Lembrar</a>; })()}
                          {i.status === 'open' && <Button size="sm" onClick={() => setReceive({ ...i, member: m.name })}>Receber</Button>}
                          {i.status === 'paid' && <Link className="btn sm ghost" href={`/recibo/${i.id}`}>Recibo</Link>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}
        {tab === 'treinos' && <div className="card-body"><WorkoutEditor memberId={id} homeUnitId={m.home_unit_id} memberNotes={m.notes} /></div>}
        {tab === 'acessos' && (
          checkins.length === 0 ? <Empty title="Nenhum acesso registrado" /> : (
            <table className="table">
              <thead><tr><th>Quando</th><th>Unidade</th><th>Como</th><th>Observação</th></tr></thead>
              <tbody>{checkins.map((c: any) => (
                <tr key={c.id}><td className="num">{dateTime(c.checked_in_at)}</td><td>{c.unit}</td><td>{SOURCE_LABEL[c.source] ?? c.source}</td>
                  <td>{c.override_reason && <Badge tone="warn">Liberado: {c.override_reason}</Badge>}</td></tr>
              ))}</tbody>
            </table>
          )
        )}
      </div>

      <ReceiveModal invoice={receive} onClose={() => setReceive(null)} />
      {current && <FreezeModal open={modal === 'freeze'} onClose={() => setModal(null)} membershipId={current.id} memberId={id} />}
      {current && <CancelModal open={modal === 'cancel'} onClose={() => setModal(null)} membershipId={current.id} memberId={id} name={m.name} />}
      <EnrollModal open={modal === 'enroll'} onClose={() => setModal(null)} memberId={id} unitId={m.home_unit_id} />
      <EditModal open={modal === 'edit'} onClose={() => setModal(null)} member={m} />
    </div>
  );
}

function useMemberMutation(memberId: string, fn: (body: any) => Promise<any>, success: string, after?: () => void) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      toast(success, 'ok');
      qc.invalidateQueries({ queryKey: ['member', memberId] });
      qc.invalidateQueries({ queryKey: ['members'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      after?.();
    },
    onError: (e) => toast(errMsg(e), 'bad'),
  });
}

function UnfreezeButton({ id, memberId }: { id: string; memberId: string }) {
  const m = useMemberMutation(memberId, () => api.post(`/api/memberships/${id}/unfreeze`), 'Matrícula reativada');
  return <Button size="sm" loading={m.isPending} onClick={() => m.mutate({})}>Destrancar</Button>;
}

function FreezeModal({ open, onClose, membershipId, memberId }: { open: boolean; onClose: () => void; membershipId: string; memberId: string }) {
  const [from, setFrom] = useState(todayISO());
  const [until, setUntil] = useState(addDaysISO(todayISO(), 30));
  const [reason, setReason] = useState('');
  const m = useMemberMutation(memberId, (b) => api.post(`/api/memberships/${membershipId}/freeze`, b), 'Matrícula trancada', onClose);
  const days = Math.round((Date.parse(until) - Date.parse(from)) / 86400000) + 1;
  return (
    <Modal open={open} onClose={onClose} title="Trancar matrícula" footer={<><Button onClick={onClose}>Voltar</Button><Button variant="primary" loading={m.isPending} disabled={reason.trim().length < 3 || days < 1} onClick={() => m.mutate({ from, until, reason })}>Trancar {days > 0 ? `${days} dias` : ''}</Button></>}>
      <div className="col" style={{ gap: 14 }}>
        <p className="muted">Durante o trancamento o aluno não entra e não recebe cobranças. Cobranças em aberto que caem no período são canceladas.</p>
        <div className="grid grid-2">
          <Field label="De"><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Até"><input className="input" type="date" value={until} min={from} onChange={(e) => setUntil(e.target.value)} /></Field>
        </div>
        <Field label="Motivo"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Viagem, cirurgia, lesão…" /></Field>
      </div>
    </Modal>
  );
}

function CancelModal({ open, onClose, membershipId, memberId, name }: { open: boolean; onClose: () => void; membershipId: string; memberId: string; name: string }) {
  const [reason, setReason] = useState('');
  const m = useMemberMutation(memberId, (b) => api.post(`/api/memberships/${membershipId}/cancel`, b), 'Matrícula cancelada', onClose);
  const reasons = ['Mudou de cidade', 'Questões financeiras', 'Migrou para Wellhub/TotalPass', 'Falta de tempo', 'Insatisfeito com o atendimento', 'Lesão ou saúde'];
  return (
    <Modal open={open} onClose={onClose} title={`Cancelar matrícula de ${firstName(name)}`} footer={<><Button onClick={onClose}>Voltar</Button><Button variant="danger" className="solid" loading={m.isPending} disabled={reason.trim().length < 3} onClick={() => m.mutate({ reason })}>Confirmar cancelamento</Button></>}>
      <div className="col" style={{ gap: 14 }}>
        <p className="muted">Cobranças futuras em aberto serão canceladas. Cobranças já vencidas continuam devidas.</p>
        <div className="row wrap" style={{ gap: 6 }}>{reasons.map((r) => <button key={r} type="button" className={`btn sm ${reason === r ? 'primary' : ''}`} onClick={() => setReason(r)}>{r}</button>)}</div>
        <Field label="Motivo" hint="O motivo alimenta o relatório de cancelamentos"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function EnrollModal({ open, onClose, memberId, unitId }: { open: boolean; onClose: () => void; memberId: string; unitId: string }) {
  const [v, setV] = useState(emptyEnroll());
  const m = useMemberMutation(memberId, (b) => api.post(`/api/members/${memberId}/memberships`, b), 'Matrícula criada', onClose);
  return (
    <Modal open={open} onClose={onClose} title="Nova matrícula" footer={<><Button onClick={onClose}>Voltar</Button><Button variant="primary" loading={m.isPending} disabled={!v.planId || !v.terms} onClick={() => m.mutate(enrollPayload(v))}>Matricular</Button></>}>
      <EnrollFields value={v} onChange={setV} unitId={unitId} />
    </Modal>
  );
}

function EditModal({ open, onClose, member }: { open: boolean; onClose: () => void; member: any }) {
  const [f, setF] = useState({ name: member.name, phone: member.phone ?? '', email: member.email ?? '', medicalCertUntil: member.medical_cert_until ?? '', notes: member.notes ?? '' });
  const m = useMemberMutation(member.id, (b) => api.patch(`/api/members/${member.id}`, b), 'Dados atualizados', onClose);
  return (
    <Modal open={open} onClose={onClose} title="Editar dados" footer={<><Button onClick={onClose}>Voltar</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate({ ...f, email: f.email || null, medicalCertUntil: f.medicalCertUntil || null })}>Salvar</Button></>}>
      <div className="col" style={{ gap: 14 }}>
        <Field label="Nome"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <div className="grid grid-2">
          <Field label="Celular"><input className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: phoneMask(e.target.value) })} /></Field>
          <Field label="E-mail"><input className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        </div>
        <Field label="Atestado válido até"><input className="input" type="date" value={f.medicalCertUntil} onChange={(e) => setF({ ...f, medicalCertUntil: e.target.value })} /></Field>
        <Field label="Observações"><textarea className="input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <p className="faint" style={{ fontSize: 12 }}>O CPF não pode ser alterado (identifica o aluno). Em caso de erro de digitação, fale com o suporte.</p>
      </div>
    </Modal>
  );
}

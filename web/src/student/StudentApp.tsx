import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Route, Switch, useLocation, Redirect } from 'wouter';
import QRCode from 'qrcode';
import { api, ApiError } from '../lib/api';
import { cpfMask, isValidCPF, onlyDigits, money, date, dateShort, dateTime, firstName, todayISO, addDaysISO } from '../lib/format';
import { totp, STEP } from '../lib/totp';
import { Button, Badge, ErrorBox, Skeleton, Modal, Sparkline, useToast, errMsg, useOnline } from '../ui';
import { ReceiptView } from '../admin/pages/Receipt';

const CACHE_KEY = 'aluno:me';

/** Dados do aluno ficam salvos no aparelho: o QR abre mesmo sem internet na porta da academia. */
function useMe() {
  const cached = useMemo(() => { try { return JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null'); } catch { return null; } }, []);
  const q = useQuery({
    queryKey: ['member-me'],
    queryFn: async () => {
      const r = await api.get('/api/member/me');
      localStorage.setItem(CACHE_KEY, JSON.stringify(r));
      return r;
    },
    initialData: cached ?? undefined,
    initialDataUpdatedAt: 0,
    refetchInterval: 60_000,
  });
  return q;
}

// ------------------------------------------------------------------ login sem senha
function Login({ onDone }: { onDone: () => void }) {
  const health = useQuery({ queryKey: ['health'], queryFn: () => api.get('/api/health'), staleTime: Infinity });
  const [step, setStep] = useState<'cpf' | 'code'>('cpf');
  const [cpf, setCpf] = useState('');
  const [code, setCode] = useState(['', '', '', '', '', '']);
  const [info, setInfo] = useState<{ message: string; devCode?: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const [choose, setChoose] = useState<{ memberId: string; tenant: string; current: boolean }[] | null>(null);
  const [lastCode, setLastCode] = useState('');
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  useEffect(() => { if (wait > 0) { const t = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(t); } }, [wait]);

  async function request(e?: React.FormEvent) {
    e?.preventDefault();
    if (!isValidCPF(cpf)) return setErr('CPF inválido. Confira os números.');
    setBusy(true); setErr(null);
    try {
      const r = await api.post('/api/member/auth/request', { cpf: onlyDigits(cpf) });
      if (!r.ok) { setErr(r.message); return; }
      setInfo(r); setStep('code'); setWait(30); setCode(['', '', '', '', '', '']);
      setTimeout(() => refs.current[0]?.focus(), 50);
    } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  }
  async function verify(digits: string, memberId?: string) {
    setBusy(true); setErr(null);
    try {
      const r = await api.post('/api/member/auth/verify', { cpf: onlyDigits(cpf), code: digits, memberId });
      if (r.choose) { setChoose(r.choose); setLastCode(digits); return; }
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError && e.status === 429 ? 'Muitas tentativas. Aguarde um minuto.' : errMsg(e));
      setCode(['', '', '', '', '', '']);
      refs.current[0]?.focus();
    } finally { setBusy(false); }
  }
  function setDigit(i: number, v: string) {
    const d = onlyDigits(v);
    if (d.length > 1) { // colou o código inteiro (ou preenchimento automático do SMS)
      const arr = d.slice(0, 6).split('');
      const next = [...arr, ...Array(6 - arr.length).fill('')];
      setCode(next);
      if (arr.length === 6) verify(arr.join(''));
      else refs.current[arr.length]?.focus();
      return;
    }
    const next = [...code]; next[i] = d; setCode(next);
    if (d && i < 5) refs.current[i + 1]?.focus();
    if (next.every(Boolean)) verify(next.join(''));
  }

  return (
    <div className="app" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: 24, paddingBottom: 24 }}>
      <div style={{ textAlign: 'center', marginBottom: 28 }}>
        <div className="logo" style={{ width: 56, height: 56, borderRadius: 16, background: 'var(--brand)', color: '#fff', display: 'grid', placeItems: 'center', margin: '0 auto 14px', fontSize: 22 }}>▮▮</div>
        <h1>Sua academia no bolso</h1>
        <p className="muted" style={{ marginTop: 6 }}>Treino, check-in e pagamentos.</p>
      </div>
      {step === 'cpf' ? (
        <form onSubmit={request} className="col" style={{ gap: 14 }}>
          <label className="field"><span>CPF</span>
            <input className="input lg mono" inputMode="numeric" autoComplete="off" placeholder="000.000.000-00" value={cpf} onChange={(e) => setCpf(cpfMask(e.target.value))} autoFocus />
          </label>
          {err && <div className="alert bad">{err}</div>}
          <Button variant="primary" size="lg" className="block" loading={busy}>Receber código</Button>
          <p className="faint" style={{ fontSize: 12.5, textAlign: 'center' }}>Sem senha para lembrar: enviamos um código para o seu celular cadastrado.</p>
          {health.data?.demo && <div className="card card-pad" style={{ fontSize: 13 }}>
            <div className="faint" style={{ marginBottom: 6 }}>Demonstração (dados fictícios):</div>
            <div className="row wrap" style={{ gap: 6 }}>
              <button type="button" className="btn sm" onClick={() => setCpf('529.982.247-25')}>Aluna em dia</button>
              <button type="button" className="btn sm" onClick={() => setCpf('111.444.777-35')}>Aluno inadimplente</button>
            </div>
          </div>}
        </form>
      ) : (
        <div className="col" style={{ gap: 16, textAlign: 'center' }}>
          <p className="muted">{info?.message}</p>
          {info?.devCode && <div className="alert info" style={{ justifyContent: 'center' }}><div>Ambiente local: o código é <b className="mono">{info.devCode}</b></div></div>}
          <div className="otp" role="group" aria-label="Código de 6 dígitos">
            {code.map((c, i) => (
              <input key={i} ref={(el) => { refs.current[i] = el; }} value={c} inputMode="numeric" autoComplete={i === 0 ? 'one-time-code' : 'off'} maxLength={i === 0 ? 6 : 1}
                aria-label={`Dígito ${i + 1}`} disabled={busy}
                onChange={(e) => setDigit(i, e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Backspace' && !c && i > 0) refs.current[i - 1]?.focus(); }} />
            ))}
          </div>
          {choose && (
            <div className="col" style={{ gap: 8 }}>
              <b>Seu CPF está em mais de uma academia. Qual você quer abrir?</b>
              {choose.map((c) => (
                <Button key={c.memberId} size="lg" className="block" onClick={() => verify(lastCode, c.memberId)}>
                  {c.tenant}{!c.current && <span className="faint" style={{ fontWeight: 400, fontSize: 13 }}> · sem plano ativo</span>}
                </Button>
              ))}
            </div>
          )}
          {busy && <div><span className="spinner" /></div>}
          {err && <div className="alert bad">{err}</div>}
          <div className="row" style={{ justifyContent: 'center' }}>
            <Button variant="ghost" onClick={() => { setStep('cpf'); setErr(null); }}>Trocar CPF</Button>
            <Button variant="ghost" disabled={wait > 0 || busy} onClick={() => request()}>{wait > 0 ? `Reenviar em ${wait}s` : 'Reenviar código'}</Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ início + QR
function QrCard({ memberId, secret, serverOffset }: { memberId: string; secret: string; serverOffset: number }) {
  const [code, setCode] = useState('');
  const [svg, setSvg] = useState('');
  const [left, setLeft] = useState(STEP);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      const now = Date.now() + serverOffset; // corrige relógio errado do celular
      const c = await totp(secret, now);
      if (!alive) return;
      setLeft(STEP - (Math.floor(now / 1000) % STEP));
      if (c !== code) {
        setCode(c);
        setSvg(await QRCode.toString(`AC1.${memberId}.${c}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#111111', light: '#ffffff' } }));
      }
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => { alive = false; clearInterval(t); };
  }, [secret, memberId, code, serverOffset]);
  return (
    <div className="qr-card">
      <div style={{ fontWeight: 650, marginBottom: 12 }}>Mostre na recepção</div>
      {svg ? <div dangerouslySetInnerHTML={{ __html: svg }} aria-label="QR code de acesso" role="img" /> : <Skeleton h={240} w={240} style={{ margin: '0 auto' }} />}
      <div className="qr-code" aria-label={`Código ${code.split('').join(' ')}`}>{code.slice(0, 3)} {code.slice(3)}</div>
      <div className="countdown" aria-hidden><div style={{ width: `${(left / STEP) * 100}%` }} /></div>
      <div className="faint" style={{ fontSize: 12, marginTop: 8 }}>Muda a cada {STEP} segundos · funciona sem internet</div>
    </div>
  );
}

function Home({ me }: { me: any }) {
  const checkins = useQuery({ queryKey: ['member-checkins'], queryFn: () => api.get<any[]>('/api/member/checkins') });
  const { member, membership, debt, access, stats } = me;
  const offset = useMemo(() => (me.serverTime ? me.serverTime - Date.now() : 0), [me.serverTime]);
  // semana atual (seg a dom) com os dias treinados
  const today = todayISO();
  const wd = (new Date(today + 'T12:00:00Z').getUTCDay() + 6) % 7;
  const monday = addDaysISO(today, -wd);
  const days = Array.from({ length: 7 }, (_, i) => addDaysISO(monday, i));
  const trained = new Set((checkins.data ?? []).map((c) => new Date(c.checked_in_at).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })));

  return (
    <div className="col" style={{ gap: 16 }}>
      <div>
        <div className="faint" style={{ fontSize: 13 }}>{member.tenant} · {member.unit}</div>
        <h1 style={{ marginTop: 2 }}>Olá, {firstName(member.name)}</h1>
      </div>
      {access.allowed
        ? <div className="status-pill" style={{ background: 'var(--ok-soft)', color: 'var(--ok)', alignSelf: 'flex-start' }}>● Acesso liberado</div>
        : <div className="alert bad"><div><b>{access.message}.</b>{debt.overdue_count > 0 ? <> Regularize em <Link href="/pagamentos">Pagamentos</Link> para liberar a entrada.</> : ' Fale com a recepção.'}</div></div>}
      {access.allowed && access.warnings?.length > 0 && <div className="alert warn">{access.warnings.join(' · ')}</div>}

      <QrCard memberId={member.id} secret={member.totp_secret} serverOffset={offset} />

      <div className="card card-pad">
        <div className="row between"><h3>Esta semana</h3><span className="faint" style={{ fontSize: 13 }}>{stats.last30} treinos em 30 dias</span></div>
        <div className="week" style={{ marginTop: 10 }}>
          {days.map((d, i) => (
            <div key={d}>{['S', 'T', 'Q', 'Q', 'S', 'S', 'D'][i]}<div className={`dot ${trained.has(d) ? 'on' : ''} ${d === today ? 'today' : ''}`}>{Number(d.slice(8))}</div></div>
          ))}
        </div>
      </div>

      {membership && (
        <Link href="/pagamentos" className="card card-pad" style={{ color: 'inherit', textDecoration: 'none' }}>
          <div className="row between">
            <div><div className="faint" style={{ fontSize: 13 }}>Plano</div><div style={{ fontWeight: 650 }}>{membership.plan}</div><div className="faint" style={{ fontSize: 12.5 }}>{membership.scope}</div></div>
            <div style={{ textAlign: 'right' }}>
              {debt.overdue_count > 0 ? <Badge tone="bad">{money(debt.overdue_cents)} em atraso</Badge>
                : membership.status === 'frozen' ? <Badge tone="info">Trancado até {date(membership.frozen_until)}</Badge>
                : membership.next_due ? <><div className="faint" style={{ fontSize: 13 }}>Próximo vencimento</div><div style={{ fontWeight: 650 }}>{date(membership.next_due)}</div></> : <Badge tone="ok">Em dia</Badge>}
            </div>
          </div>
        </Link>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ treino
function Workouts() {
  const qc = useQueryClient();
  const toast = useToast();
  const [unitId, setUnitId] = useState<string | undefined>(() => sessionStorage.getItem('aluno:unidade') ?? undefined);
  const q = useQuery({
    queryKey: ['member-workouts', unitId],
    queryFn: () => api.get<{ unitId: string; homeUnitId: string; units: { id: string; name: string }[]; workouts: any[] }>('/api/member/workouts', { unitId }),
    placeholderData: (p) => p,
  });
  const [sel, setSel] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [loads, setLoads] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const log = useMutation({
    mutationFn: (v: { itemId: string; loadKg: number }) => api.post('/api/member/workout-logs', v),
    onSuccess: (_r, v) => { setSaved((s) => ({ ...s, [v.itemId]: true })); qc.invalidateQueries({ queryKey: ['member-workouts'] }); if (navigator.vibrate) navigator.vibrate(30); },
    onError: (e) => toast(errMsg(e), 'bad'),
  });
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton h={300} />;
  const { workouts, units } = q.data;
  if (workouts.length === 0) return <div className="empty"><div className="icon">☰</div><b>Nenhuma ficha ainda</b><p>Peça ao seu instrutor para montar o seu treino.</p></div>;
  const w = workouts[Math.min(sel, workouts.length - 1)];
  const here = units.find((u) => u.id === q.data!.unitId);
  const missingHere = w.items.filter((i: any) => i.availability === 'ausente' || i.availability === 'manutencao').length;
  const overdue = w.review_due && w.review_due < todayISO();
  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="row between">
        <h1>Treino</h1>
        {units.length > 1 && (
          <label className="row" style={{ gap: 6, fontSize: 13 }}>
            <span className="faint">Hoje em</span>
            <select className="select" style={{ height: 34, width: 'auto' }} value={q.data.unitId}
              onChange={(e) => { setUnitId(e.target.value); sessionStorage.setItem('aluno:unidade', e.target.value); }}>
              {units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </label>
        )}
      </div>
      <div className="segmented" style={{ alignSelf: 'stretch', display: 'grid', gridTemplateColumns: `repeat(${workouts.length}, 1fr)` }}>
        {workouts.map((x, i) => <button key={x.id} aria-pressed={i === sel} onClick={() => setSel(i)}>{x.name.split('·')[0].trim()}</button>)}
      </div>
      {q.data.unitId !== q.data.homeUnitId && (
        <div className={`alert ${missingHere ? 'warn' : 'ok'}`}><div>
          Treinando em <b>{here?.name}</b>. {missingHere ? `${missingHere} exercício(s) desta ficha não têm o equipamento aqui: mostramos a troca indicada.` : 'Todos os exercícios desta ficha funcionam aqui.'}
        </div></div>
      )}
      {overdue && <div className="alert warn"><div>Sua ficha passou da data de revisão ({date(w.review_due)}). Peça ao instrutor para reavaliar.</div></div>}
      <div className="card card-pad">
        <h2>{w.name}</h2>
        <div className="faint" style={{ fontSize: 12.5 }}>
          {w.approved_by_name ? `Prescrita por ${w.approved_by_name} · CREF ${w.approved_by_cref}` : w.instructor ? `por ${w.instructor}` : ''}
          {w.goal ? ` · ${w.goal}` : ''}
        </div>
        {w.notes && <div className="alert info" style={{ marginTop: 10 }}>{w.notes}</div>}
        <div style={{ marginTop: 6 }}>
          {w.items.map((it: any, idx: number) => {
            const last = it.last_log ? Number(it.last_log.load_kg) : it.load_kg !== null ? Number(it.load_kg) : null;
            const val = loads[it.id] ?? (last !== null ? String(last) : '');
            return (
              <div key={it.id} className="exercise">
                <div className="idx">{idx + 1}</div>
                <div className="grow">
                  <button type="button" onClick={() => setOpen(open === it.id ? null : it.id)} style={{ all: 'unset', cursor: 'pointer', fontWeight: 600, textDecoration: it.substitute ? 'line-through' : undefined, opacity: it.substitute ? 0.6 : 1 }}>{it.exercise}</button>
                  {it.substitute && <div style={{ fontWeight: 600, color: 'var(--warn)', fontSize: 14 }}>↳ {it.substitute.name} <span className="faint" style={{ fontWeight: 400, fontSize: 12 }}>({it.availability === 'manutencao' ? 'equipamento em manutenção' : 'sem equipamento aqui'})</span></div>}
                  {open === it.id && it.cues && <div className="faint" style={{ fontSize: 12.5, margin: '4px 0' }}>{it.cues}</div>}
                  <div className="faint" style={{ fontSize: 13 }}>{it.sets} × {it.reps}{it.rest_seconds ? ` · ${it.rest_seconds}s` : ''}</div>
                  {it.history?.length > 1 && <div className="row" style={{ gap: 6, marginTop: 4 }}><Sparkline values={it.history.map(Number)} w={64} h={18} /><span className="faint" style={{ fontSize: 11 }}>{Number(it.history[0])}→{Number(it.history[it.history.length - 1])} kg</span></div>}
                </div>
                {it.load_kg !== null || it.last_log ? (
                  <div className="col" style={{ gap: 4, alignItems: 'center' }}>
                    <div className="row" style={{ gap: 4 }}>
                      <input className="input load-input" inputMode="decimal" aria-label={`Carga de ${it.exercise} em kg`} value={val}
                        onChange={(e) => { setLoads({ ...loads, [it.id]: e.target.value.replace(',', '.') }); setSaved({ ...saved, [it.id]: false }); }} />
                      <Button size="sm" variant={saved[it.id] ? undefined : 'primary'} aria-label="Registrar carga" disabled={!val || isNaN(Number(val))}
                        loading={log.isPending && log.variables?.itemId === it.id}
                        onClick={() => log.mutate({ itemId: it.id, loadKg: Number(val) })}>{saved[it.id] ? '✓' : 'ok'}</Button>
                    </div>
                    <span className="faint" style={{ fontSize: 11 }}>kg</span>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
      <p className="faint" style={{ fontSize: 12, textAlign: 'center' }}>Registre a carga que usou hoje. Seu instrutor acompanha a evolução.</p>
    </div>
  );
}

// ------------------------------------------------------------------ pagamentos
function Payments() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['member-invoices'], queryFn: () => api.get<any[]>('/api/member/invoices') });
  const [paying, setPaying] = useState<any>(null);
  const [charge, setCharge] = useState<any>(null);
  const [receipt, setReceipt] = useState<any>(null);
  const health = useQuery({ queryKey: ['health'], queryFn: () => api.get('/api/health'), staleTime: Infinity });
  const gen = useMutation({
    mutationFn: (inv: any) => api.post(`/api/member/invoices/${inv.id}/pay`, { method: 'pix' }),
    onSuccess: setCharge,
    onError: (e) => { toast(errMsg(e), 'bad'); setPaying(null); },
  });
  const simulate = useMutation({
    mutationFn: (lose: boolean) => api.post('/api/dev/simulate-payment', { chargeId: charge.chargeId, loseWebhook: lose }),
    onSuccess: (r: any) => {
      toast(r.delivered ? 'Pagamento confirmado!' : 'Pago no provedor, mas o aviso (webhook) se perdeu. Veja a Conciliação no painel.', r.delivered ? 'ok' : undefined);
      setPaying(null); setCharge(null);
      qc.invalidateQueries({ queryKey: ['member-invoices'] });
      qc.invalidateQueries({ queryKey: ['member-me'] });
    },
    onError: (e) => toast(errMsg(e), 'bad'),
  });
  async function openReceipt(inv: any) {
    try { setReceipt(await api.get(`/api/member/invoices/${inv.id}/receipt`)); } catch (e) { toast(errMsg(e), 'bad'); }
  }
  function copy() {
    navigator.clipboard?.writeText(charge.pixCode).then(() => toast('Código Pix copiado', 'ok'), () => toast('Não foi possível copiar. Selecione o código e copie.'));
  }
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Skeleton h={300} />;
  const open = q.data.filter((i) => i.status === 'open');
  const paid = q.data.filter((i) => i.status === 'paid');
  return (
    <div className="col" style={{ gap: 14 }}>
      <h1>Pagamentos</h1>
      {open.length === 0 && <div className="alert ok">Tudo em dia. Obrigado!</div>}
      {open.map((i) => (
        <div key={i.id} className="card card-pad">
          <div className="row between">
            <div>
              <div style={{ fontWeight: 650, fontSize: 18 }}>{money(i.amount_cents - i.paid_cents)}</div>
              <div className="faint" style={{ fontSize: 13 }}>{i.kind === 'enrollment' ? 'Taxa de matrícula' : `Mensalidade ${dateShort(i.period_start)} a ${dateShort(i.period_end)}`}</div>
              <div style={{ marginTop: 4 }}>{i.overdue ? <Badge tone="bad">Venceu em {date(i.due_date)}</Badge> : <Badge tone="warn">Vence em {date(i.due_date)}</Badge>}</div>
            </div>
            <Button variant="primary" onClick={() => { setPaying(i); setCharge(null); gen.mutate(i); }}>Pagar com Pix</Button>
          </div>
        </div>
      ))}
      {paid.length > 0 && (
        <div className="card">
          <div className="card-head"><h3>Pagas</h3></div>
          {paid.map((i) => (
            <button key={i.id} className="row between" style={{ width: '100%', padding: '12px 18px', borderBottom: '1px solid var(--border)', background: 'none', border: 0, borderTop: 0, font: 'inherit', color: 'inherit', cursor: 'pointer', textAlign: 'left' }} onClick={() => openReceipt(i)}>
              <div><div>{i.kind === 'enrollment' ? 'Taxa de matrícula' : `Mensalidade ${dateShort(i.period_start)}`}</div><div className="faint" style={{ fontSize: 12.5 }}>pago em {new Date(i.paid_at).toLocaleDateString('pt-BR')}</div></div>
              <div className="row"><span className="num">{money(i.amount_cents)}</span><span className="faint">›</span></div>
            </button>
          ))}
        </div>
      )}

      <Modal open={!!paying} onClose={() => { setPaying(null); setCharge(null); }} title="Pagar com Pix">
        {!charge ? <div style={{ textAlign: 'center', padding: 20 }}><span className="spinner" /></div> : (
          <div className="col" style={{ gap: 14 }}>
            <div style={{ textAlign: 'center' }}><div className="faint">Valor</div><div style={{ fontSize: 28, fontWeight: 750 }}>{money(charge.amountCents)}</div></div>
            <div className="field"><span>Pix copia e cola</span><textarea className="input mono" readOnly value={charge.pixCode} style={{ fontSize: 11, minHeight: 80 }} onFocus={(e) => e.target.select()} /></div>
            <Button variant="primary" size="lg" className="block" onClick={copy}>Copiar código Pix</Button>
            <p className="faint" style={{ fontSize: 12.5, textAlign: 'center' }}>Abra o app do seu banco, escolha Pix copia e cola e cole o código. A confirmação chega aqui em segundos.</p>
            {health.data?.demo && (
              <div className="card card-pad" style={{ background: 'var(--surface-2)' }}>
                <div className="faint" style={{ fontSize: 12, marginBottom: 8 }}>Ambiente local: o Pix é simulado.</div>
                <div className="col" style={{ gap: 6 }}>
                  <Button size="sm" loading={simulate.isPending && simulate.variables === false} onClick={() => simulate.mutate(false)}>Simular pagamento</Button>
                  <Button size="sm" variant="ghost" loading={simulate.isPending && simulate.variables === true} onClick={() => simulate.mutate(true)}>Simular pagamento com webhook perdido</Button>
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>
      <Modal open={!!receipt} onClose={() => setReceipt(null)} title="Recibo">{receipt && <ReceiptView r={receipt} />}</Modal>
    </div>
  );
}

// ------------------------------------------------------------------ perfil
function Profile({ me, onLogout }: { me: any; onLogout: () => void }) {
  const q = useQuery({ queryKey: ['member-checkins'], queryFn: () => api.get<any[]>('/api/member/checkins') });
  return (
    <div className="col" style={{ gap: 14 }}>
      <h1>Perfil</h1>
      <div className="card card-pad">
        <div style={{ fontWeight: 650, fontSize: 17 }}>{me.member.name}</div>
        <div className="faint mono" style={{ fontSize: 13 }}>{cpfMask(me.member.cpf)}</div>
        <div className="faint" style={{ fontSize: 13, marginTop: 6 }}>{me.member.phone ?? 'sem celular'} · {me.member.email ?? 'sem e-mail'}</div>
        {me.member.medical_cert_until && <div className="faint" style={{ fontSize: 13 }}>Atestado válido até {date(me.member.medical_cert_until)}</div>}
        <p className="faint" style={{ fontSize: 12, marginTop: 10 }}>Para corrigir seus dados, fale com a recepção.</p>
      </div>
      <div className="card">
        <div className="card-head"><h3>Histórico de treinos</h3><span className="faint" style={{ fontSize: 13 }}>{me.stats.total} no total</span></div>
        {(q.data ?? []).slice(0, 20).map((c) => (
          <div key={c.id} className="row between" style={{ padding: '10px 18px', borderBottom: '1px solid var(--border)', fontSize: 14 }}>
            <span>{dateTime(c.checked_in_at)}</span><span className="faint">{c.unit}</span>
          </div>
        ))}
        {q.data?.length === 0 && <div className="empty">Nenhum treino registrado ainda.</div>}
      </div>
      <Button className="block" onClick={onLogout}>Sair</Button>
    </div>
  );
}

// ------------------------------------------------------------------ casca
export default function StudentApp() {
  const qc = useQueryClient();
  const me = useMe();
  const online = useOnline();
  const [location] = useLocation();

  async function logout() {
    await api.post('/api/member/auth/logout').catch(() => {});
    localStorage.removeItem(CACHE_KEY);
    qc.removeQueries({ queryKey: ['member-me'] });
    window.location.href = '/app';
  }

  const unauth = me.error instanceof ApiError && me.error.status === 401;
  useEffect(() => { if (unauth) localStorage.removeItem(CACHE_KEY); }, [unauth]);
  if (unauth) return <Login onDone={() => me.refetch()} />;
  if (!me.data && me.isLoading) return <div className="app" style={{ display: 'grid', placeItems: 'center' }}><span className="spinner" /></div>;
  if (!me.data) return <div className="app app-content"><ErrorBox error={me.error} onRetry={() => me.refetch()} /></div>;

  const tabs = [
    { href: '/', label: 'Início', ico: '⌂' },
    { href: '/treino', label: 'Treino', ico: '☰' },
    { href: '/pagamentos', label: 'Pagamentos', ico: '$' },
    { href: '/perfil', label: 'Perfil', ico: '☺' },
  ];
  return (
    <div className="app">
      {!online && <div className="offline-bar">Sem internet · o QR continua funcionando</div>}
      <div className="app-content" style={{ paddingTop: 'calc(18px + env(safe-area-inset-top))' }}>
        <Switch>
          <Route path="/"><Home me={me.data} /></Route>
          <Route path="/treino"><Workouts /></Route>
          <Route path="/pagamentos"><Payments /></Route>
          <Route path="/perfil"><Profile me={me.data} onLogout={logout} /></Route>
          <Route><Redirect to="/" /></Route>
        </Switch>
      </div>
      <div className="tabbar">
        <nav>
          {tabs.map((t) => (
            <Link key={t.href} href={t.href} className={(t.href === '/' ? location === '/' : location.startsWith(t.href)) ? 'active' : ''}>
              <span className="ico" aria-hidden>{t.ico}</span>{t.label}
            </Link>
          ))}
        </nav>
      </div>
    </div>
  );
}

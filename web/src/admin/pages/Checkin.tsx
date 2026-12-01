import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { api, ApiError } from '../../lib/api';
import { money, time, date } from '../../lib/format';
import { Button, Badge, Card, useDebounced, errMsg } from '../../ui';
import { useSession, useRequiredUnit, UnitPicker } from '../session';

type Result =
  | { kind: 'idle' }
  | { kind: 'ok'; name: string; memberId: string; duplicate?: boolean; overridden?: boolean; warnings: string[] }
  | { kind: 'denied'; name: string; memberId: string; reason: string; message: string; overridable: boolean; debt?: any; source: string }
  | { kind: 'error'; message: string }
  | { kind: 'choose'; candidates: { id: string; name: string }[] };

const QUICK_REASONS = ['Vai pagar hoje', 'Pagou por Pix agora', 'Combinado com a gerência', 'Aula experimental'];

// bip curto de confirmação (recepção movimentada nem sempre olha a tela)
function beep(ok: boolean) {
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = ok ? 880 : 220;
    g.gain.value = 0.08;
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + (ok ? 0.12 : 0.35));
  } catch { /* sem áudio, sem problema */ }
}

export default function Checkin() {
  const s = useSession();
  const unitId = useRequiredUnit()!;
  const unit = s.units.find((u) => u.id === unitId);
  const qc = useQueryClient();
  const [input, setInput] = useState('');
  const [result, setResult] = useState<Result>({ kind: 'idle' });
  const [override, setOverride] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const today = useQuery({ queryKey: ['checkins-today', unitId], queryFn: () => api.get('/api/checkins/today', { unitId }), refetchInterval: 20_000 });
  const dq = useDebounced(input.trim(), 200);
  const isCode = /^\d{1,6}$/.test(dq);
  const isQr = dq.startsWith('AC1.');
  const search = useQuery({
    queryKey: ['checkin-search', unitId, dq],
    queryFn: () => api.get('/api/members', { q: dq, unitId: s.unitId ? unitId : undefined, limit: 6 }),
    enabled: dq.length >= 3 && !isCode && !isQr,
  });

  const checkin = useMutation({
    mutationFn: (body: any) => api.post('/api/checkins', { unitId, ...body }),
    onSuccess: (r: any, vars: any) => {
      const d = r.decision;
      if (r.ok) {
        setResult({ kind: 'ok', name: d.member.name, memberId: d.member.id, duplicate: r.duplicate, overridden: r.overridden, warnings: d.warnings });
        beep(true);
      } else {
        setResult({ kind: 'denied', name: d.member.name, memberId: d.member.id, reason: d.reason, message: d.message, overridable: d.overridable, debt: d.debt, source: vars.qr ? 'manual' : vars.source ?? 'manual' });
        beep(false);
      }
      setOverride('');
      setInput('');
      qc.invalidateQueries({ queryKey: ['checkins-today', unitId] });
      inputRef.current?.focus();
    },
    onError: (e) => { setResult({ kind: 'error', message: errMsg(e) }); beep(false); setInput(''); inputRef.current?.focus(); },
  });

  async function submitCode(code: string) {
    try {
      const r = await api.post('/api/checkins/code', { code });
      if (r.candidates.length === 0) { setResult({ kind: 'error', message: 'Código inválido ou expirado. Peça ao aluno para abrir o app de novo.' }); beep(false); }
      else if (r.candidates.length === 1) checkin.mutate({ memberId: r.candidates[0].id, source: 'code' });
      else setResult({ kind: 'choose', candidates: r.candidates });
    } catch (e) { setResult({ kind: 'error', message: errMsg(e) }); }
    setInput('');
  }

  // leitor de QR USB funciona como teclado: digita o conteúdo e aperta Enter
  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const v = input.trim();
    if (v.startsWith('AC1.')) checkin.mutate({ qr: v });
    else if (/^\d{6}$/.test(v)) submitCode(v);
    else if (search.data?.items?.length === 1) checkin.mutate({ memberId: search.data.items[0].id, source: 'manual' });
  }
  useEffect(() => { if (/^\d{6}$/.test(input.trim())) submitCode(input.trim()); }, [input]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Check-in · {unit?.name}</h1><p>Leia o QR do app, digite o código de 6 dígitos ou busque pelo nome.</p></div>
        <div className="row" style={{ gap: 20 }}>
          <UnitPicker />
          <div className="stat" style={{ textAlign: 'right' }}><div className="label">Entradas hoje</div><div className="value">{today.data?.stats.today ?? '—'}</div></div>
          <div className="stat" style={{ textAlign: 'right' }}><div className="label">No salão agora (est.)</div><div className="value">{today.data?.stats.present_estimate ?? '—'}</div></div>
        </div>
      </div>

      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <div className="col" style={{ gap: 16 }}>
          <form onSubmit={onSubmit} className="card card-pad">
            <label className="field">
              <span>Código, QR ou nome do aluno</span>
              <input ref={inputRef} className="input lg" autoFocus value={input} onChange={(e) => setInput(e.target.value)} placeholder="123456 ou Maria…" autoComplete="off" aria-describedby="checkin-hint" />
              <span id="checkin-hint" className="hint">O código de 6 dígitos confirma sozinho. Leitor de QR USB também funciona aqui.</span>
            </label>
            {search.data?.items?.length > 0 && !isCode && (
              <div className="col" style={{ gap: 4, marginTop: 10 }}>
                {search.data.items.map((m: any) => (
                  <button type="button" key={m.id} className="btn" style={{ justifyContent: 'space-between', height: 44 }} onClick={() => checkin.mutate({ memberId: m.id, source: 'manual' })}>
                    <span className="ellipsis">{m.name} <span className="faint mono" style={{ fontSize: 12, fontWeight: 400 }} title="Final do CPF (diferencia homônimos)">•{m.cpf.slice(-5, -2)}-{m.cpf.slice(-2)}</span></span>
                    <span className="row" style={{ gap: 6 }}>
                      {m.overdue_count > 0 && <Badge tone="bad">atraso</Badge>}
                      {m.status === 'frozen' && <Badge tone="info">trancado</Badge>}
                      {!m.status && <Badge>sem plano</Badge>}
                      <span className="faint" style={{ fontSize: 12 }}>{m.unit}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </form>
          <CameraScanner onScan={(qr) => checkin.mutate({ qr })} busy={checkin.isPending} />
        </div>

        <div className="col" style={{ gap: 16 }}>
          <div className={`checkin-result ${result.kind === 'ok' ? 'ok' : result.kind === 'denied' || result.kind === 'error' ? 'bad' : 'idle'}`} aria-live="assertive">
            {result.kind === 'idle' && <><div className="big" style={{ fontSize: 22 }}>Aguardando aluno</div><p style={{ marginTop: 6 }}>O resultado aparece aqui.</p></>}
            {checkin.isPending && <span className="spinner" />}
            {result.kind === 'ok' && !checkin.isPending && (
              <>
                <div style={{ fontSize: 44 }} aria-hidden>✓</div>
                <div className="big">{result.duplicate ? 'Já entrou' : result.overridden ? 'Liberado' : 'Liberado'}</div>
                <div style={{ fontSize: 20, fontWeight: 600, marginTop: 4 }}><Link href={`/alunos/${result.memberId}`} style={{ color: 'inherit' }}>{result.name}</Link></div>
                {result.duplicate && <p style={{ marginTop: 6 }}>Passagem repetida nos últimos 90 min: não contou de novo.</p>}
                {result.warnings.map((w) => <div key={w} className="badge warn" style={{ marginTop: 8 }}>{w}</div>)}
              </>
            )}
            {result.kind === 'denied' && !checkin.isPending && (
              <>
                <div style={{ fontSize: 44 }} aria-hidden>✕</div>
                <div className="big">Bloqueado</div>
                <div style={{ fontSize: 20, fontWeight: 600, marginTop: 4 }}><Link href={`/alunos/${result.memberId}`} style={{ color: 'inherit' }}>{result.name}</Link></div>
                <p style={{ marginTop: 6, fontWeight: 600 }}>{result.message}</p>
                {result.debt?.overdue_count > 0 && <p>{money(result.debt.overdue_cents)} em atraso desde {date(result.debt.oldest_due)}</p>}
                {result.overridable && (
                  <div style={{ marginTop: 16, textAlign: 'left', background: 'var(--surface)', color: 'var(--text)', borderRadius: 12, padding: 14 }}>
                    <div style={{ fontWeight: 600, marginBottom: 8 }}>Liberar mesmo assim?</div>
                    <div className="row wrap" style={{ gap: 6, marginBottom: 8 }}>
                      {QUICK_REASONS.map((r) => <button key={r} type="button" className={`btn sm ${override === r ? 'primary' : ''}`} onClick={() => setOverride(r)}>{r}</button>)}
                    </div>
                    <div className="row">
                      <input className="input" value={override} onChange={(e) => setOverride(e.target.value)} placeholder="Motivo (fica registrado)" />
                      <Button variant="primary" disabled={override.trim().length < 5} loading={checkin.isPending}
                        onClick={() => checkin.mutate({ memberId: result.memberId, source: result.source, overrideReason: override })}>Liberar</Button>
                    </div>
                  </div>
                )}
              </>
            )}
            {result.kind === 'error' && !checkin.isPending && <><div style={{ fontSize: 40 }} aria-hidden>!</div><div className="big" style={{ fontSize: 22 }}>{result.message}</div></>}
            {result.kind === 'choose' && (
              <>
                <div className="big" style={{ fontSize: 20 }}>Mais de um aluno com este código</div>
                <p>Confirme pelo nome:</p>
                <div className="col" style={{ marginTop: 10 }}>{result.candidates.map((c) => <Button key={c.id} onClick={() => checkin.mutate({ memberId: c.id, source: 'code' })}>{c.name}</Button>)}</div>
              </>
            )}
          </div>

          <AggregatorQueue unitId={unitId} />
          <Card title="Últimas entradas" pad={false}>
            {(today.data?.items ?? []).length === 0 ? <div className="empty">Nenhuma entrada hoje.</div> : (
              <table className="table">
                <tbody>
                  {today.data.items.slice(0, 12).map((c: any) => (
                    <tr key={c.id}>
                      <td className="num faint" style={{ width: 64 }}>{time(c.checked_in_at)}</td>
                      <td><Link href={`/alunos/${c.member_id}`} style={{ color: 'inherit' }}>{c.name}</Link></td>
                      <td className="right">{c.override_reason ? <Badge tone="warn">liberado</Badge> : c.source === 'wellhub' || c.source === 'totalpass' ? <Badge tone="info">{c.source}</Badge> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

/** Câmera com leitura nativa de QR (BarcodeDetector). Onde não existir, a recepção usa o código de 6 dígitos. */
function CameraScanner({ onScan, busy }: { onScan: (v: string) => void; busy: boolean }) {
  const [on, setOn] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const last = useRef<{ v: string; t: number }>({ v: '', t: 0 });
  const supported = typeof window !== 'undefined' && 'BarcodeDetector' in window;

  useEffect(() => {
    if (!on) return;
    let stream: MediaStream | null = null;
    let raf = 0;
    let stopped = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        const detector = new (window as any).BarcodeDetector({ formats: ['qr_code'] });
        const tick = async () => {
          if (stopped || !video.current) return;
          try {
            const codes = await detector.detect(video.current);
            const v = codes[0]?.rawValue;
            // ignora o mesmo QR lido de novo em menos de 4 s
            if (v && (v !== last.current.v || Date.now() - last.current.t > 4000)) {
              last.current = { v, t: Date.now() };
              onScan(v);
            }
          } catch { /* frame sem QR */ }
          raf = window.setTimeout(tick, 250) as unknown as number;
        };
        tick();
      } catch (e) {
        setErr(e instanceof ApiError ? e.message : 'Não foi possível abrir a câmera. Verifique a permissão do navegador.');
        setOn(false);
      }
    })();
    return () => { stopped = true; clearTimeout(raf); stream?.getTracks().forEach((t) => t.stop()); };
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!supported) return <div className="alert info">Este navegador não lê QR pela câmera. Use o código de 6 dígitos que aparece no app do aluno, ou um leitor USB.</div>;
  return (
    <div className="card card-pad">
      <div className="row between" style={{ marginBottom: on ? 12 : 0 }}>
        <div><h3>Câmera</h3><div className="faint" style={{ fontSize: 13 }}>Aponte para o QR no celular do aluno</div></div>
        <Button onClick={() => setOn(!on)} variant={on ? undefined : 'primary'}>{on ? 'Desligar' : 'Ligar câmera'}</Button>
      </div>
      {on && <div className="video-box"><video ref={video} muted playsInline /><div className="frame" />{busy && <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: '#fff' }}><span className="spinner" /></div>}</div>}
      {err && <div className="alert bad" style={{ marginTop: 10 }}>{err}</div>}
    </div>
  );
}

/** Fila de visitas Wellhub/TotalPass: o que não foi validado sozinho aparece aqui, com o prazo correndo. */
function AggregatorQueue({ unitId }: { unitId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['aggregator-queue', unitId], queryFn: () => api.get('/api/aggregators/queue', { unitId }), refetchInterval: 10_000 });
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t); }, []);
  const act = useMutation({
    mutationFn: ({ id, action, reason }: { id: string; action: 'validate' | 'reject'; reason?: string }) => api.post(`/api/aggregators/checkins/${id}/${action}`, reason ? { reason } : {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['aggregator-queue', unitId] }); qc.invalidateQueries({ queryKey: ['checkins-today', unitId] }); beep(true); },
    onError: () => { qc.invalidateQueries({ queryKey: ['aggregator-queue', unitId] }); beep(false); },
  });
  const d = q.data;
  if (!d || (d.accounts.length === 0)) return null;
  const offset = d.serverTime - Date.now();
  const label = (p: string) => (p === 'wellhub' ? 'Wellhub' : 'TotalPass');
  const manual = d.accounts.filter((a: any) => a.mode === 'manual').map((a: any) => label(a.provider));
  return (
    <Card title={<>Wellhub / TotalPass {d.pending.length > 0 && <Badge tone="warn">{d.pending.length} aguardando</Badge>}</>} pad={false}
      actions={<span className="faint" style={{ fontSize: 12 }}>{manual.length ? `validação manual: ${manual.join(', ')}` : 'validação automática'}</span>}>
      {d.pending.length === 0 && d.recent.length === 0 && <div className="empty" style={{ padding: 18 }}>Nenhuma visita de agregador agora.</div>}
      {d.pending.length > 0 && (
        <table className="table"><tbody>
          {d.pending.map((p: any) => {
            const left = Math.max(0, Math.round((new Date(p.expires_at).getTime() - Date.now() - offset) / 1000));
            return (
              <tr key={p.id} style={{ background: left < 300 ? 'var(--bad-soft)' : undefined }}>
                <td><div style={{ fontWeight: 600 }}>{p.name ?? 'Visitante'}</div><div className="faint" style={{ fontSize: 12 }}>{label(p.provider)}{p.last_error ? ` · ${p.last_error}` : ''}</div></td>
                <td className="num" style={{ whiteSpace: 'nowrap', color: left < 300 ? 'var(--bad)' : 'var(--text-2)' }} title="Prazo do agregador para validar">{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</td>
                <td className="right"><div className="row end">
                  <Button size="sm" variant="ghost" onClick={() => { const r = prompt('Motivo da recusa (ex.: não está na academia)'); if (r && r.trim().length >= 3) act.mutate({ id: p.id, action: 'reject', reason: r }); }}>Recusar</Button>
                  <Button size="sm" variant="primary" loading={act.isPending && act.variables?.id === p.id} onClick={() => act.mutate({ id: p.id, action: 'validate' })}>Validar</Button>
                </div></td>
              </tr>
            );
          })}
        </tbody></table>
      )}
      {d.recent.length > 0 && (
        <table className="table"><tbody>
          {d.recent.slice(0, 5).map((r: any) => (
            <tr key={r.id}>
              <td className="num faint" style={{ width: 64 }}>{time(r.decided_at)}</td>
              <td>{r.name ?? 'Visitante'} <span className="faint" style={{ fontSize: 12 }}>· {label(r.provider)}</span></td>
              <td className="right">{r.status === 'validated' ? <Badge tone="ok">{r.automatic ? 'validada automaticamente' : 'validada'}</Badge> : r.status === 'expired' ? <Badge tone="bad">expirou</Badge> : <Badge>{r.reason ?? 'recusada'}</Badge>}</td>
            </tr>
          ))}
        </tbody></table>
      )}
    </Card>
  );
}

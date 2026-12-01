import { useState, lazy, Suspense, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Route, Switch, useLocation, Redirect } from 'wouter';
import { api, ApiError } from '../lib/api';
import { ROLE_LABEL } from '../lib/format';
import { Button, Field, ErrorBox, errMsg } from '../ui';
import { SessionProvider, useSession, type Me, type Role } from './session';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const Members = lazy(() => import('./pages/Members'));
const MemberDetail = lazy(() => import('./pages/MemberDetail'));
const NewMember = lazy(() => import('./pages/NewMember'));
const Checkin = lazy(() => import('./pages/Checkin'));
const Invoices = lazy(() => import('./pages/Invoices'));
const Occupancy = lazy(() => import('./pages/Occupancy'));
const Staff = lazy(() => import('./pages/Staff'));
const Plans = lazy(() => import('./pages/Plans'));
const DataPage = lazy(() => import('./pages/DataPage'));
const Reconciliation = lazy(() => import('./pages/Reconciliation'));
const Audit = lazy(() => import('./pages/Audit'));
const Receipt = lazy(() => import('./pages/Receipt'));
const Absence = lazy(() => import('./pages/Absence'));
const Equipment = lazy(() => import('./pages/Equipment'));
const Aggregators = lazy(() => import('./pages/Aggregators'));

type NavItem = { href: string; label: string; ico: string; roles: Role[]; section?: string };
const NAV: NavItem[] = [
  { href: '/', label: 'Visão geral', ico: '◧', roles: ['owner', 'manager'] },
  { href: '/checkin', label: 'Check-in', ico: '⌁', roles: ['owner', 'manager', 'reception'] },
  { href: '/alunos', label: 'Alunos', ico: '☺', roles: ['owner', 'manager', 'reception', 'instructor'] },
  { href: '/cobrancas', label: 'Cobranças', ico: '$', roles: ['owner', 'manager', 'reception'] },
  { href: '/equipamentos', label: 'Equipamentos', ico: '⚙', roles: ['owner', 'manager', 'instructor'] },
  { href: '/lotacao', label: 'Lotação e escala', ico: '▦', roles: ['owner', 'manager'], section: 'Inteligência' },
  { href: '/agregadores', label: 'Wellhub e TotalPass', ico: '⇆', roles: ['owner', 'manager'] },
  { href: '/equipe', label: 'Equipe', ico: '◎', roles: ['owner', 'manager'] },
  { href: '/ausencia', label: 'Avisar ausência', ico: '✎', roles: ['reception', 'instructor'] },
  { href: '/planos', label: 'Planos', ico: '≡', roles: ['owner', 'manager'], section: 'Administração' },
  { href: '/conciliacao', label: 'Conciliação', ico: '⇄', roles: ['owner', 'manager'] },
  { href: '/dados', label: 'Importar e exportar', ico: '⇅', roles: ['owner', 'manager'] },
  { href: '/auditoria', label: 'Auditoria', ico: '⌕', roles: ['owner', 'manager'] },
];

const HOME_BY_ROLE: Record<Role, string> = { owner: '/', manager: '/', reception: '/checkin', instructor: '/alunos' };

function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const health = useQuery({ queryKey: ['health'], queryFn: () => api.get('/api/health'), staleTime: Infinity });
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.post('/api/auth/login', { email, password });
      onDone();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  // atalho de demonstração: preenche e já entra
  async function demo(e: string) {
    setEmail(e); setPassword('demo1234'); setBusy(true); setErr(null);
    try { await api.post('/api/auth/login', { email: e, password: 'demo1234' }); onDone(); }
    catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
  }
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 20 }}>
      <form className="card card-pad" style={{ width: '100%', maxWidth: 400 }} onSubmit={submit}>
        <div className="brand" style={{ padding: 0, marginBottom: 18 }}><span className="logo">▮▮</span> Movimento</div>
        <h1>Entrar no painel</h1>
        <p className="muted" style={{ marginTop: 6, marginBottom: 20 }}>Acesso da equipe da academia.</p>
        <div className="col" style={{ gap: 14 }}>
          <Field label="E-mail"><input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></Field>
          <Field label="Senha"><input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
          {err && <div className="alert bad" role="alert">{err}</div>}
          <Button variant="primary" size="lg" className="block" loading={busy}>Entrar</Button>
        </div>
        {health.data?.demo && <div style={{ marginTop: 22, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
          <div className="faint" style={{ fontSize: 12, marginBottom: 8 }}>Contas de demonstração (senha demo1234):</div>
          <div className="row wrap" style={{ gap: 6 }}>
            <button type="button" className="btn sm" onClick={() => demo('dona@demo.local')}>Dona</button>
            <button type="button" className="btn sm" onClick={() => demo('recepcao@demo.local')}>Recepção</button>
            <button type="button" className="btn sm" onClick={() => demo('rafael@demo.local')}>Instrutor</button>
          </div>
        </div>}
      </form>
    </div>
  );
}

function Shell() {
  const s = useSession();
  const qc = useQueryClient();
  const [location, navigate] = useLocation();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [location]);
  const items = NAV.filter((n) => n.roles.includes(s.staff.role));
  const allowed = (path: string) => items.some((i) => (i.href === '/' ? path === '/' : path.startsWith(i.href)))
    || (path.startsWith('/alunos') || path.startsWith('/recibo'));
  async function logout() {
    await api.post('/api/auth/logout').catch(() => {});
    qc.clear();
    navigate('/');
    window.location.reload();
  }
  const multiUnit = s.units.length > 1;
  return (
    <div className="shell">
      <aside className={`sidebar ${open ? 'open' : ''}`} aria-label="Menu">
        <div className="brand"><span className="logo">▮▮</span><span className="ellipsis">{s.tenant.name}</span></div>
        {items.map((n) => (
          <div key={n.href}>
            {n.section && <div className="nav-section">{n.section}</div>}
            <Link href={n.href} className={`nav-link ${(n.href === '/' ? location === '/' : location.startsWith(n.href)) ? 'active' : ''}`}>
              <span className="ico" aria-hidden>{n.ico}</span>{n.label}
            </Link>
          </div>
        ))}
        <div className="foot">
          <div style={{ padding: '4px 10px 10px' }}>
            <div style={{ fontWeight: 600, fontSize: 14 }} className="ellipsis">{s.staff.name}</div>
            <div className="faint" style={{ fontSize: 12 }}>{ROLE_LABEL[s.staff.role]} · plano {s.tenant.plan_tier}</div>
          </div>
          <button className="nav-link btn ghost block" style={{ justifyContent: 'flex-start' }} onClick={logout}><span className="ico">⏻</span>Sair</button>
        </div>
      </aside>
      <div className="main">
        <header className="topbar no-print">
          <button className="btn ghost sm menu-btn" onClick={() => setOpen(!open)} aria-label="Abrir menu">☰</button>
          <div className="grow" />
          {multiUnit && (
            <label className="row" style={{ gap: 8 }}>
              <span className="faint" style={{ fontSize: 13 }}>Unidade</span>
              <select className="select" style={{ height: 34, width: 'auto' }} value={s.unitId ?? ''} onChange={(e) => s.setUnitId(e.target.value || null)}>
                {s.can('owner', 'manager') && <option value="">Todas</option>}
                {s.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </label>
          )}
        </header>
        <main className="page">
          <Suspense fallback={<div className="faint" style={{ padding: 40, textAlign: 'center' }}><span className="spinner" /></div>}>
            {!allowed(location) ? <Redirect to={HOME_BY_ROLE[s.staff.role]} /> : (
              <Switch>
                <Route path="/" component={Dashboard} />
                <Route path="/checkin" component={Checkin} />
                <Route path="/alunos" component={Members} />
                <Route path="/alunos/novo" component={NewMember} />
                <Route path="/alunos/:id">{(p) => <MemberDetail id={p.id} />}</Route>
                <Route path="/cobrancas" component={Invoices} />
                <Route path="/recibo/:id">{(p) => <Receipt id={p.id} />}</Route>
                <Route path="/lotacao" component={Occupancy} />
                <Route path="/equipamentos" component={Equipment} />
                <Route path="/agregadores" component={Aggregators} />
                <Route path="/equipe" component={Staff} />
                <Route path="/ausencia" component={Absence} />
                <Route path="/planos" component={Plans} />
                <Route path="/conciliacao" component={Reconciliation} />
                <Route path="/dados" component={DataPage} />
                <Route path="/auditoria" component={Audit} />
                <Route><Redirect to={HOME_BY_ROLE[s.staff.role]} /></Route>
              </Switch>
            )}
          </Suspense>
        </main>
      </div>
      {open && <div onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, background: 'rgb(0 0 0 / .3)', zIndex: 15 }} />}
    </div>
  );
}

export default function AdminApp() {
  const me = useQuery({ queryKey: ['me'], queryFn: () => api.get<Me>('/api/auth/me'), staleTime: 5 * 60_000 });
  if (me.isLoading) return <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}><span className="spinner" /></div>;
  if (me.error instanceof ApiError && me.error.status === 401) return <Login onDone={() => me.refetch()} />;
  if (me.error) return <div className="page"><ErrorBox error={me.error} onRetry={() => me.refetch()} /></div>;
  return <SessionProvider me={me.data!}><Shell /></SessionProvider>;
}

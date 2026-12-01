import { Component, StrictMode, Suspense, lazy, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Route, Switch, Redirect, Link } from 'wouter';
import { ToastProvider } from './ui';
import { ApiError } from './lib/api';
import './styles.css';

// Painel e app do aluno são carregados separadamente: o aluno no celular não baixa o código do painel.
const AdminApp = lazy(() => import('./admin/AdminApp'));
const StudentApp = lazy(() => import('./student/StudentApp'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
    },
  },
});

function Home() {
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 20 }}>
      <div className="card card-pad" style={{ maxWidth: 440, width: '100%' }}>
        <div className="brand" style={{ padding: 0, marginBottom: 14 }}><span className="logo">▮▮</span> Movimento</div>
        <h1>Ambiente local de demonstração</h1>
        <p className="muted" style={{ marginTop: 8 }}>Todos os dados são fictícios.</p>
        <div className="col" style={{ marginTop: 20 }}>
          <Link href="/admin" className="btn primary lg block">Painel da academia (equipe)</Link>
          <Link href="/app" className="btn lg block">App do aluno</Link>
        </div>
      </div>
    </div>
  );
}

/** Nenhum erro de tela deixa o usuário diante de uma página em branco. */
class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error('[tela]', error); /* produção: enviar ao monitoramento */ }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 20 }}>
        <div className="card card-pad" style={{ maxWidth: 420, textAlign: 'center' }}>
          <h1 style={{ fontSize: 20 }}>Algo deu errado nesta tela</h1>
          <p className="muted" style={{ margin: '8px 0 18px' }}>Seus dados estão seguros. Recarregue para continuar.</p>
          <button className="btn primary lg block" onClick={() => location.reload()}>Recarregar</button>
          <p className="faint mono" style={{ fontSize: 11, marginTop: 14 }}>{this.state.error.message.slice(0, 160)}</p>
        </div>
      </div>
    );
  }
}

function Loading() {
  return <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', color: 'var(--text-3)' }}><span className="spinner" /></div>;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Suspense fallback={<Loading />}>
          <Switch>
            <Route path="/" component={Home} />
            <Route path="/admin" nest><AdminApp /></Route>
            <Route path="/app" nest><StudentApp /></Route>
            <Route><Redirect to="/" /></Route>
          </Switch>
        </Suspense>
      </ToastProvider>
    </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

import { useState } from 'react';
import { currentUser, saveToken, type User } from './api';
import { AdminPage } from './pages/AdminPage';
import { LoginPage } from './pages/LoginPage';
import { MoviePage } from './pages/MoviePage';
import { MoviesPage } from './pages/MoviesPage';
import { ReservationsPage } from './pages/ReservationsPage';
import { SessionPage } from './pages/SessionPage';
import { loginPath, navigate, onLinkClick, usePath } from './router';

const UUID = '([0-9a-f-]{36})';

export function App() {
  const path = usePath();
  const [user, setUser] = useState<User | null>(() => currentUser());
  const signOut = () => {
    saveToken(null);
    setUser(null);
    navigate('/');
  };

  // The catalog and the seat map are public; buying, tickets and the panel need an account.
  const movieMatch = new RegExp(`^/filmes/${UUID}$`).exec(path);
  const sessionMatch = new RegExp(`^/sessions/${UUID}$`).exec(path);
  let page;
  if (path === '/entrar') page = <LoginPage onSignedIn={() => setUser(currentUser())} />;
  else if (movieMatch) page = <MoviePage movieId={movieMatch[1]!} />;
  else if (sessionMatch) page = <SessionPage sessionId={sessionMatch[1]!} signedIn={Boolean(user)} />;
  else if (path === '/reservations') page = user ? <ReservationsPage /> : <LoginPage onSignedIn={() => setUser(currentUser())} />;
  else if (path === '/admin') page = user?.role === 'admin' ? <AdminPage /> : <LoginPage onSignedIn={() => setUser(currentUser())} />;
  else page = <MoviesPage />;

  const link = (to: string, label: string) => (
    <a href={to} onClick={onLinkClick(to)} aria-current={path === to ? 'page' : undefined}>{label}</a>
  );

  return (
    <>
      <a className="skip-link" href="#main">Pular para o conteúdo</a>
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="/" onClick={onLinkClick('/')}>
            <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M8 20v-6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v6" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" /><path d="M6 20h20v3H6z" fill="currentColor" /></svg>
            CineSeat
          </a>
          <nav aria-label="Principal">
            {link('/', 'Filmes')}
            {link('/reservations', 'Meus ingressos')}
            {user?.role === 'admin' && link('/admin', 'Operação')}
          </nav>
          <div className="account">
            {user ? (
              <>
                <span className="who" title={user.email}>Olá, {user.name.split(' ')[0]}</span>
                <button type="button" className="link-button" onClick={signOut}>Sair</button>
              </>
            ) : (
              <a className="button button-small" href={loginPath(path)} onClick={onLinkClick(loginPath(path))}>Entrar</a>
            )}
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1}>{page}</main>
      <footer className="footer">
        <div className="footer-inner">
          <span className="brand brand-small">CineSeat</span>
          <span>Projeto acadêmico de Engenharia de Sistemas Distribuídos · UFPB 2026.2</span>
          <span>Pagamentos simulados: nenhuma cobrança é real.</span>
        </div>
      </footer>
    </>
  );
}

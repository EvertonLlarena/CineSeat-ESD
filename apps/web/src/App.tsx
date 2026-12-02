import { useState } from 'react';
import { currentUser, saveToken, type User } from './api';
import { AdminPage } from './pages/AdminPage';
import { LoginPage } from './pages/LoginPage';
import { MoviesPage } from './pages/MoviesPage';
import { ReservationsPage } from './pages/ReservationsPage';
import { SessionPage } from './pages/SessionPage';
import { navigate, onLinkClick, usePath } from './router';

export function App() {
  const path = usePath();
  const [user, setUser] = useState<User | null>(() => currentUser());
  const signOut = () => {
    saveToken(null);
    setUser(null);
    navigate('/');
  };

  const sessionMatch = /^\/sessions\/([0-9a-f-]{36})$/.exec(path);
  let page;
  if (!user) page = <LoginPage onSignedIn={() => setUser(currentUser())} />;
  else if (sessionMatch) page = <SessionPage sessionId={sessionMatch[1]!} />;
  else if (path === '/reservations') page = <ReservationsPage />;
  else if (path === '/admin' && user.role === 'admin') page = <AdminPage />;
  else page = <MoviesPage />;

  return (
    <>
      <a className="skip-link" href="#main">Pular para o conteúdo</a>
      <header className="topbar">
        <a className="brand" href="/" onClick={onLinkClick('/')}>
          <svg viewBox="0 0 32 32" aria-hidden="true"><path d="M8 20v-6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v6" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" /><path d="M6 20h20v3H6z" fill="currentColor" /></svg>
          CineSeat
        </a>
        {user && (
          <nav aria-label="Principal">
            <a href="/" onClick={onLinkClick('/')} aria-current={path === '/' ? 'page' : undefined}>Em cartaz</a>
            <a href="/reservations" onClick={onLinkClick('/reservations')} aria-current={path === '/reservations' ? 'page' : undefined}>Minhas reservas</a>
            {user.role === 'admin' && (
              <a href="/admin" onClick={onLinkClick('/admin')} aria-current={path === '/admin' ? 'page' : undefined}>Painel</a>
            )}
            <span className="who" title={user.email}>{user.name}</span>
            <button type="button" className="link-button" onClick={signOut}>Sair</button>
          </nav>
        )}
      </header>
      <main id="main" tabIndex={-1}>{page}</main>
      <footer className="footer">CineSeat · Engenharia de Sistemas Distribuídos 2026.2 · pagamentos simulados</footer>
    </>
  );
}

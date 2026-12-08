import { useState, type FormEvent } from 'react';
import { api, saveToken, type ApiError } from '../api';
import { navigate, returnPath } from '../router';

export function LoginPage({ onSignedIn }: { onSignedIn(): void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email'));
    const password = String(form.get('password'));
    setBusy(true);
    setError(undefined);
    try {
      if (mode === 'register') {
        await api('/auth/register', { method: 'POST', body: JSON.stringify({ email, password, name: form.get('name') }) });
      }
      const { data } = await api<{ accessToken: string }>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
      saveToken(data.accessToken);
      onSignedIn();
      // On /entrar, go back to where the purchase started; elsewhere, stay on the page.
      if (window.location.pathname === '/entrar') navigate(returnPath());
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  }

  function switchTo(next: 'login' | 'register') {
    setMode(next);
    setError(undefined);
  }

  return (
    <section className="auth">
      <form className="card auth-card" onSubmit={submit} aria-describedby={error ? 'auth-error' : undefined}>
        <h1>{mode === 'login' ? 'Entre na sua conta' : 'Crie sua conta'}</h1>
        <p className="muted">{mode === 'login' ? 'Para reservar assentos e ver seus ingressos.' : 'Leva menos de um minuto.'}</p>
        <div className="tabs" role="tablist" aria-label="Acesso">
          <button type="button" role="tab" aria-selected={mode === 'login'} onClick={() => switchTo('login')}>Entrar</button>
          <button type="button" role="tab" aria-selected={mode === 'register'} onClick={() => switchTo('register')}>Criar conta</button>
        </div>
        {mode === 'register' && (
          <label>Nome<input name="name" required maxLength={100} autoComplete="name" /></label>
        )}
        <label>E-mail<input name="email" type="email" required autoComplete="email" /></label>
        <label>
          Senha
          <input name="password" type="password" required minLength={mode === 'register' ? 8 : 1} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} />
        </label>
        {mode === 'register' && <p className="hint">Mínimo de 8 caracteres.</p>}
        {error && <p id="auth-error" className="alert alert-error" role="alert">{error}</p>}
        <button className="button" type="submit" disabled={busy}>{busy ? 'Aguarde…' : mode === 'login' ? 'Entrar' : 'Criar conta'}</button>
      </form>
    </section>
  );
}

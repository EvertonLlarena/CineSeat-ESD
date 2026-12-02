import { useState, type FormEvent } from 'react';
import { api, saveToken, type ApiError } from '../api';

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
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="auth">
      <div className="auth-intro">
        <p className="eyebrow">Estreia hoje</p>
        <h1>Escolha seu lugar antes que alguém escolha por você.</h1>
        <p className="muted">Cada assento é vendido uma única vez, mesmo com centenas de pessoas tentando ao mesmo tempo. Você acompanha o mapa da sala ao vivo.</p>
      </div>
      <form className="card auth-card" onSubmit={submit} aria-describedby={error ? 'auth-error' : undefined}>
        <div className="tabs" role="tablist" aria-label="Acesso">
          <button type="button" role="tab" aria-selected={mode === 'login'} onClick={() => setMode('login')}>Entrar</button>
          <button type="button" role="tab" aria-selected={mode === 'register'} onClick={() => setMode('register')}>Criar conta</button>
        </div>
        {mode === 'register' && (
          <label>Nome<input name="name" required maxLength={100} autoComplete="name" /></label>
        )}
        <label>E-mail<input name="email" type="email" required autoComplete="email" /></label>
        <label>
          Senha
          <input name="password" type="password" required minLength={mode === 'register' ? 8 : 1} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} />
        </label>
        {mode === 'register' && <p className="hint">Pelo menos 8 caracteres.</p>}
        {error && <p id="auth-error" className="alert alert-error" role="alert">{error}</p>}
        <button className="button" type="submit" disabled={busy}>{busy ? 'Aguarde…' : mode === 'login' ? 'Entrar' : 'Criar conta e entrar'}</button>
      </form>
    </section>
  );
}

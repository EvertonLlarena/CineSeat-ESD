import { useSyncExternalStore } from 'react';

/** A minimal History API router: the app has five screens and needs no library for that. */
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('popstate', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('popstate', listener);
  };
}

export function navigate(path: string): void {
  if (path === window.location.pathname) return;
  window.history.pushState(null, '', path);
  window.scrollTo(0, 0);
  for (const listener of listeners) listener();
}

export function usePath(): string {
  return useSyncExternalStore(subscribe, () => window.location.pathname);
}

/** The login page, coming back to `returnTo` after signing in. */
export function loginPath(returnTo: string): string {
  return returnTo === '/' || returnTo === '/entrar' ? '/entrar' : `/entrar?volta=${encodeURIComponent(returnTo)}`;
}

/** Where to go after signing in: only a path inside the app, never another site. */
export function returnPath(): string {
  const target = new URLSearchParams(window.location.search).get('volta');
  return target && target.startsWith('/') && !target.startsWith('//') ? target : '/';
}

/** Plain links keep middle-click and keyboard behaviour; only same-tab clicks are intercepted. */
export function onLinkClick(path: string) {
  return (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(path);
  };
}

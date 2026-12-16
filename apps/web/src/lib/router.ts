import { useCallback, useEffect, useState } from 'react';

function normalize(hash: string): string {
  const raw = hash.replace(/^#\/?/, '').split('?')[0] ?? '';
  return raw === '' ? '/' : `/${raw}`;
}

/**
 * Router mínimo por hash: no hay dependencias nuevas y el servidor solo sirve
 * un index.html. Cuando llegue el editor (F2) se decide si hace falta
 * react-router.
 */
export function useHashRoute(): { path: string; navigate: (path: string) => void } {
  const [path, setPath] = useState(() => normalize(window.location.hash));

  useEffect(() => {
    const onChange = (): void => setPath(normalize(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);

  const navigate = useCallback((next: string) => {
    window.location.hash = next === '/' ? '/' : next;
  }, []);

  return { path, navigate };
}
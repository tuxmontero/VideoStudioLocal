/** Devuelve solo los últimos 4 caracteres de la clave; nunca la clave completa. */
export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 4) return '****';
  return `****${trimmed.slice(-4)}`;
}

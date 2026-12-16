import { z } from 'zod';

export const NETWORK_SCOPES = ['local', 'lan', 'internet'] as const;
export type NetworkScope = (typeof NETWORK_SCOPES)[number];

const PRIVATE_SUFFIXES = ['.lan', '.local', '.home', '.internal'];

/** Clasifica una URL de proveedor en local / LAN / Internet. */
export function classifyNetworkScope(baseUrl: string): NetworkScope {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error('La URL del proveedor no es válida.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('La URL debe empezar por http:// o https://');
  }
  if (url.username || url.password) {
    throw new Error('La URL no puede incluir credenciales (user:pass@).');
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === 'host.docker.internal' || host.endsWith('.localhost')) {
    return 'local';
  }
  if (host === '::1') return 'local';

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    if (octets.some((octet) => octet > 255)) {
      throw new Error('La dirección IPv4 de la URL no es válida.');
    }
    const [a, b] = octets as [number, number, number, number];
    if (a === 127) return 'local';
    if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254)) {
      return 'lan';
    }
    if (a === 0) return 'local';
    return 'internet';
  }

  if (host.includes(':')) {
    // IPv6 no loopback: ULA (fc00::/7) o link-local (fe80::/10) son LAN.
    if (/^f[cd][0-9a-f]{2}:/.test(host)) return 'lan';
    if (/^fe[89ab][0-9a-f]:/.test(host)) return 'lan';
    return 'internet';
  }

  if (PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))) return 'lan';
  return 'internet';
}

export const NetworkScopeSchema = z.enum(NETWORK_SCOPES);

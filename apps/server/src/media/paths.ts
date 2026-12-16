import { extname, join, resolve, sep } from 'node:path';

/**
 * Resuelve una ruta relativa a DATA_DIR y falla si se sale de la raíz.
 * Ninguna ruta que venga de la base de datos o del usuario se usa sin pasar
 * por aquí.
 */
export function resolveSafePath(root: string, relative: string): string {
  if (!relative || relative.includes('\0')) {
    throw new Error('Ruta vacía o con bytes nulos.');
  }
  const absoluteRoot = resolve(root);
  const absolute = resolve(root, relative);
  if (absolute !== absoluteRoot && !absolute.startsWith(absoluteRoot + sep)) {
    throw new Error(`Ruta fuera del directorio de datos: ${relative}`);
  }
  return absolute;
}

/** `uploads/<id>/original.<ext>` */
export function originalRelativePath(id: string, originalName: string): string {
  const ext = extname(originalName).toLowerCase();
  return join('uploads', id, `original${ext}`);
}

export const PROXY_FILE = 'proxy.mp4';
export const THUMBNAIL_FILE = 'thumb.jpg';
export const WAVEFORM_FILE = 'waveform.png';

/** `proxies/<id>/<fichero>` */
export function derivativeRelativePath(id: string, file: string): string {
  return join('proxies', id, file);
}
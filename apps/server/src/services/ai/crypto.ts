import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Cifrado local de claves API con AES-256-GCM. La clave maestra vive en
 * /data/db/secret.key (0600) y nunca sale del servidor.
 */
export class ApiKeyCipher {
  constructor(private readonly dataDir: string) {}

  private get keyPath(): string {
    return join(this.dataDir, 'db', 'secret.key');
  }

  private readKey(create: boolean): Buffer {
    const path = this.keyPath;
    if (!existsSync(path)) {
      if (!create) {
        throw new Error(
          `No se pudo descifrar la clave: falta ${path}. Restaura el backup o vuelve a introducir la clave API.`,
        );
      }
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${randomBytes(32).toString('base64')}\n`, { mode: 0o600 });
      chmodSync(path, 0o600);
    }
    const raw = readFileSync(path, 'utf8').trim();
    const key = Buffer.from(raw, 'base64');
    if (key.length !== 32) {
      throw new Error(`${path} no es una clave válida de 32 bytes.`);
    }
    return key;
  }

  encrypt(plain: string): string {
    const key = this.readKey(true);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${Buffer.concat([iv, tag, ciphertext]).toString('base64')}`;
  }

  decrypt(payload: string): string {
    if (!payload.startsWith('v1:')) throw new Error('Formato de clave cifrada desconocido.');
    const raw = Buffer.from(payload.slice(3), 'base64');
    if (raw.length < 12 + 16 + 1) throw new Error('La clave cifrada está corrupta.');
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const key = this.readKey(false);
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch {
      throw new Error(
        'No se pudo descifrar la clave del proveedor: secret.key no coincide o el dato está dañado.',
      );
    }
  }
}

import crypto from 'node:crypto';
import { config } from '../config.js';

/**
 * Cifrado simétrico (AES-256-GCM) para secretos que deben guardarse en la base de datos y poder
 * recuperarse (p. ej. la clave TOTP del doble factor). Formato: v1.<iv>.<tag>.<cifrado> en base64url.
 * La clave viene de DATA_ENCRYPTION_KEY (32 bytes en base64). En producción es obligatoria (config.js);
 * en desarrollo y pruebas se deriva de JWT_SECRET.
 */
const KEY = config.dataEncryptionKey;

export function seal(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), enc].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
}

export function open(sealed) {
  const [v, iv, tag, enc] = String(sealed).split('.');
  if (v !== 'v1') throw new Error('Formato de secreto cifrado desconocido');
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(enc, 'base64url')), decipher.final()]).toString('utf8');
}

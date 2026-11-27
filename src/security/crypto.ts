import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

export class SecretBox {
  private readonly key: Buffer;

  constructor(secretMaterial: string) {
    if (!secretMaterial || secretMaterial.trim().length < 8) {
      throw new Error('Encryption key material must be at least 8 characters long.');
    }
    this.key = crypto.createHash('sha256').update(secretMaterial, 'utf8').digest();
  }

  encrypt(plaintext: string): string {
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return [
      iv.toString('base64'),
      authTag.toString('base64'),
      encrypted.toString('base64'),
    ].join(':');
  }

  decrypt(payload: string): string {
    const parts = payload.split(':');
    if (parts.length !== 3) {
      throw new Error('Invalid encrypted payload format.');
    }

    const [ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, 'base64');
    const authTag = Buffer.from(tagB64, 'base64');
    const ciphertext = Buffer.from(dataB64, 'base64');

    const decipher = crypto.createDecipheriv(ALGORITHM, this.key, iv);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  }
}

export function resolveEncryptionKey(dataDir: string, envKey?: string): string {
  const trimmed = envKey?.trim();
  if (trimmed && trimmed.length >= 8) {
    return trimmed;
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const keyFile = path.join(dataDir, '.secret.key');

  if (fs.existsSync(keyFile)) {
    const existing = fs.readFileSync(keyFile, 'utf-8').trim();
    if (existing.length >= 8) {
      return existing;
    }
  }

  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(keyFile, generated, { encoding: 'utf-8', mode: 0o600 });
  return generated;
}

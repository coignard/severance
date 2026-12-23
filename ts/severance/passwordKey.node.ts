import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scrypt,
} from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { sync as writeFileSync } from 'write-file-atomic';
import { z } from 'zod';

const CIPHER = 'aes-256-gcm';
const SCRYPT_OPTIONS = { N: 2 ** 18, r: 8, p: 1, maxmem: 2 ** 29 };

const keyFileSchema = z.object({
  version: z.literal(1),
  salt: z.string(),
  iv: z.string(),
  ciphertext: z.string(),
  tag: z.string(),
});

export type KeyFile = z.infer<typeof keyFileSchema>;

async function deriveKey(
  password: string,
  salt: Buffer<ArrayBuffer>
): Promise<Buffer<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFC'), salt, 32, SCRYPT_OPTIONS, (error, key) =>
      error ? reject(error) : resolve(key)
    );
  });
}

export async function wrapKey(
  password: string,
  key: Buffer<ArrayBuffer>
): Promise<KeyFile> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv(CIPHER, await deriveKey(password, salt), iv);
  const ciphertext = Buffer.concat([cipher.update(key), cipher.final()]);
  return {
    version: 1,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

export async function unwrapKey(
  password: string,
  keyFile: KeyFile
): Promise<Buffer<ArrayBuffer> | undefined> {
  const decipher = createDecipheriv(
    CIPHER,
    await deriveKey(password, Buffer.from(keyFile.salt, 'base64')),
    Buffer.from(keyFile.iv, 'base64'),
    { authTagLength: 16 }
  );
  decipher.setAuthTag(Buffer.from(keyFile.tag, 'base64'));
  const key = decipher.update(Buffer.from(keyFile.ciphertext, 'base64'));
  try {
    decipher.final();
  } catch {
    return undefined;
  }
  return key;
}

export function readKeyFile(path: string): KeyFile | undefined {
  return existsSync(path)
    ? keyFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
    : undefined;
}

export function writeKeyFile(path: string, keyFile: KeyFile): void {
  writeFileSync(path, JSON.stringify(keyFile), { mode: 0o600 });
}

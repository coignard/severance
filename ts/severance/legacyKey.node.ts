import { createDecipheriv, scrypt } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';

const deriveKey = promisify<
  string,
  Uint8Array<ArrayBuffer>,
  number,
  object,
  Buffer<ArrayBuffer>
>(scrypt);

export async function unwrapLegacyKey(
  path: string,
  password: string
): Promise<string | undefined> {
  if (!existsSync(path)) {
    return undefined;
  }
  const file: Record<string, string> = JSON.parse(readFileSync(path, 'utf8'));
  const read = (name: string) => Buffer.from(file[name] ?? '', 'base64');

  const options = { N: 2 ** 18, r: 8, p: 1, maxmem: 2 ** 29 };
  const decipher = createDecipheriv(
    'aes-256-gcm',
    await deriveKey(password.normalize('NFC'), read('salt'), 32, options),
    read('iv')
  );
  decipher.setAuthTag(read('tag'));
  const key = decipher.update(read('ciphertext'));
  try {
    decipher.final();
    return key.toString('hex');
  } catch {
    return undefined;
  }
}

import SQL from '@signalapp/sqlcipher';
import { argon2id, hash } from 'argon2';
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import { strictAssert } from '../util/assert.std.ts';

export const SALT_LENGTH = 16;

export async function deriveKey(
  password: string,
  salt: Buffer<ArrayBuffer>
): Promise<string> {
  const key = await hash(password.normalize('NFKC'), {
    type: argon2id,
    version: 0x13,
    memoryCost: 2 ** 20,
    timeCost: 12,
    parallelism: 4,
    hashLength: 32,
    salt,
    raw: true,
  });
  return key.toString('hex');
}

function withFile<T>(path: string, fn: (fd: number) => T): T {
  const fd = openSync(path, 'r');
  try {
    return fn(fd);
  } finally {
    closeSync(fd);
  }
}

export function readSalt(path: string): Buffer<ArrayBuffer> {
  const salt = Buffer.alloc(SALT_LENGTH);
  strictAssert(
    withFile(path, fd => readSync(fd, salt)) === SALT_LENGTH,
    'readSalt: truncated database'
  );
  return salt;
}

function withDatabase(
  path: string,
  key: string,
  fn: (db: SQL) => void = () => undefined
): void {
  const db = new SQL(path);
  try {
    db.pragma(`key = "x'${key}'"`);
    db.pragma('checkpoint_fullfsync = true');
    db.pragma('user_version');
    fn(db);
  } finally {
    db.close();
  }
  strictAssert(!existsSync(`${path}-wal`), 'withDatabase: leftover WAL');
}

export function canOpenDatabase(path: string, key: string): boolean {
  try {
    withDatabase(path, key);
    return true;
  } catch (error) {
    if (error.code === 'SQLITE_NOTADB') {
      return false;
    }
    throw error;
  }
}

export function rekeyDatabase(
  path: string,
  oldKey: string,
  newKey: string,
  salt: Buffer<ArrayBuffer>
): void {
  const directory = `${path}.rekey`;
  const copy = join(directory, 'db.sqlite');
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory);
  try {
    withDatabase(path, oldKey);
    copyFileSync(path, copy, constants.COPYFILE_FICLONE);
    withDatabase(copy, oldKey, db =>
      db.pragma(`rekey = "x'${newKey}${salt.toString('hex')}'"`)
    );
    withDatabase(copy, newKey, db =>
      strictAssert(
        db.pragma('cipher_integrity_check').length === 0,
        'rekeyDatabase: damaged copy'
      )
    );
    strictAssert(readSalt(copy).equals(salt), 'rekeyDatabase: wrong salt');
    withFile(copy, fsyncSync);
    renameSync(copy, path);
    withFile(dirname(path), fsyncSync);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

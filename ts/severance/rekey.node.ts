import SQL from '@signalapp/sqlcipher';

import { strictAssert } from '../util/assert.std.ts';

function open(filePath: string, key: string): SQL | undefined {
  const db = new SQL(filePath);
  try {
    db.pragma(`key = "x'${key}'"`);
    db.pragma('user_version');
    return db;
  } catch {
    db.close();
    return undefined;
  }
}

export function canOpenDatabase(filePath: string, key: string): boolean {
  const db = open(filePath, key);
  db?.close();
  return db != null;
}

export function rekeyDatabase(
  filePath: string,
  oldKey: string,
  newKey: string
): void {
  if (canOpenDatabase(filePath, newKey)) {
    return;
  }

  const db = open(filePath, oldKey);
  strictAssert(db, 'rekeyDatabase: wrong key');
  try {
    db.pragma(`rekey = "x'${newKey}'"`);
    db.pragma('wal_checkpoint(TRUNCATE)');
  } finally {
    db.close();
  }
}

import { app, BrowserWindow, ipcMain, Menu } from 'electron';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import PQueue from 'p-queue';

import { userConfig } from '../../app/user_config.main.ts';
import * as windowState from '../../app/window_state.std.ts';
import { createLogger } from '../logging/log.std.ts';
import { toLogFormat } from '../types/errors.std.ts';
import { getAppRootDir } from '../util/appRootDir.main.ts';
import { drop } from '../util/drop.std.ts';
import OS from '../util/os/osMain.node.ts';
import { appRelaunch } from '../util/relaunch.main.ts';
import {
  canOpenDatabase,
  deriveKey,
  readSalt,
  rekeyDatabase,
  SALT_LENGTH,
} from './encryption.node.ts';
import { unwrapLegacyKey } from './legacyKey.node.ts';
import type { PasswordMode } from './password.std.ts';

const log = createLogger('password');

const databasePath = join(app.getPath('userData'), 'sql', 'db.sqlite');
const legacyKeyPath = join(app.getPath('userData'), 'key.json');

type WindowOptions = Readonly<{
  backgroundColor: string;
  setupMenu: () => void;
}>;

export function hasPassword(): boolean {
  return (
    userConfig.get('encryptedKey') == null && userConfig.get('key') == null
  );
}

ipcMain.on('severance:password-request', (_event, mode: PasswordMode) => {
  userConfig.set('passwordRequest', mode);
  appRelaunch();
  app.quit();
});

async function promptPassword(
  mode: PasswordMode,
  { backgroundColor, setupMenu }: WindowOptions,
  onSubmit: (current: string, next: string) => Promise<string | undefined>
): Promise<string | undefined> {
  const rootDir = getAppRootDir();
  const window = new BrowserWindow({
    width: 400,
    height: 560,
    useContentSize: true,
    show: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    titleBarStyle: 'hiddenInset',
    backgroundColor,
    webPreferences: {
      devTools: false,
      spellcheck: false,
      nodeIntegration: false,
      sandbox: true,
      contextIsolation: true,
      preload: join(rootDir, 'bundles', 'preload', 'password.js'),
    },
  });
  window.once('ready-to-show', () => window.show());
  window.webContents.on('will-navigate', event => event.preventDefault());

  const setSecureInput = (isEnabled: boolean) => {
    if (OS.isMacOS()) {
      app.setSecureKeyboardEntryEnabled(isEnabled);
    }
  };
  window.on('focus', () => setSecureInput(true));
  window.on('blur', () => setSecureInput(false));

  setupMenu();
  for (const menu of Menu.getApplicationMenu()?.items ?? []) {
    for (const item of menu.submenu?.items ?? []) {
      item.enabled = item.role != null;
    }
  }

  let key: string | undefined;
  const queue = new PQueue({ concurrency: 1 });
  ipcMain.handle('severance:password', (_event, current, next) =>
    queue.add(async () => {
      try {
        key ??= await onSubmit(current, next);
      } catch (error) {
        log.error(mode, toLogFormat(error));
        throw error;
      }
      if (key != null && !window.isDestroyed()) {
        window.close();
      }
      return key != null;
    })
  );

  const url = pathToFileURL(join(rootDir, 'password.html'));
  url.searchParams.set('mode', mode);
  drop(window.loadURL(url.href));
  await once(window, 'closed');
  setSecureInput(false);
  ipcMain.removeHandler('severance:password');
  await queue.onIdle();
  if (key == null && (mode === 'unlock' || windowState.shouldQuit())) {
    app.exit();
    return new Promise(() => undefined);
  }
  return key;
}

async function encryptDatabase(
  oldKey: string,
  password: string
): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const key = await deriveKey(password, salt);
  rekeyDatabase(databasePath, oldKey, key, salt);
  return key;
}

async function findKey(password: string): Promise<string | undefined> {
  let key = await deriveKey(password, readSalt(databasePath));
  if (!canOpenDatabase(databasePath, key)) {
    const legacyKey = await unwrapLegacyKey(legacyKeyPath, password);
    if (legacyKey == null || !canOpenDatabase(databasePath, legacyKey)) {
      return undefined;
    }
    key = await encryptDatabase(legacyKey, password);
  }
  rmSync(legacyKeyPath, { force: true });
  return key;
}

export async function unlockDatabase(
  getConfigKey: () => string,
  options: WindowOptions
): Promise<string | undefined> {
  const isProtected = () =>
    existsSync(databasePath) &&
    (hasPassword() || !canOpenDatabase(databasePath, getConfigKey()));

  let key: string | undefined;
  const request = userConfig.get('passwordRequest');
  if (request != null) {
    userConfig.set('passwordRequest', undefined);
    const currentMode = request === 'remove' ? 'remove' : 'change';
    const mode = isProtected() ? currentMode : 'set';
    key = await promptPassword(mode, options, async (current, next) => {
      const oldKey = mode === 'set' ? getConfigKey() : await findKey(current);
      if (oldKey == null) {
        return undefined;
      }
      if (mode !== 'remove') {
        return encryptDatabase(oldKey, next);
      }
      const newKey = getConfigKey();
      rekeyDatabase(databasePath, oldKey, newKey, randomBytes(SALT_LENGTH));
      return newKey;
    });
  }

  if (!isProtected()) {
    return key;
  }
  key ??= await promptPassword('unlock', options, findKey);
  if (!hasPassword()) {
    userConfig.set('encryptedKey', undefined);
    userConfig.set('key', undefined);
  }
  return key;
}

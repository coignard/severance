import { app, BrowserWindow, ipcMain } from 'electron';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { userConfig } from '../../app/user_config.main.ts';
import type { LocalizerType } from '../types/I18N.std.ts';
import { strictAssert } from '../util/assert.std.ts';
import { getAppRootDir } from '../util/appRootDir.main.ts';
import { drop } from '../util/drop.std.ts';
import {
  MIN_PASSWORD_LENGTH,
  type PasswordError,
  type PasswordMode,
  type PasswordProps,
} from './password.std.ts';
import {
  readKeyFile,
  unwrapKey,
  wrapKey,
  writeKeyFile,
} from './passwordKey.node.ts';
import { canOpenDatabase, rekeyDatabase } from './rekey.node.ts';

const CHANNEL = 'severance:password';

function getKeyFilePath(): string {
  return join(app.getPath('userData'), 'key.json');
}

function getDatabasePath(): string {
  return join(app.getPath('userData'), 'sql', 'db.sqlite');
}

let passwordWindow: BrowserWindow | undefined;

export type PasswordWindowOptions = Readonly<{
  i18n: LocalizerType;
  backgroundColor: string;
}>;

function getProps(mode: PasswordMode, i18n: LocalizerType): PasswordProps {
  const isNew = mode === 'set' || mode === 'change';
  const length = MIN_PASSWORD_LENGTH;
  return {
    mode,
    messages: {
      title: i18n('icu:Password__title'),
      description: isNew
        ? i18n('icu:Password__description--new', { length })
        : i18n(`icu:Password__description--${mode}`),
      current: i18n(
        mode === 'change' ? 'icu:Password__current' : 'icu:Password__title'
      ),
      next: i18n('icu:Password__new'),
      repeat: i18n('icu:Password__repeat'),
      button: i18n(isNew ? 'icu:save' : 'icu:Password__unlock'),
      wrong: i18n('icu:Password__error--wrong'),
      short: i18n('icu:Password__error--short', { length }),
      mismatch: i18n('icu:Password__error--mismatch'),
      busy: i18n('icu:Password__busy'),
    },
  };
}

async function promptPassword(
  mode: PasswordMode,
  { i18n, backgroundColor }: PasswordWindowOptions,
  onSubmit: (
    current: string,
    next: string
  ) => Promise<PasswordError | undefined>
): Promise<void> {
  if (passwordWindow != null) {
    passwordWindow.show();
    return;
  }

  const rootDir = getAppRootDir();
  const window = new BrowserWindow({
    width: 420,
    height: { unlock: 230, encrypt: 270, set: 300, change: 345 }[mode],
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title: app.name,
    autoHideMenuBar: true,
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
  passwordWindow = window;
  window.webContents.on('will-navigate', event => event.preventDefault());

  ipcMain.handle(CHANNEL, async (event, current: unknown, next: unknown) => {
    strictAssert(
      event.sender === window.webContents &&
        typeof current === 'string' &&
        typeof next === 'string',
      'promptPassword: unexpected request'
    );
    const error = await onSubmit(current, next);
    if (error == null) {
      setImmediate(() => window.close());
    }
    return error;
  });

  const url = pathToFileURL(join(rootDir, 'password.html'));
  url.searchParams.set('props', JSON.stringify(getProps(mode, i18n)));
  drop(window.loadURL(url.href));

  await new Promise<void>(resolve => {
    window.once('closed', () => resolve());
  });
  ipcMain.removeHandler(CHANNEL);
  passwordWindow = undefined;
}

export async function unlockDatabase(
  getLegacyKey: () => string,
  options: PasswordWindowOptions
): Promise<string | undefined> {
  const keyFile = readKeyFile(getKeyFilePath());
  if (keyFile == null) {
    return undefined;
  }

  const isEncrypted =
    userConfig.get('encryptedKey') == null && userConfig.get('key') == null;

  let key: string | undefined;
  await promptPassword(
    isEncrypted ? 'unlock' : 'encrypt',
    options,
    async password => {
      const unwrapped = (await unwrapKey(password, keyFile))?.toString('hex');
      if (unwrapped == null) {
        return 'wrong';
      }
      if (!isEncrypted) {
        rekeyDatabase(getDatabasePath(), getLegacyKey(), unwrapped);
        userConfig.set('encryptedKey', undefined);
        userConfig.set('key', undefined);
      }
      key = unwrapped;
      return undefined;
    }
  );
  if (key != null) {
    return key;
  }

  if (!isEncrypted && canOpenDatabase(getDatabasePath(), getLegacyKey())) {
    rmSync(getKeyFilePath());
    return undefined;
  }
  app.exit();
  return new Promise(() => undefined);
}

export async function changePassword(
  options: PasswordWindowOptions
): Promise<void> {
  const keyFile = readKeyFile(getKeyFilePath());

  let isSet = false;
  await promptPassword(
    keyFile == null ? 'set' : 'change',
    options,
    async (current, next) => {
      if (Array.from(next).length < MIN_PASSWORD_LENGTH) {
        return 'short';
      }
      const key =
        keyFile == null ? randomBytes(32) : await unwrapKey(current, keyFile);
      if (key == null) {
        return 'wrong';
      }
      const newKeyFile = await wrapKey(next, key);
      strictAssert(
        (await unwrapKey(next, newKeyFile))?.equals(key),
        'changePassword: key check failed'
      );
      writeKeyFile(getKeyFilePath(), newKeyFile);
      isSet = keyFile == null;
      return undefined;
    }
  );

  if (isSet) {
    app.relaunch();
    app.quit();
  }
}

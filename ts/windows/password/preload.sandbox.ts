import { contextBridge, ipcRenderer } from 'electron';

import { MinimalSignalContext } from '../minimalContext.sandbox.ts';

contextBridge.exposeInMainWorld('SignalContext', MinimalSignalContext);
contextBridge.exposeInMainWorld(
  'submitPassword',
  async (current: string, next: string) =>
    ipcRenderer.invoke('severance:password', current, next)
);

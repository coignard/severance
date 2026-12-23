import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld(
  'submitPassword',
  async (current: string, next: string) =>
    ipcRenderer.invoke('severance:password', current, next)
);

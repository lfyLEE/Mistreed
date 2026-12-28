import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('coda', {
  platform: process.platform,
  invoke: async (method: string, ...args: unknown[]) => {
    const r = await ipcRenderer.invoke('coda:call', method, args);
    if (!r.ok) throw new Error(r.error);
    return r.value;
  },
  on: (channel: string, fn: (payload: any) => void) => {
    const h = (_e: unknown, payload: any) => fn(payload);
    ipcRenderer.on(`coda:${channel}`, h);
    return () => ipcRenderer.removeListener(`coda:${channel}`, h);
  },
  pathFor: (file: File) => webUtils.getPathForFile(file),
});

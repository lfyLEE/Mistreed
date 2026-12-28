import { contextBridge, ipcRenderer } from 'electron';

if (process.argv.includes('--coda-fetch')) {
  contextBridge.exposeInMainWorld('webkit', {
    messageHandlers: {
      codaFetch: { postMessage: (body: unknown) => ipcRenderer.invoke('page:fetch', body) },
    },
  });
}

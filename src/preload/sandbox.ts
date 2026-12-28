import { contextBridge, ipcRenderer } from 'electron';

let listener: ((msg: any) => void) | null = null;
const queue: any[] = [];
ipcRenderer.on('sb:msg', (_e, msg) => {
  if (listener) listener(msg); else queue.push(msg);
});

contextBridge.exposeInMainWorld('__coda_bridge__', {
  sync: (name: string, args: unknown[]) => ipcRenderer.sendSync('sb:sync', name, args),
  send: (kind: string, payload: unknown) => ipcRenderer.send('sb:send', kind, payload),
  listen: (fn: (msg: any) => void) => {
    listener = fn;
    while (queue.length) fn(queue.shift());
  },
});

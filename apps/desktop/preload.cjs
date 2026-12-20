// Bridge between the Koop web app and the Electron main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('koopNative', {
  platform: 'electron',
  localRelay: () => ipcRenderer.invoke('koop:localRelay'),
  onRelays: (cb) => {
    ipcRenderer.invoke('koop:relays').then(cb);
    ipcRenderer.on('koop:relays', (_e, list) => cb(list));
  },
  notify: (title, body, noteId) => ipcRenderer.send('koop:notify', { title, body, noteId }),
  onOpenNote: (cb) => ipcRenderer.on('koop:open-note', (_e, id) => cb(id)),
  onNew: (cb) => ipcRenderer.on('koop:new', (_e, kind) => cb(kind)),
});

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('state:get'),
  patchSettings: (partial) => ipcRenderer.invoke('settings:patch', partial),
  reconnect: () => ipcRenderer.invoke('obs:reconnect'),
  selectProfile: (id) => ipcRenderer.invoke('profile:select', id),
  addProfile: () => ipcRenderer.invoke('profile:add'),
  removeProfile: (id) => ipcRenderer.invoke('profile:remove', id),
  editProfile: (id, changes) => ipcRenderer.invoke('profile:edit', id, changes),
  arm: (system) => ipcRenderer.invoke('system:arm', system),
  resync: () => ipcRenderer.invoke('system:resync'),
  detect: (system) => ipcRenderer.invoke('system:detect', system),
  beginCapture: (system) => ipcRenderer.invoke('hotkey:capture', system),
  cancelCapture: () => ipcRenderer.invoke('hotkey:capture-cancel'),
  setStartup: (on) => ipcRenderer.invoke('startup:set', on),
  onState: (cb) => {
    const handler = (_e, state) => cb(state);
    ipcRenderer.on('state', handler);
    return () => ipcRenderer.off('state', handler);
  },
});

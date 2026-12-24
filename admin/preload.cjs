const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('admin', {
  authStatus: () => ipcRenderer.invoke('admin:auth:status'),
  setupAccount: (payload) => ipcRenderer.invoke('admin:auth:setup', payload),
  login: (payload) => ipcRenderer.invoke('admin:auth:login', payload),
  lock: () => ipcRenderer.invoke('admin:auth:lock'),
  changePassword: (payload) => ipcRenderer.invoke('admin:auth:changePassword', payload),
  bootstrap: () => ipcRenderer.invoke('admin:bootstrap'),
  reconnect: () => ipcRenderer.invoke('admin:reconnect'),
  list: (params) => ipcRenderer.invoke('admin:list', params),
  get: (id) => ipcRenderer.invoke('admin:get', id),
  save: (payload) => ipcRenderer.invoke('admin:save', payload),
  remove: (id) => ipcRenderer.invoke('admin:delete', id),
  openExternal: (url) => ipcRenderer.invoke('admin:openExternal', url),
  getSettings: () => ipcRenderer.invoke('admin:settings:get'),
  testSettings: (payload) => ipcRenderer.invoke('admin:settings:test', payload),
  saveSettings: (payload) => ipcRenderer.invoke('admin:settings:save', payload),
  resetSettings: () => ipcRenderer.invoke('admin:settings:reset'),
  dbOverview: () => ipcRenderer.invoke('admin:db:overview'),
});

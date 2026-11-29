// The only bridge between the window and the app: a fixed list of actions.
const { contextBridge, ipcRenderer } = require('electron');
const ALLOWED = ['app:info', 'auth:start', 'auth:logout', 'auth:refresh', 'mailbox:list', 'mailbox:save', 'mailbox:delete',
  'campaign:get', 'campaign:create', 'campaign:start', 'campaign:pause', 'campaign:resume', 'campaign:discard', 'campaign:export', 'open:dashboard'];
contextBridge.exposeInMainWorld('trackify', {
  call: (name, arg) => (ALLOWED.includes(name) ? ipcRenderer.invoke(name, arg) : Promise.reject(new Error('blocked'))),
  on: (fn) => ipcRenderer.on('event', (_e, msg) => fn(msg)),
});

// The only bridge between the window and the app: a fixed list of actions.
const { contextBridge, ipcRenderer } = require('electron');
const ALLOWED = ['app:info', 'auth:activate', 'auth:logout', 'auth:refresh',
  'mailbox:list', 'mailbox:save', 'mailbox:delete', 'mailbox:test',
  'list:all', 'list:create', 'list:delete', 'list:sample',
  'template:all', 'template:save', 'template:delete', 'attach:pick',
  'campaign:all', 'campaign:get', 'campaign:create', 'campaign:start', 'campaign:pause', 'campaign:delete', 'campaign:export',
  'stats:dashboard', 'log:all', 'open:site', 'update:state', 'update:install', 'gold:activate',
  'overview:get', 'replies:all', 'replies:mark', 'replies:readall', 'replies:check', 'dns:check', 'spamtest:list', 'spamtest:run', 'spamtest:get',
  'reports:get', 'campaign:resumeAll', 'mailbox:retry'];
contextBridge.exposeInMainWorld('trackify', {
  call: (name, arg) => (ALLOWED.includes(name) ? ipcRenderer.invoke(name, arg) : Promise.reject(new Error('blocked'))),
  on: (fn) => ipcRenderer.on('event', (_e, msg) => fn(msg)),
});

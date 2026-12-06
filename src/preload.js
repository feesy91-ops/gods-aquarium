'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const on = (channel) => (fn) => ipcRenderer.on(channel, (_e, data) => fn(data));
contextBridge.exposeInMainWorld('bitlingHost', {
  loadCandidates: () => ipcRenderer.invoke('load-candidates'),
  reportLoad: (report) => ipcRenderer.invoke('report-load', report),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  getTank: () => ipcRenderer.invoke('get-tank'),
  renameTank: (name) => ipcRenderer.send('rename-tank', name),
  tankUniverse: (u) => ipcRenderer.send('tank-universe', u),
  onView: (fn) => ipcRenderer.on('view', (_e, v) => fn(v)),
  getHardware: () => ipcRenderer.invoke('get-hardware'),
  onHardware: (fn) => ipcRenderer.on('hardware', (_e, h) => fn(h)),
  diag: (what, info) => ipcRenderer.send('diag', what, info),
  save: (text) => ipcRenderer.send('save', text),
  flushed: (text) => ipcRenderer.send('flushed', text),
  snapshot: (snap) => ipcRenderer.send('snapshot', snap),
  openJournal: () => ipcRenderer.send('open-journal'),
  stasis: (text) => ipcRenderer.send('stasis', text),
  runaway: (text) => ipcRenderer.send('runaway', text),
  showMenu: () => ipcRenderer.send('show-menu'),
  hover: (inside) => ipcRenderer.send('hover', inside),
  setMode: (mode) => ipcRenderer.send('set-mode', mode),
  onKey: on('key'), onMouse: on('mouse'), onWheel: on('wheel'), onEnv: on('env'), onFeed: on('feed'), onFlush: on('flush'), onImport: on('import'),
  onSettings: on('settings'), onMode: on('mode'), onSaveFailed: on('save-failed'), onSnapshot: on('snapshot'), onIntro: on('intro'), onCamera: on('camera')
});

import { contextBridge, ipcRenderer } from 'electron';
import type { History, LayoutDoc, ShellApi } from '@durun-os/system/types';

const on = <T>(channel: string, fn: (v: T) => void): void => {
  ipcRenderer.on(channel, (_e, v: T) => fn(v));
};

const api: ShellApi = {
  boot: () => ipcRenderer.invoke('boot'),
  dispatch: (a) => ipcRenderer.send('dispatch', a),
  onLayout: (fn) => on<{ doc: LayoutDoc; history: History }>('layout', (v) => fn(v.doc, v.history)),
  saveState: (leafId, version, value) => ipcRenderer.send('state', leafId, version, value),
  sessions: () => ipcRenderer.invoke('sessions'),
  ready: () => ipcRenderer.send('ready'),
  reportSwitch: (ms) => ipcRenderer.send('switch', ms),
  onMetrics: (fn) => on('metrics', fn),
  onServer: (fn) => on('server', fn),
  pane: {
    place: (id, rect) => ipcRenderer.send('pane:place', id, rect),
    freeze: (id) => ipcRenderer.invoke('pane:freeze', id),
    navigate: (id, url) => ipcRenderer.send('pane:navigate', id, url),
    history: (id, op) => ipcRenderer.send('pane:history', id, op),
    lend: (id, sessionId, name, minutes) => ipcRenderer.send('pane:lend', id, sessionId, name, minutes),
    revoke: (id) => ipcRenderer.send('pane:revoke', id),
    onView: (fn) => on('pane:view', fn),
    hello: (id) => ipcRenderer.send('pane:hello', id),
  },
};

contextBridge.exposeInMainWorld('shell', api);

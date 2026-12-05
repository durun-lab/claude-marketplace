import { contextBridge, ipcRenderer } from 'electron';
import type { MockApi } from './shared.ts';

const on = <T>(channel: string, fn: (v: T) => void): void => {
  ipcRenderer.on(channel, (_e, v: T) => fn(v));
};

const api: MockApi = {
  getSessions: () => ipcRenderer.invoke('sessions:get'),
  browser: {
    setBounds: (rect) => ipcRenderer.send('browser:bounds', rect),
    setVisible: (visible) => ipcRenderer.send('browser:visible', visible),
    newTab: (url) => ipcRenderer.invoke('browser:newTab', url),
    select: (id) => ipcRenderer.send('browser:select', id),
    close: (id) => ipcRenderer.send('browser:close', id),
    navigate: (url) => ipcRenderer.send('browser:navigate', url),
    back: () => ipcRenderer.send('browser:back'),
    forward: () => ipcRenderer.send('browser:forward'),
    reload: () => ipcRenderer.send('browser:reload'),
    capture: () => ipcRenderer.invoke('browser:capture'),
    onTabs: (fn) => on('browser:tabs', fn),
  },
  overlay: {
    show: (kind) => ipcRenderer.send('overlay:show', kind),
    hide: () => ipcRenderer.send('overlay:hide'),
    onAction: (fn) => on('overlay:action', fn),
    sendAction: (a) => ipcRenderer.send('overlay:action', a),
    onShow: (fn) => on('overlay:kind', fn),
    ready: () => ipcRenderer.send('overlay:ready'),
  },
  notify: (sessionId, name) => ipcRenderer.send('notify', sessionId, name),
  onSelectSession: (fn) => on('select-session', fn),
  onMetrics: (fn) => on('metrics', fn),
  onAgentBusy: (fn) => on('agent-busy', fn),
  agentBusy: (busy) => ipcRenderer.send('agent-busy', busy),
  onDebug: (fn) => on('debug', fn),
};

contextBridge.exposeInMainWorld('mock', api);

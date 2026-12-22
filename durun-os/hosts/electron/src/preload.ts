import { contextBridge, ipcRenderer } from 'electron';
import type { AgentCommandCall, History, LayoutDoc, ShellApi } from '@durun-os/system/types';

const on = <T>(channel: string, fn: (v: T) => void): void => {
  ipcRenderer.on(channel, (_e, v: T) => fn(v));
};

const api: ShellApi = {
  onMouseButton: (fn) => ipcRenderer.on('mouse:button', (_e, button: 'back' | 'forward', paneId?: string) => fn(button, paneId)),
  boot: () => ipcRenderer.invoke('boot'),
  dispatch: (a) => ipcRenderer.send('dispatch', a),
  onLayout: (fn) => on<{ doc: LayoutDoc; history: History }>('layout', (v) => fn(v.doc, v.history)),
  saveState: (leafId, version, value) => ipcRenderer.send('state', leafId, version, value),
  sessions: () => ipcRenderer.invoke('sessions'),
  conversations: {
    list: () => ipcRenderer.invoke('conversations:list'),
    start: (opts) => ipcRenderer.invoke('conversations:start', opts),
    send: (id, msg) => ipcRenderer.invoke('conversations:send', id, msg),
    page: (id, opts) => ipcRenderer.invoke('conversations:page', id, opts),
    interrupt: (id) => ipcRenderer.invoke('conversations:interrupt', id),
    answer: (id, pendingId, answer) => ipcRenderer.invoke('conversations:answer', id, pendingId, answer),
    op: (id, op, body) => ipcRenderer.invoke('conversations:op', id, op, body),
    switchAccount: (id, account, opts) => ipcRenderer.invoke('conversations:account', id, account, opts),
    accounts: () => ipcRenderer.invoke('accounts:list'),
    addAccount: (opts) => ipcRenderer.invoke('accounts:add', opts),
    removeAccount: (id) => ipcRenderer.invoke('accounts:remove', id),
    adopt: (id) => ipcRenderer.invoke('conversations:adopt', id),
    release: (id, to) => ipcRenderer.invoke('conversations:release', id, to),
  },
  contexts: {
    list: () => ipcRenderer.invoke('contexts:list'),
    read: (id) => ipcRenderer.invoke('contexts:read', id),
    doc: (id, ref) => ipcRenderer.invoke('contexts:doc', id, ref),
    close: (id) => ipcRenderer.invoke('contexts:close', id),
    reopen: (id) => ipcRenderer.invoke('contexts:reopen', id),
    handover: (conversation, opts) => ipcRenderer.invoke('contexts:handover', conversation, opts),
  },
  changes: {
    list: (id, base) => ipcRenderer.invoke('changes:list', id, base),
    file: (id, base, path) => ipcRenderer.invoke('changes:file', id, base, path),
  },
  files: {
    list: (path) => ipcRenderer.invoke('files:list', path),
    roots: () => ipcRenderer.invoke('files:roots'),
    openPath: (path) => ipcRenderer.invoke('files:open', path),
  },
  pty: {
    list: () => ipcRenderer.invoke('pty:list'),
    open: (opts) => ipcRenderer.invoke('pty:open', opts),
    write: (id, data) => ipcRenderer.invoke('pty:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.invoke('pty:resize', id, cols, rows),
    kill: (id) => ipcRenderer.invoke('pty:kill', id),
  },
  bus: {
    declare: (apps) => ipcRenderer.send('bus:declare', apps),
    awake: (apps) => ipcRenderer.send('bus:awake', apps),
    emit: (app, name, resource) => ipcRenderer.invoke('bus:emit', app, name, resource),
    read: (resource) => ipcRenderer.invoke('bus:read', resource),
    onMessage: (fn) => on('bus', fn),
  },
  auth: {
    list: () => ipcRenderer.invoke('auth:list'),
    request: (app, provider, scope) => ipcRenderer.invoke('auth:request', app, provider, scope),
    fetch: (appId, provider, scope, req) => ipcRenderer.invoke('auth:fetch', appId, provider, scope, req),
    setSecret: (provider, input) => ipcRenderer.invoke('auth:setSecret', provider, input),
    removeSecret: (provider) => ipcRenderer.invoke('auth:removeSecret', provider),
    revoke: (grant) => ipcRenderer.invoke('auth:revoke', grant),
    onChange: (fn) => on('auth:changed', fn),
  },
  ready: () => ipcRenderer.send('ready'),
  reportSwitch: (ms) => ipcRenderer.send('switch', ms),
  reportLeaves: (counts) => ipcRenderer.send('leaves', counts),
  onMetrics: (fn) => on('metrics', fn),
  onServer: (fn) => on('server', fn),
  attention: { get: () => ipcRenderer.invoke('attention'), on: (fn) => on('attention', fn) },
  onState: (fn) => {
    ipcRenderer.on('state', (_e, leafId: string, version: number, value: unknown) => fn(leafId, version, value));
  },
  settings: {
    declare: (apps) => ipcRenderer.send('settings:declare', apps),
    set: (key, value) => ipcRenderer.send('settings:set', key, value),
    reset: (key) => ipcRenderer.send('settings:reset', key),
    setImage: (key, type, bytes) => ipcRenderer.invoke('settings:image', key, type, bytes),
    setImageUrl: (key, url) => ipcRenderer.invoke('settings:imageUrl', key, url),
    onChange: (fn) => on('settings', fn),
  },
  bindings: {
    set: (list) => ipcRenderer.send('bindings:set', list),
    onChange: (fn) => on('bindings', fn),
  },
  devices: {
    learn: (waiting) => ipcRenderer.send('learn:wait', waiting),
    got: (input) => ipcRenderer.send('learn:got', input),
    onWaiting: (fn) => on('learn:waiting', fn),
    onInput: (fn) => on('learn:input', fn),
    outerStates: (rows) => ipcRenderer.send('devices:states', rows),
    onOuterStates: (fn) => on('devices:outerStates', fn),
    oscStates: (states) => ipcRenderer.send('osc:states', states),
  },
  win: {
    drag: (id, x, y, ox, oy, plain) => ipcRenderer.send('win:drag', id, x, y, ox, oy, plain),
    drop: (id, x, y, ox, oy, plain) => ipcRenderer.send('win:drop', id, x, y, ox, oy, plain),
    op: (id, op) => ipcRenderer.send('win:op', id, op),
    onHint: (fn) => on('drop:hint', fn),
    onOuterDrag: (fn) => on('outer:drag', fn),
  },
  commands: {
    declare: (apps) => ipcRenderer.send('commands:declare', apps),
    relay: (command, args, device) => ipcRenderer.invoke('command:relay', command, args, device),
    onCall: (fn) => on<AgentCommandCall & { id: string }>('command:call', ({ id, ...call }) => ipcRenderer.send('command:reply', id, fn(call))),
  },
  confirm: {
    onAsk: (fn) => ipcRenderer.on('confirm:ask', (_e, id: string, text: string) => void fn(id, text).then((answer) => ipcRenderer.send('confirm:reply', id, answer))),
    onExpire: (fn) => on('confirm:expire', fn),
  },
  dev: {
    info: () => ipcRenderer.invoke('dev:info'),
    onAppBuilt: (fn) => on('dev:app-built', fn),
    recycle: () => ipcRenderer.send('dev:recycle'),
  },
  pane: {
    place: (id, rect) => ipcRenderer.send('pane:place', id, rect),
    freeze: (id) => ipcRenderer.invoke('pane:freeze', id),
    navigate: (id, url) => ipcRenderer.send('pane:navigate', id, url),
    history: (id, op) => ipcRenderer.send('pane:history', id, op),
    lend: (id, sessionId, name, minutes) => ipcRenderer.send('pane:lend', id, sessionId, name, minutes),
    revoke: (id) => ipcRenderer.send('pane:revoke', id),
    suspend: (id) => ipcRenderer.invoke('pane:suspend', id),
    resume: (id, url) => ipcRenderer.send('pane:resume', id, url),
    onView: (fn) => on('pane:view', fn),
    onImage: (fn) => {
      ipcRenderer.on('pane:image', (_e, id: string, url: string) => fn(id, url));
    },
    hello: (id) => ipcRenderer.send('pane:hello', id),
  },
};

contextBridge.exposeInMainWorld('shell', api);

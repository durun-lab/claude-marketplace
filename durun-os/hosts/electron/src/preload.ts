import { contextBridge, ipcRenderer } from 'electron';
import type { AgentCommandCall, History, LayoutDoc, ShellApi } from '@durun-os/system/types';
import { plainReason } from './ipcError.ts';

// 画面とアプリには理由の文だけを渡すので、ホストへの問い合わせは必ずここを通す。
const invoke = (channel: string, ...args: unknown[]): ReturnType<typeof ipcRenderer.invoke> =>
  ipcRenderer.invoke(channel, ...args).catch((e: Error) => {
    throw new Error(plainReason(e.message));
  });

const on = <T>(channel: string, fn: (v: T) => void): void => {
  ipcRenderer.on(channel, (_e, v: T) => fn(v));
};

const api: ShellApi = {
  onMouseButton: (fn) => ipcRenderer.on('mouse:button', (_e, button: 'back' | 'forward', paneId?: string) => fn(button, paneId)),
  boot: () => invoke('boot'),
  dispatch: (a) => ipcRenderer.send('dispatch', a),
  onLayout: (fn) => on<{ doc: LayoutDoc; history: History }>('layout', (v) => fn(v.doc, v.history)),
  saveState: (leafId, version, value) => ipcRenderer.send('state', leafId, version, value),
  sessions: () => invoke('sessions'),
  conversations: {
    list: () => invoke('conversations:list'),
    start: (opts) => invoke('conversations:start', opts),
    send: (id, msg) => invoke('conversations:send', id, msg),
    page: (id, opts) => invoke('conversations:page', id, opts),
    interrupt: (id) => invoke('conversations:interrupt', id),
    answer: (id, pendingId, answer) => invoke('conversations:answer', id, pendingId, answer),
    op: (id, op, body) => invoke('conversations:op', id, op, body),
    switchAccount: (id, account, opts) => invoke('conversations:account', id, account, opts),
    accounts: () => invoke('accounts:list'),
    addAccount: (opts) => invoke('accounts:add', opts),
    loginAccount: (id) => invoke('accounts:login', id),
    removeAccount: (id) => invoke('accounts:remove', id),
    adopt: (id) => invoke('conversations:adopt', id),
    release: (id, to) => invoke('conversations:release', id, to),
  },
  contexts: {
    list: () => invoke('contexts:list'),
    read: (id) => invoke('contexts:read', id),
    doc: (id, ref) => invoke('contexts:doc', id, ref),
    update: (id, about) => invoke('contexts:update', id, about),
    updateDoc: (id, ref, change) => invoke('contexts:updateDoc', id, ref, change),
    close: (id) => invoke('contexts:close', id),
    reopen: (id) => invoke('contexts:reopen', id),
    handover: (conversation, opts) => invoke('contexts:handover', conversation, opts),
  },
  changes: {
    list: (id, base) => invoke('changes:list', id, base),
    file: (id, base, path) => invoke('changes:file', id, base, path),
    branches: (id) => invoke('changes:branches', id),
  },
  reviews: {
    answer: (id, msg) => invoke('reviews:answer', id, msg),
  },
  files: {
    list: (path) => invoke('files:list', path),
    roots: () => invoke('files:roots'),
    read: (path) => invoke('files:read', path),
    openPath: (path) => invoke('files:open', path),
  },
  pty: {
    list: () => invoke('pty:list'),
    open: (opts) => invoke('pty:open', opts),
    write: (id, data) => invoke('pty:write', id, data),
    resize: (id, cols, rows) => invoke('pty:resize', id, cols, rows),
    kill: (id) => invoke('pty:kill', id),
  },
  bus: {
    declare: (apps) => ipcRenderer.send('bus:declare', apps),
    awake: (apps) => ipcRenderer.send('bus:awake', apps),
    emit: (app, name, resource) => invoke('bus:emit', app, name, resource),
    read: (resource) => invoke('bus:read', resource),
    onMessage: (fn) => on('bus', fn),
  },
  auth: {
    list: () => invoke('auth:list'),
    request: (app, provider, scope) => invoke('auth:request', app, provider, scope),
    fetch: (appId, provider, scope, req) => invoke('auth:fetch', appId, provider, scope, req),
    setSecret: (provider, input) => invoke('auth:setSecret', provider, input),
    removeSecret: (provider) => invoke('auth:removeSecret', provider),
    revoke: (grant) => invoke('auth:revoke', grant),
    onChange: (fn) => on('auth:changed', fn),
  },
  ready: () => ipcRenderer.send('ready'),
  reportSwitch: (ms) => ipcRenderer.send('switch', ms),
  reportLeaves: (counts) => ipcRenderer.send('leaves', counts),
  onMetrics: (fn) => on('metrics', fn),
  onServer: (fn) => on('server', fn),
  attention: { get: () => invoke('attention'), on: (fn) => on('attention', fn), reveal: (id) => ipcRenderer.send('attention:reveal', id), openInbox: () => ipcRenderer.send('attention:inbox') },
  onState: (fn) => {
    ipcRenderer.on('state', (_e, leafId: string, version: number, value: unknown) => fn(leafId, version, value));
  },
  settings: {
    declare: (apps) => ipcRenderer.send('settings:declare', apps),
    set: (key, value) => ipcRenderer.send('settings:set', key, value),
    reset: (key) => ipcRenderer.send('settings:reset', key),
    setImage: (key, type, bytes) => invoke('settings:image', key, type, bytes),
    setImageUrl: (key, url) => invoke('settings:imageUrl', key, url),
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
    info: () => invoke('dev:info'),
    onAppBuilt: (fn) => on('dev:app-built', fn),
    recycle: () => ipcRenderer.send('dev:recycle'),
  },
  pane: {
    place: (id, rect) => ipcRenderer.send('pane:place', id, rect),
    freeze: (id) => invoke('pane:freeze', id),
    navigate: (id, url) => ipcRenderer.send('pane:navigate', id, url),
    history: (id, op) => ipcRenderer.send('pane:history', id, op),
    lend: (id, sessionId, name, minutes) => ipcRenderer.send('pane:lend', id, sessionId, name, minutes),
    revoke: (id) => ipcRenderer.send('pane:revoke', id),
    suspend: (id) => invoke('pane:suspend', id),
    resume: (id, url) => ipcRenderer.send('pane:resume', id, url),
    onView: (fn) => on('pane:view', fn),
    onImage: (fn) => {
      ipcRenderer.on('pane:image', (_e, id: string, url: string) => fn(id, url));
    },
    hello: (id) => ipcRenderer.send('pane:hello', id),
  },
};

contextBridge.exposeInMainWorld('shell', api);

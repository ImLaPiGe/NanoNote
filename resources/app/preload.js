'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  load: () => ipcRenderer.invoke('data:load'),
  save: (d) => ipcRenderer.send('data:save', d),
  copy: (t) => ipcRenderer.invoke('clip:write', t),
  paste: () => ipcRenderer.invoke('clip:read'),
  imgThumb: (p) => ipcRenderer.invoke('img:thumb', p),
  imgBg: (p) => ipcRenderer.invoke('img:bg', p),
  // 文件图标（.lnk 等）：给便签行左侧显示用
  fileIcon: (p) => ipcRenderer.invoke('icon:file', p),
  // 后台补算完成（prep.py 生成了新图标）→ 通知渲染层重取
  onIconsUpdated: (fn) => {
    const h = (_e, v) => { try { fn(v); } catch (err) {} };
    ipcRenderer.on('icons:updated', h);
    return () => ipcRenderer.removeListener('icons:updated', h);
  },
  pin: (v) => ipcRenderer.invoke('win:pin', v),
  close: () => ipcRenderer.send('win:close'),
  minimize: () => ipcRenderer.send('win:minimize'),
  // 托盘：叉号收进去，唤醒键全局生效
  trayHide: () => ipcRenderer.send('tray:hide'),
  trayShow: () => ipcRenderer.send('tray:show'),
  trayHotkey: () => ipcRenderer.invoke('tray:hotkey'),
  traySetHotkey: (accel) => ipcRenderer.invoke('tray:setHotkey', accel),
  quit: () => ipcRenderer.send('app:quit'),
  // 全局刷新（重新加载渲染层），以及主进程文件被改后的重启提示
  reloadApp: () => ipcRenderer.invoke('app:reload'),
  onFlushState: (fn) => {
    const h = () => { try { fn(); } catch (e) {} };
    ipcRenderer.on('hot:flush-state', h);
    return () => { try { ipcRenderer.removeListener('hot:flush-state', h); } catch (e) {} };
  },
  onMainChanged: (fn) => {
    const h = (_e, files) => { try { fn(files); } catch (err) {} };
    ipcRenderer.on('hot:main-changed', h);
    return () => ipcRenderer.removeListener('hot:main-changed', h);
  },
  dragStart: () => ipcRenderer.send('win:dragStart'),
  dragEnd: () => ipcRenderer.send('win:dragEnd'),
  meta: () => ipcRenderer.invoke('app:meta'),
  // 拖入文件取真实路径（Electron 32+ 用 webUtils）
  getPath: (file) => {
    try { return webUtils.getPathForFile(file) || ''; } catch (e) { return ''; }
  },
  openExternal: (url) => ipcRenderer.invoke('shell:external', url),
  openPath: (p) => ipcRenderer.invoke('shell:openPath', p),
  revealPath: (p) => ipcRenderer.invoke('shell:reveal', p),
  // 保存为 / 设置
  saveAs: (payload) => ipcRenderer.invoke('file:saveAs', payload),
  cfgGet: () => ipcRenderer.invoke('cfg:get'),
  cfgSet: (patch) => ipcRenderer.invoke('cfg:set', patch),
  lookGet: () => ipcRenderer.invoke('look:get'),
  lookOpen: () => ipcRenderer.invoke('look:open'),
  onLookChanged: (fn) => {
    const h = (_e, v) => { try { fn(v); } catch (err) {} };
    ipcRenderer.on('look:changed', h);
    return () => ipcRenderer.removeListener('look:changed', h);
  },
  // 本地 HTTP 接口桥接
  apiInfo: () => ipcRenderer.invoke('api:info'),
  onApiRequest: (fn) => {
    const h = (_e, msg) => { try { fn(msg); } catch (err) {} };
    ipcRenderer.on('api:req', h);
    return () => ipcRenderer.removeListener('api:req', h);
  },
  replyApi: (id, payload) => ipcRenderer.send('api:res', { id, payload }),
  event: (type, detail) => ipcRenderer.send('api:event', { type, detail, at: Date.now() }),
  pluginsGet: () => ipcRenderer.invoke('plugins:get'),
  pluginsSet: (list) => ipcRenderer.invoke('plugins:set', list),
  // 拖出窗口：整组便签写成临时文件交给系统做原生拖放
  dragExport: (payload) => ipcRenderer.send('drag:export', payload),
  // 串口工具内核
  serialStart: (inst) => ipcRenderer.invoke('serial:start', inst),
  serialStop: (inst) => ipcRenderer.invoke('serial:stop', inst),
  serialCmd: (inst, line) => ipcRenderer.invoke('serial:cmd', inst, line),
  serialStatus: (inst) => ipcRenderer.invoke('serial:status', inst),
  serialAppend: (text) => ipcRenderer.invoke('serial:append', text),
  serialLogInfo: () => ipcRenderer.invoke('serial:logInfo'),
  serialLogTail: (bytes) => ipcRenderer.invoke('serial:logTail', bytes),
  serialLogClear: () => ipcRenderer.invoke('serial:logClear'),
  // 通知：外部 HTTP 推入的条目
  notifyList: (q) => ipcRenderer.invoke('notify:list', q),
  notifyRead: (q) => ipcRenderer.invoke('notify:read', q),
  notifyClear: () => ipcRenderer.invoke('notify:clear'),
  onNotifyPush: (fn) => {
    const h = (_e, v) => { try { fn(v); } catch (err) {} };
    ipcRenderer.on('notify:push', h);
    return () => ipcRenderer.removeListener('notify:push', h);
  },
  toolList: () => ipcRenderer.invoke('tool:list'),
  toolRoot: () => ipcRenderer.invoke('tool:root'),
  dataDir: () => ipcRenderer.invoke('data:dir'),
  // 工具通用 IO（工具页没有 Node 权限，由宿主代劳）
  fsRead: (req) => ipcRenderer.invoke('tool:fsRead', req),
  fsWrite: (req) => ipcRenderer.invoke('tool:fsWrite', req),
  fsList: (req) => ipcRenderer.invoke('tool:fsList', req),
  fsStat: (req) => ipcRenderer.invoke('tool:fsStat', req),
  httpFetch: (req) => ipcRenderer.invoke('tool:http', req),
  // 子进程（工具页跑 python / conda / 任何命令）
  execStart: (req) => ipcRenderer.invoke('exec:start', req),
  execStdin: (req) => ipcRenderer.invoke('exec:stdin', req),
  execKill: (reqId) => ipcRenderer.invoke('exec:kill', reqId),
  execList: () => ipcRenderer.invoke('exec:list'),
  dialogOpen: (req) => ipcRenderer.invoke('dialog:open', req),
  envInfo: () => ipcRenderer.invoke('env:info'),
  // 开机自启：不传参 = 查询，传 true/false = 设置
  autostart: (on) => ipcRenderer.invoke('app:autostart', on),
  onExec: (fn) => {
    const h = (_e, msg) => { try { fn(msg); } catch (err) {} };
    ipcRenderer.on('exec:event', h);
    return () => ipcRenderer.removeListener('exec:event', h);
  },
  onSerial: (fn) => {
    const h = (_e, line) => { try { fn(line); } catch (err) {} };
    ipcRenderer.on('serial:event', h);
    return () => ipcRenderer.removeListener('serial:event', h);
  }
});

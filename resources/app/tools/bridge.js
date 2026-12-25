'use strict';

function toolPost(frame, msg) {
  if (!frame || !frame.contentWindow) return;
  try { frame.contentWindow.postMessage(msg, '*'); } catch (e) {}
}

function toolBroadcast(msg) {
  toolFrames.forEach((f) => toolPost(f, msg));
}

function toolOf(inst) {
  const r = toolReg.get(String(inst || ''));
  const f = r && r.frame;
  return f && toolFrames.has(f) ? f : null;
}

function toolBind(frame, inst) {
  if (!frame) return;
  toolFrames.add(frame);
  if (inst) {
    const key = String(inst);
    frame.dataset.toolInst = key;
    const r = toolReg.get(key) || { frame: null, caps: {} };
    r.frame = frame;
    toolReg.set(key, r);
  }
  // hello 由 toolhost 统一发（带 cfg / opened），这里不再重复发。
}

function toolUnbind(frame) {
  if (!frame) return;
  toolFrames.delete(frame);
  const inst = frame.dataset.toolInst;
  if (inst) {
    const r = toolReg.get(String(inst));
    // 只摘掉活动 frame，保留 caps：后台工具仍要贡献 ticker / 右键菜单。
    if (r && r.frame === frame) r.frame = null;
    rebuildCtxHooks();
  }
}

function toolForget(inst) {
  const key = String(inst || '');
  if (!key) return;
  toolReg.delete(key);
  rebuildCtxHooks();
  // 栏被删了，它贡献的顶栏按钮 / 菜单项也要跟着消失
  if (typeof contribRemove === 'function') contribRemove(key);
}

/* 宿主事件 → 订阅了的工具。工具在 caps.events 里写 ['note:add', ...]。
 * 只推给订阅者：没订阅的工具一条消息都不收，免得一堆工具被无谓唤醒。 */
function emitToolEvent(name, data) {
  const ev = String(name || '');
  if (!ev) return;
  toolReg.forEach((r, inst) => {
    const list = (r.caps && r.caps.events) || [];
    if (list.indexOf(ev) < 0) return;
    const f = r.frame;
    if (!f || !toolFrames.has(f)) return;
    toolPost(f, { ns: 'nanonote:host', type: 'event', name: ev, data: data || {} });
  });
}

async function toolHandle(frame, d) {
  if (!d || d.ns !== 'nanonote:tool') return;
  const t = String(d.type || '');
  const inst = String(d.inst || frame.dataset.toolInst || '');
  const id = d.id;
  let value;
  let ok = true;

  try {
    if (t === 'hello') {
      const cfgReg = toolReg.get(inst);
      value = {
        ok: true, inst,
        cfg: d.cfg || (cfgReg && cfgReg.caps && cfgReg.caps.cfg) || {},
        api: ['register', 'label', 'badge', 'ticker', 'config', 'toast', 'clipboard',
              'saveas', 'fs', 'http', 'notes', 'serial', 'menu', 'topbar', 'commands',
              'settings', 'events', 'exec', 'dialog', 'env', 'notify']
      };
    } else if (t === 'register') {
      toolReg.set(inst, { frame, caps: d.caps || {} });
      rebuildCtxHooks();
      if (window.onToolRegister) window.onToolRegister(inst, d.caps || {});
      // 广播给宿主其它模块（例如滚轮接收层），不受 onToolRegister 单赋值影响
      emit('tool:register', { inst: inst, caps: d.caps || {} });
      value = true;
    } else if (t === 'wheelLock') {
      // 工具页问一句：滚轮切页现在锁没锁（锁了就把滚轮留给页面自己）
      value = (typeof HostWheelLocked === 'function') ? HostWheelLocked() : false;
    } else if (t === 'wheel') {
      // 工具页自己滚不动了，把滚轮交给宿主切便签栏
      if (typeof HostToolWheel === 'function') HostToolWheel(d.dy, d.mode);
      value = true;
    } else if (t === 'label') {
      if (window.onToolLabel) window.onToolLabel(inst, String(d.text || ''));
      value = true;
    } else if (t === 'badge') {
      if (window.onToolBadge) window.onToolBadge(inst, !!d.on);
      value = true;
    } else if (t === 'ticker') {
      if (window.onToolTicker) window.onToolTicker(inst, String(d.text || ''));
      value = true;
    } else if (t === 'toast') {
      toastMsg(String(d.text || ''));
      value = true;
    } else if (t === 'clipboard') {
      await copyText(String(d.text || ''));
      value = true;
    } else if (t === 'saveas') {
      const r = await api.saveAs({
        text: String(d.text || ''),
        ext: d.ext || '.txt',
        name: d.name || 'serial-capture'
      });
      value = !!(r && r.ok);
    } else if (t === 'fs:read') {
      value = await api.fsRead({ path: d.path, encoding: d.encoding });
    } else if (t === 'fs:write') {
      value = await api.fsWrite({ path: d.path, text: d.text, append: !!d.append, encoding: d.encoding });
    } else if (t === 'fs:list') {
      value = await api.fsList({ dir: d.dir });
    } else if (t === 'fs:stat') {
      value = await api.fsStat({ path: d.path });
    } else if (t === 'open:path') {
      value = await api.openPath(String(d.path || ''));
    } else if (t === 'http') {
      value = await api.httpFetch({
        url: d.url, method: d.method || 'GET',
        headers: d.headers || {}, body: d.body, timeout: d.timeout,
        encoding: d.encoding
      });
    } else if (t === 'notes:list') {
      value = toolNoteList(d.scope === 'all' ? 'all' : 'active');
    } else if (t === 'notes:add') {
      value = toolNotePush(d.text, d.board);
    } else if (t === 'notes:update') {
      value = toolNoteUpdate(String(d.note || ''), d.text);
    } else if (t === 'notify:list') {
      value = await api.notifyList(d.q || {});
    } else if (t === 'notify:read') {
      value = await api.notifyRead({ ids: d.ids || [], all: !!d.all });
    } else if (t === 'notify:clear') {
      value = await api.notifyClear();
    } else if (t === 'exec') {
      const reqId = String(d.reqId || '');
      if (!reqId) throw new Error('exec 需要 reqId');
      execOwner.set(reqId, inst);
      value = await api.execStart({
        reqId, cmd: d.cmd, args: d.args, cwd: d.cwd, env: d.env,
        shell: !!d.shell, encoding: d.encoding,
        // persist：应用退出时不杀这个子进程（常驻内核类工具用）
        persist: !!d.persist
      });
      if (!value || !value.ok) execOwner.delete(reqId);
    } else if (t === 'exec:stdin') {
      value = await api.execStdin({ reqId: String(d.reqId || ''), data: String(d.data || '') });
    } else if (t === 'exec:kill') {
      value = await api.execKill(String(d.reqId || ''));
    } else if (t === 'exec:list') {
      value = await api.execList();
    } else if (t === 'dialog:open') {
      value = await api.dialogOpen({ mode: d.mode, filters: d.filters, defaultPath: d.defaultPath });
    } else if (t === 'env:info') {
      value = await api.envInfo();
    } else if (t === 'key') {
      // 工具页把键盘转上来：全局快捷键（切栏等）在 iframe 里也要生效
      if (window.onToolKey) window.onToolKey(String(d.key || ''));
      value = true;
    } else if (t === 'config') {
      if (window.onToolConfig) window.onToolConfig(inst, d.cfg || {});
      value = true;
    } else if (t === 'serial:start') {
      value = await api.serialStart(inst);
    } else if (t === 'serial:stop') {
      value = await api.serialStop(inst);
    } else if (t === 'serial:cmd') {
      value = await api.serialCmd(inst, String(d.line || ''));
    } else if (t === 'serial:status') {
      value = await api.serialStatus(inst);
    } else if (t === 'serial:append') {
      value = await api.serialAppend(String(d.text || ''));
    } else if (t === 'serial:logInfo') {
      value = await api.serialLogInfo();
    } else if (t === 'serial:logTail') {
      value = await api.serialLogTail(Number(d.bytes) || 0);
    } else if (t === 'serial:logClear') {
      value = await api.serialLogClear();
    } else {
      ok = false;
      value = 'unknown type: ' + t;
    }
  } catch (e) {
    ok = false;
    value = String(e && e.message ? e.message : e);
  }

  if (id !== undefined) toolPost(frame, { ns: 'nanonote:host', type: 'result', id, ok, value });
}

window.addEventListener('message', (e) => {
  const d = e.data;
  if (!d || d.ns !== 'nanonote:tool') return;
  // P0：工具页是本地 file:// 页，它的 origin 就是字符串 'null'。iframe 一旦被导航到
  // 外部 https 页面，e.source 仍然匹配同一个 frame——只查 e.source 会让那个外部页面
  // 照样拿到 fs / exec 能力。这里加来源校验，非本地页来的消息一律不理。
  const org = String(e.origin || '');
  if (org !== 'null' && org !== 'file://') return;
  let from = null;
  toolFrames.forEach((f) => { if (f.contentWindow === e.source) from = f; });
  if (!from) return;
  toolHandle(from, d);
});

/* 滚轮锁定态变了：通知所有工具页，锁了就别再抢滚轮 */
window.nnWheelLock = function (on) {
  toolFrames.forEach(function (f) {
    try { toolPost(f, { ns: 'nanonote:host', type: 'wheelLock', on: !!on }); } catch (e) {}
  });
};

/* 子进程输出：main 推上来，按 reqId 找回发起它的工具再转发。
 * 工具切到后台（frame 还在，只是隐藏）也能继续收，输出不会丢。 */
api.onExec((m) => {
  if (!m || !m.reqId) return;
  const inst = execOwner.get(String(m.reqId));
  if (!inst) return;
  if (m.kind === 'exit' || m.kind === 'error') execOwner.delete(String(m.reqId));
  toolPost(toolOf(inst), {
    ns: 'nanonote:host', type: 'exec:event',
    reqId: m.reqId, kind: m.kind, chunk: m.chunk,
    code: m.code, signal: m.signal, ms: m.ms, message: m.message
  });
});

/* 通知：外部推入后只告诉声明了 events:['notify'] 的工具（通知页），不再广播给所有 iframe */
api.onNotifyPush((it) => {
  toolReg.forEach((r, inst) => {
    const list = (r.caps && r.caps.events) || [];
    if (list.indexOf('notify') < 0) return;
    const f = r.frame;
    if (!f || !toolFrames.has(f)) return;
    toolPost(f, { ns: 'nanonote:host', type: 'notify:push', item: it });
  });
});

api.onSerial((msg) => {
  const inst = msg && typeof msg === 'object' ? String(msg.inst || '') : '';
  const line = msg && typeof msg === 'object' ? String(msg.line || '') : String(msg || '');
  // 切标签只是隐藏 iframe，不销毁，工具页在后台照样能收事件、自己发 label / badge / ticker。
  // 这里只做转发，不再解析 OPENED / DATA 这类串口语义，保持扩展层通用。
  toolPost(toolOf(inst), { ns: 'nanonote:host', type: 'serial:event', line });
});

window.NanoNoteTools = {
  bind: toolBind,
  unbind: toolUnbind,
  forget: toolForget,
  post: toolPost,
  broadcast: toolBroadcast,
  frames: toolFrames,
  registry: toolReg,
  ctxHooks,
  search: (q) => {
    toolReg.forEach((r, inst) => {
      if (r.caps && r.caps.search) toolPost(r.frame, { ns: 'nanonote:host', type: 'search', q });
    });
  },
  drop: (inst, text) => {
    toolPost(toolOf(inst), { ns: 'nanonote:host', type: 'tool:drop', text });
  },
  invokeCtx: (inst, action, text, args) => {
    toolPost(toolOf(inst), {
      ns: 'nanonote:host', type: 'ctx:invoke',
      id: action, text: text == null ? '' : text, args: args || null
    });
  },
  /* 设置页改了工具配置：只推给那个工具，不用广播 */
  pushCfg: (inst, cfg) => {
    toolPost(toolOf(inst), { ns: 'nanonote:host', type: 'toolcfg', cfg: cfg || {} });
  }
};

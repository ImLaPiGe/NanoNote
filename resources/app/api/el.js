'use strict';

/* ==================================================================== *
 *  el 接口 —— 元素级 UI 调试 / 自动化
 *
 *  给外部 agent 用：按选择器读、点、输入，不用懂鼠标坐标、DPI、窗口焦点。
 *
 *    GET  /api/el                 接口清单 + 可调函数白名单
 *    GET  /api/el/state           界面语义快照（当前栏 / 设置面板 / 工具 / 错误数）
 *    GET  /api/el/find?sel=&all=  按选择器查元素（rect / text / value / 可见性）
 *    GET  /api/el/tree?sel=&depth= 结构树，用来发现页面里有什么
 *    GET  /api/el/wait?sel=&until= 等元素出现 / 消失 / 出现文字
 *    GET  /api/el/errors?clear=1  渲染层报错（window.onerror / unhandledrejection / console.error）
 *    GET  /api/el/shot            截图（主进程 capturePage，本文件不处理）
 *    POST /api/el/click           { sel, index, which: left|right|dblclick|press, at, dx, dy }
 *                                 at = center|left|right|top|bottom|topleft|topright，
 *                                 dx/dy 再微调命中点（避开被遮挡的中心）
 *    POST /api/el/input           { sel, value, enter }
 *    POST /api/el/key             { key, ctrl, shift, alt, sel, times }
 *    POST /api/el/wheel           { sel, dy, times, gap }
 *    POST /api/el/call            { fn, args }  白名单里的全局函数
 *    POST /api/el/eval            { code }      任意表达式，兜底用
 *    POST /api/el/do              { steps: [...] } 批量执行，一次往返做完一串
 *
 *  所有动作都派发真实 DOM 事件，等价于用户在目标元素上操作。
 * ==================================================================== */

const EL_FIND_LIMIT = 200;
const EL_LOG_MAX = 80;
const EL_TEXT_MAX = 200;

/* 关窗 / 退出 / 不可逆删数据的元素：默认拒绝，要显式 force:true */
const EL_DANGER = ['#set-quit', '#btn-close', '#btn-min', '#arch-bulk-purge'];

/* /api/el/call 可调的全局函数（渲染层顶层 function，都是 window 属性） */
const EL_FNS = [
  'openSettings', 'closeSettings', 'setSettingsPane',
  'switchBoard', 'addBoard', 'dupBoard', 'removeBoard', 'renderTabs',
  'renderPanel', 'renderList', 'applyFilter', 'updateEmpty',
  'refreshAllTools', 'refreshToolCatalog', 'addToolBoard', 'mountToolFrame',
  'unmountToolFrame', 'renderToolList', 'renderToolSettings',
  'openEditor', 'closeEditor', 'toastMsg', 'undo', 'redo', 'save',
  'addNote', 'deleteCurrent', 'toggleCheck', 'syncKeysUI', 'syncLookUI',
  'renderBoardArchive', 'spResetSearch', 'renderSearchPanel', 'renderApiPage',
  'reloadApp'
];

/* ---------------- 报错缓存：agent 点完之后能直接看这里 ---------------- */
const elLogs = [];

function elRecord(kind, msg, extra) {
  elLogs.push({
    at: Date.now(),
    kind,
    msg: String(msg == null ? '' : msg).slice(0, 600),
    extra: String(extra || '').slice(0, 200)
  });
  if (elLogs.length > EL_LOG_MAX) elLogs.splice(0, elLogs.length - EL_LOG_MAX);
}


window.addEventListener('error', (e) => {
  const t = e && e.target;
  if (t && t !== window && t.tagName) { elRecord('resource', (t.src || t.href || t.tagName) + ' 加载失败'); return; }
  elRecord('error', (e && e.message) || '', e && e.lineno ? (e.filename || '') + ':' + e.lineno : '');
});

window.addEventListener('unhandledrejection', (e) => {
  const r = e && e.reason;
  elRecord('reject', (r && (r.stack || r.message)) || r || '');
});

(function () {
  const raw = console.error;
  console.error = function () {
    try { elRecord('console', Array.prototype.join.call(arguments, ' ')); } catch (e) {}
    try { raw.apply(console, arguments); } catch (e) {}
  };
})();

/* ---------------- 基础工具 ---------------- */

/* 元素是否真的看得见：有尺寸 + 不是 display:none/visibility:hidden/opacity:0 */
function elVisible(el) {
  if (!el || el.nodeType !== 1 || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  const s = getComputedStyle(el);
  if (s.display === 'none' || s.visibility === 'hidden') return false;
  if (Number(s.opacity) === 0) return false;
  return true;
}

/* 稳定选择器路径：id 优先，否则 tag.cls:nth-of-type 往上拼几层 */
function elPath(el) {
  if (!el || el.nodeType !== 1) return '';
  if (el.id) return '#' + el.id;
  const parts = [];
  let cur = el;
  let guard = 0;
  while (cur && cur.nodeType === 1 && cur !== document.body && guard++ < 6) {
    if (cur.id) { parts.unshift('#' + cur.id); break; }
    let seg = String(cur.tagName || '').toLowerCase();
    const cls = (cur.getAttribute('class') || '').split(/\s+/)
      .filter((c) => c && !/^(on|show|sel|active|hover|hidden)$/.test(c))
      .slice(0, 3);
    if (cls.length) seg += '.' + cls.join('.');
    const parent = cur.parentElement;
    if (parent) {
      const same = Array.prototype.filter.call(parent.children, (x) => x.tagName === cur.tagName);
      if (same.length > 1) seg += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')';
    }
    parts.unshift(seg);
    cur = parent;
  }
  return parts.join(' > ');
}

function elFlat(s, max) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > (max || EL_TEXT_MAX) ? t.slice(0, max || EL_TEXT_MAX) + '…' : t;
}

function elMenuItems(box) {
  if (!box) return [];
  const out = [];
  const nodes = box.querySelectorAll('button, .ctx-i, .ctx-item, .mi, [data-act]');
  for (let i = 0; i < nodes.length && out.length < 20; i++) {
    const t = elFlat(nodes[i].textContent, 40);
    if (t && out.indexOf(t) < 0) out.push(t);
  }
  return out;
}

/* 元素摘要：选择器、几何、文本、值、可见性 */
function elInfo(el, index) {
  const r = el.getBoundingClientRect();
  const tag = String(el.tagName || '').toLowerCase();
  const out = {
    tag,
    path: elPath(el),
    visible: elVisible(el),
    rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
  };
  if (index != null) out.index = index;
  if (el.id) out.id = el.id;
  const cls = el.getAttribute('class') || '';
  if (cls) out.cls = cls;
  if (el.dataset) {
    const ds = Object.assign({}, el.dataset);
    if (Object.keys(ds).length) out.data = ds;
  }
  const isField = tag === 'input' || tag === 'textarea' || tag === 'select';
  if (isField) {
    out.value = String(el.value == null ? '' : el.value).slice(0, 500);
    if (el.type) out.type = el.type;
    if (el.type === 'checkbox' || el.type === 'radio') out.checked = !!el.checked;
    if (el.placeholder) out.title = el.placeholder;
  } else {
    const t = elFlat(el.innerText || el.textContent || '', EL_TEXT_MAX);
    if (t) out.text = t;
  }
  if (el.disabled) out.disabled = true;
  const ti = el.getAttribute('title') || el.getAttribute('aria-label');
  if (ti && !out.title) out.title = ti.slice(0, 120);
  const href = el.getAttribute('href');
  if (href) out.href = href;
  return out;
}

/* 把任意值变成可 JSON 的摘要（DOM → elInfo，函数 → 名字，长数组截断） */
function elSafe(v, depth, seen) {
  depth = depth || 0;
  seen = seen || new Set();
  if (v == null) return null;
  const t = typeof v;
  if (t === 'number' || t === 'boolean') return v;
  if (t === 'string') return v.length > 4000 ? v.slice(0, 4000) + '…' : v;
  if (t === 'function') return '[function ' + (v.name || '') + ']';
  if (t === 'symbol' || t === 'bigint') return String(v);
  if (t !== 'object') return String(v);
  if (depth > 4) return '[deep]';
  if (seen.has(v)) return '[circular]';
  try {
    if (v.nodeType === 1) return elInfo(v);
    if (v.nodeType) return { node: v.nodeName, text: elFlat(v.textContent, 100) };
  } catch (e) {}
  seen.add(v);
  let out;
  if (Array.isArray(v)) {
    out = v.slice(0, 200).map((x) => elSafe(x, depth + 1, seen));
    if (v.length > 200) out.push('…共 ' + v.length + ' 项');
  } else if (v instanceof Map) {
    out = {};
    let n = 0;
    v.forEach((val, k) => { if (n++ < 50) out[String(k)] = elSafe(val, depth + 1, seen); });
  } else if (v instanceof Set) {
    out = Array.from(v).slice(0, 50).map((x) => elSafe(x, depth + 1, seen));
  } else {
    out = {};
    let n = 0;
    for (const k in v) {
      if (n++ >= 60) { out['…'] = '字段已截断'; break; }
      try { out[k] = elSafe(v[k], depth + 1, seen); } catch (e) { out[k] = '[unreadable]'; }
    }
  }
  seen.delete(v);
  return out;
}

/* 等两帧 + 可选延时，让同步/异步渲染落定后再取状态 */
function elTick(ms) {
  const wait = Math.max(0, Math.min(3000, Number(ms) || 120));
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, wait)));
  });
}

function elPick(sel) {
  const s = String(sel || '').trim();
  if (!s) return { err: 'need-sel' };
  try { return { nodes: document.querySelectorAll(s) }; }
  catch (e) { return { err: 'bad-selector', detail: String((e && e.message) || e) }; }
}

/* 按 index 取一个可见元素；index 与 querySelectorAll 顺序一致 */
function elOne(sel, index) {
  const p = elPick(sel);
  if (p.err) return { err: p.err, detail: p.detail };
  const i = Math.max(0, Math.floor(Number(index) || 0));
  const el = p.nodes[i];
  if (!el) return { err: 'not-found', count: p.nodes.length, index: i };
  return { el, count: p.nodes.length, index: i };
}

/* ---------------- 各动作 ---------------- */

function elState() {
  const b = boardOf(activeId) || null;
  const paneOn = document.querySelector('.set-nav-i.on');
  const archPaneOn = document.querySelector('.arch-tab.on');
  const vis = (el) => !!(el && elVisible(el));
  return {
    app: {
      title: document.title,
      w: window.innerWidth,
      h: window.innerHeight,
      dpr: window.devicePixelRatio || 1
    },
    board: b ? {
      id: b.id,
      name: b.name,
      isTool: isToolBoard(b),
      toolId: (b.tool && b.tool.id) || ''
    } : null,
    tabs: boards.map((x) => ({ id: x.id, name: x.name, active: x.id === activeId, tool: isToolBoard(x) })),
    notes: {
      count: notes.length,
      checked: notes.filter((n) => n.checked).length,
      selected: noteSel ? noteSel.size : 0
    },
    panels: {
      settings: { open: vis(settingsEl), pane: paneOn ? (paneOn.dataset.pane || '') : '' },
      archive: { open: vis(archEl), pane: archPaneOn ? (archPaneOn.dataset.pane || '') : '' },
      editor: { open: vis(editorEl), noteId: edNote ? String(edNote.id || '') : '' },
      search: { open: vis($('searchpanel')), query: query || '' },
      addmenu: { open: vis(addmenuEl), sub: vis(addsubEl) },
      ctx: { open: vis(ctxEl), sub: vis(ctxSubEl), items: vis(ctxEl) ? elMenuItems(ctxEl) : [] },
      tabctx: { open: vis(tabctxEl), items: vis(tabctxEl) ? elMenuItems(tabctxEl) : [] },
      gmenu: { open: vis($('gmenu')), items: vis($('gmenu')) ? elMenuItems($('gmenu')) : [] },
      toast: vis(toastEl) ? elFlat(toastEl.textContent, 120) : ''
    },
    editing: !!editing,
    tools: {
      catalog: toolCatalog.map((t) => ({ id: t.id, name: t.name || '' })),
      frames: Array.from(toolFramesById.keys())
    },
    errors: elLogs.length
  };
}

function elFind(sel, limit, includeHidden) {
  const p = elPick(sel);
  if (p.err) return { ok: false, error: p.err, detail: p.detail };
  const cap = Math.max(1, Math.min(EL_FIND_LIMIT, Number(limit) || 30));
  const items = [];
  for (let i = 0; i < p.nodes.length && items.length < cap; i++) {
    const el = p.nodes[i];
    if (!includeHidden && !elVisible(el)) continue;
    items.push(elInfo(el, i));
  }
  return {
    ok: true,
    data: { sel, count: p.nodes.length, visible: Array.prototype.filter.call(p.nodes, elVisible).length, shown: items.length, items }
  };
}

function elTree(sel, depth, limit) {
  const s = String(sel || '').trim();
  let root = document.body;
  if (s) {
    const p = elPick(s);
    if (p.err) return { ok: false, error: p.err };
    root = p.nodes[0];
    if (!root) return { ok: false, error: 'not-found' };
  }
  const maxDepth = Math.max(0, Math.min(8, Number(depth) == null ? 3 : Number(depth)));
  let budget = Math.max(10, Math.min(800, Number(limit) || 250));
  const walk = (el, d) => {
    const node = {
      tag: String(el.tagName || '').toLowerCase(),
      path: elPath(el),
      visible: elVisible(el)
    };
    if (el.id) node.id = el.id;
    const cls = el.getAttribute('class') || '';
    if (cls) node.cls = cls;
    const t = elFlat(el.textContent, 60);
    if (t) node.text = t;
    if (d > 0) {
      const kids = [];
      for (const c of Array.prototype.slice.call(el.children)) {
        if (budget-- <= 0) { node.more = true; break; }
        kids.push(walk(c, d - 1));
      }
      if (kids.length) node.children = kids;
    }
    return node;
  };
  return { ok: true, data: walk(root, maxDepth) };
}

/* 可交互元素清单：AI 不必猜选择器，先 map 一次拿到 path 再操作 */
const EL_MAP_SEL = 'button, a[href], input, textarea, select, [role="button"], [contenteditable="true"], .tab, .row, .set-nav-i, [data-act], [data-pane]';

function elMap(sel, limit, all) {
  const s = String(sel || '').trim();
  let root = document.body;
  if (s) {
    const p = elPick(s);
    if (p.err) return { ok: false, error: p.err, sel: s, hint: 'sel 写法无效；省略 sel 可查整页' };
    root = p.nodes[0];
    if (!root) return { ok: false, error: 'not-found', sel: s, hint: '该选择器当前不存在；用 GET /api/el/tree 或 state 定位' };
  }
  const cap = Math.max(1, Math.min(500, Number(limit) || 200));
  const pool = [];
  if (root.nodeType === 1 && root.matches && root.matches(EL_MAP_SEL)) pool.push(root);
  const inner = root.querySelectorAll ? root.querySelectorAll(EL_MAP_SEL) : [];
  for (const el of Array.prototype.slice.call(inner)) {
    if (elVisible(el)) pool.push(el);
    else if (all && el.nodeType === 1) pool.push(el);
  }
  const seen = {};
  const items = [];
  const groups = {};
  let cut = false;
  for (const el of pool) {
    if (items.length >= cap) { cut = true; break; }
    const path = elPath(el);
    if (!path || seen[path]) continue;
    seen[path] = 1;
    const tag = String(el.tagName || '').toLowerCase();
    if (items.length >= cap) { continue; }
    const r = el.getBoundingClientRect();
    const it = {
      path,
      tag,
      rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]
    };
    let t = elFlat(el.textContent, 40);
    if (!t) {
      const alt = el.getAttribute('title') || el.getAttribute('aria-label') ||
        el.getAttribute('data-tip') || el.getAttribute('alt') || '';
      t = elFlat(alt, 40);
    }
    if (t) it.text = t;
    if (el.id) it.id = el.id;
    if (!t && el.id) it.name = el.id.replace(/^(btn|tab|set|arch)-/, '');
    const cls = el.getAttribute('class');
    if (cls) it.cls = elFlat(cls, 40);
    if (!elVisible(el)) it.visible = false;
    else it.visible = true;
    if (el.disabled) it.disabled = true;
    if (tag === 'input' || tag === 'textarea') {
      it.type = el.type || 'text';
      if (el.value) it.value = elFlat(el.value, 30);
      if (el.placeholder) it.placeholder = elFlat(el.placeholder, 30);
    }
    if (EL_DANGER.indexOf(path) >= 0) it.needsForce = true;
    groups[tag] = (groups[tag] || 0) + 1;
    items.push(it);
  }
  const out = {
    ok: true,
    data: {
      kind: 'map',
      sel: s || 'body',
      count: Object.keys(seen).length,
      shown: items.length,
      truncated: cut,
      limit: cap,
      groups,
      items
    }
  };
  if (!items.length && root.nodeType === 1 && root !== document.body && !elVisible(root)) {
    out.data.hint = '容器当前不可见（关着/隐藏）：先点开它再 map，别据此判定元素不存在';
  } else if (!items.length) {
    out.data.hint = '这里没有可交互元素；换更大范围重试，或用 tree 看结构';
  }
  return out;
}

async function elClick(body) {
  const sel = String(body.sel || '');
  const pick = elOne(sel, body.index);
  if (pick.err) return { ok: false, error: pick.err, detail: pick.detail, count: pick.count };
  const el = pick.el;
  if (!elVisible(el) && !body.force) {
    return { ok: false, error: 'not-visible', path: elPath(el), hint: '元素不可见；要强点加 force:true' };
  }
  if (!body.force && EL_DANGER.indexOf(elPath(el)) >= 0) {
    return { ok: false, error: 'needs-force', path: elPath(el), hint: '会退出/关闭窗口或不可逆删数据，加 force:true 才执行' };
  }

  const which = String(body.which || 'left').toLowerCase();
  const r = el.getBoundingClientRect();
  let cx = Math.round(r.left + r.width / 2);
  let cy = Math.round(r.top + r.height / 2);
  const at = String(body.at || '').toLowerCase();
  if (at === 'left') cx = Math.round(r.left + 4);
  else if (at === 'right') cx = Math.round(r.right - 4);
  else if (at === 'top') cy = Math.round(r.top + 4);
  else if (at === 'bottom') cy = Math.round(r.bottom - 4);
  else if (at === 'topleft') { cx = Math.round(r.left + 4); cy = Math.round(r.top + 4); }
  else if (at === 'topright') { cx = Math.round(r.right - 4); cy = Math.round(r.top + 4); }
  if (body.dx != null) cx += Math.round(Number(body.dx) || 0);
  if (body.dy != null) cy += Math.round(Number(body.dy) || 0);
  const base = {
    bubbles: true, cancelable: true, view: window, detail: 1,
    clientX: cx, clientY: cy, screenX: cx, screenY: cy, button: which === 'right' ? 2 : 0
  };

  if (which === 'right') {
    el.dispatchEvent(new MouseEvent('contextmenu', base));
  } else if (which === 'dblclick') {
    el.dispatchEvent(new MouseEvent('click', base));
    el.dispatchEvent(new MouseEvent('dblclick', base));
  } else if (which === 'press') {
    el.dispatchEvent(new MouseEvent('mousedown', base));
    el.dispatchEvent(new MouseEvent('mouseup', base));
    el.dispatchEvent(new MouseEvent('click', base));
  } else {
    el.dispatchEvent(new MouseEvent('click', base));
  }

  await elTick(body.wait);
  return { ok: true, data: { path: elPath(el), which, at: { x: cx, y: cy }, state: elState() } };
}

async function elInput(body) {
  const sel = String(body.sel || '');
  const pick = elOne(sel, body.index);
  if (pick.err) return { ok: false, error: pick.err, count: pick.count };
  const el = pick.el;
  const value = String(body.value == null ? '' : body.value);
  const tag = el.tagName;

  if (body.focus !== false) { try { el.focus(); } catch (e) {} }

  if (tag === 'SELECT') {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  } else if (el.isContentEditable) {
    el.textContent = value;
    el.dispatchEvent(new InputEvent('input', { bubbles: true }));
  } else {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  if (body.enter) {
    const k = { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, view: window };
    el.dispatchEvent(new KeyboardEvent('keydown', k));
    el.dispatchEvent(new KeyboardEvent('keyup', k));
  }

  await elTick(body.wait);
  return { ok: true, data: { path: elPath(el), value: String(el.value == null ? '' : el.value).slice(0, 300), state: elState() } };
}

/* 派发一次/多次滚轮，用来验证「滚轮切页」链路（agent 排障用） */
async function elWheel(body) {
  const p = elPick(body.sel || '#list');
  if (p.err) return { ok: false, error: p.err };
  const target = p.nodes[0] || document.body;
  const dy = Number(body.dy) || 100;
  const times = Math.max(1, Math.min(40, Number(body.times) || 1));
  const gap = Math.max(0, Math.min(500, Number(body.gap) || 0));
  for (let i = 0; i < times; i++) {
    target.dispatchEvent(new WheelEvent('wheel', {
      deltaY: dy, deltaMode: 0, bubbles: true, cancelable: true, view: window
    }));
    if (gap) await elTick(gap);
  }
  await elTick(body.wait);
  return { ok: true, data: { board: activeId, name: (typeof boardOf === 'function' && boardOf(activeId) ? boardOf(activeId).name : ''), state: elState() } };
}
async function elKey(body) {
  const key = String(body.key || '');
  if (!key) return { ok: false, error: 'need-key' };
  let target = document.body;
  if (body.sel) {
    const p = elPick(body.sel);
    if (p.err) return { ok: false, error: p.err };
    if (!p.nodes[0]) return { ok: false, error: 'not-found' };
    target = p.nodes[0];
  }
  const init = {
    key,
    code: String(body.code || key),
    bubbles: true,
    cancelable: true,
    view: window,
    ctrlKey: !!body.ctrl,
    metaKey: !!body.meta,
    shiftKey: !!body.shift,
    altKey: !!body.alt
  };
  const times = Math.max(1, Math.min(20, Number(body.times) || 1));
  for (let i = 0; i < times; i++) {
    target.dispatchEvent(new KeyboardEvent('keydown', init));
    if (key.length === 1) target.dispatchEvent(new KeyboardEvent('keypress', init));
    target.dispatchEvent(new KeyboardEvent('keyup', init));
  }
  await elTick(body.wait);
  return { ok: true, data: { key, times, target: elPath(target), state: elState() } };
}

async function elCall(body) {
  const name = String(body.fn || '');
  if (EL_FNS.indexOf(name) < 0) return { ok: false, error: 'fn-not-allowed', allowed: EL_FNS };
  const fn = window[name];
  if (typeof fn !== 'function') return { ok: false, error: 'fn-missing', name };
  const args = Array.isArray(body.args) ? body.args : [];
  let v;
  try {
    v = fn.apply(null, args);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e), fn: name };
  }
  if (v && typeof v.then === 'function') {
    try {
      // P2：超时以前返回字符串 '__timeout__' 还包着 ok:true，调用方会当成动作做完了。
      // 现在如实返回 ok:false / error:'timeout'。
      let slow = false;
      const r = await Promise.race([
        v,
        new Promise((resolve) => setTimeout(() => { slow = true; resolve(null); }, 4000))
      ]);
      if (slow) {
        return {
          ok: false, error: 'timeout', fn: name,
          hint: '函数 4 秒没返回：可能停在确认框或等待异步流程，先查 state 再决定下一步'
        };
      }
      v = r;
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), fn: name };
    }
  }
  await elTick(body.wait);
  return { ok: true, data: { fn: name, result: elSafe(v), state: elState() } };
}

async function elEval(body) {
  const code = String(body.code == null ? '' : body.code);
  if (!code.trim()) return { ok: false, error: 'need-code' };
  if (code.length > 200000) return { ok: false, error: 'code-too-long' };
  let v;
  try {
    // 间接 eval：在全局作用域执行，能直接摸到 boards / openSettings 这些顶层符号
    v = (0, eval)(code);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  if (v && typeof v.then === 'function') {
    try {
      const raced = await Promise.race([
        v,
        new Promise((resolve) => setTimeout(() => resolve('__timeout__'), 5000))
      ]);
      if (raced === '__timeout__') {
        return { ok: false, error: 'timeout', hint: 'eval 5 秒没返回：改成同步求值，或拆成多次 call' };
      }
      v = raced;
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }
  return { ok: true, data: { result: elSafe(v) } };
}

async function elWait(q) {
  const sel = String(q.sel || '').trim();
  if (!sel) return { ok: false, error: 'need-sel' };
  const until = String(q.until || 'visible').toLowerCase();
  const timeout = Math.max(200, Math.min(30000, Number(q.timeout) || 5000));
  const need = Math.max(1, Number(q.count) || 1);
  const text = String(q.text || '');
  const t0 = Date.now();
  while (Date.now() - t0 <= timeout) {
    let nodes;
    try { nodes = document.querySelectorAll(sel); }
    catch (e) { return { ok: false, error: 'bad-selector' }; }
    const visible = Array.prototype.filter.call(nodes, elVisible);
    let hit = false;
    if (until === 'hidden') hit = visible.length === 0;
    else if (until === 'count') hit = nodes.length >= need;
    else if (until === 'text') hit = visible.some((el) => String(el.textContent || '').indexOf(text) >= 0);
    else hit = visible.length >= need;
    if (hit) {
      return { ok: true, data: { ms: Date.now() - t0, count: nodes.length, visible: visible.length } };
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  return { ok: false, error: 'timeout', detail: { sel, until, timeout } };
}

/* 批量：一次请求做完一串动作，省得 agent 来回跑 */
async function elDo(body) {
  const steps = Array.isArray(body.steps) ? body.steps.slice(0, 50) : [];
  if (!steps.length) return { ok: false, error: 'need-steps' };
  const out = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i] || {};
    const op = String(s.op || '').toLowerCase();
    let r;
    if (op === 'click') r = await elClick(s);
    else if (op === 'input') r = await elInput(s);
    else if (op === 'key') r = await elKey(s);
  else if (op === 'wheel') r = await elWheel(s);
    else if (op === 'call') r = await elCall(s);
    else if (op === 'eval') r = await elEval(s);
    else if (op === 'wait') r = await elWait(s);
    else if (op === 'find') r = elFind(s.sel, s.limit, s.all);
    else if (op === 'state') r = { ok: true, data: elState() };
    else r = { ok: false, error: 'bad-op', op };
    out.push({ step: i, op, result: r });
    if (!r.ok && s.optional !== true) break;
  }
  return { ok: true, data: { steps: out } };
}

/* ---------------- 分发 ---------------- */

/* 给 agent 读的契约：一次 GET /api/el 拿全规则、错误码、可用流程 */
const EL_CONTRACT = {
  audience: 'agent（模型调用方）。人看的中文说明书在同目录 el接口.md，本契约以机器执行为准',
  loop: 'GET state → GET map → POST click/input/call → 用返回里的 state 或 GET wait 断言 → GET errors?clear=1 收尾',
  rules: [
    '只用选择器操作界面；禁止用鼠标坐标、截图估位置、win32 焦点脚本',
    '选择器不要猜：先 GET /map 或 /map?sel=<容器>，返回的 path 直接当 sel 用',
    'click/input/call 的返回里带完整 state，用它判断成败，不要只看 ok:true',
    '异步渲染用 wait:300 参数或 GET /wait?sel=&until=visible 再断言',
    '危险元素（danger 列表：退出/最小化/清空归档）必须 force:true，且执行前先向人确认',
    'eval 只做只读探查；禁止写 data/notes.json、禁止改用户便签内容',
    '收尾调 GET /errors?clear=1，items 非空说明界面报错，要如实上报',
    '端口固定 7719 起；连不上按 7720..7731 递增重试（el.py 已自动做）'
  ],
  errors: {
    'need-sel': '没传 sel，补上选择器',
    'bad-selector': '选择器语法错，改用 map 返回的 path',
    'not-found': '选择器无匹配：先 map/tree 重新定位，或换成容器+index',
    'not-visible': '元素存在但不可见：先点开其父级面板；确实要盲点则 force:true',
    'needs-force': '命中 danger 列表：向人确认后再 force:true',
    'timeout': 'wait 未在超时内满足条件：加 timeout 或先触发渲染再等',
    'fn-not-allowed': 'fn 不在白名单：改用 click/input，或从返回的 allowed 里选',
    'fn-missing': '白名单里有登记但页面没有该函数：换等价 UI 操作',
    'bad-op': 'do 里的 op 不认识：只支持 click/input/key/call/eval/wait/find/state',
    'need-key': '没传 key', 'need-code': 'eval 没传 code', 'need-steps': 'do 没传 steps'
  },
  flows: {
    '看当前在哪': ['GET /api/el/state → data.tabs 里 active:true 的那项就是当前栏'],
    '打开设置并切到工具分类': [
      'POST /api/el/call {"fn":"setSettingsPane","args":["tools"]}',
      '或 POST /api/el/click {"sel":"#btn-settings"} 再 click {"sel":".set-nav-i[data-pane=tools]"}',
      '断言 data.state.panels.settings.pane === "tools"'
    ],
    '点某个便签': ['GET /api/el/map?sel=%23list 拿 path（# 要编码成 %23）', 'POST /api/el/click {"sel":"<path>"}', '断言 state.board.name'],
    '搜索便签': ['POST /api/el/input {"sel":"#search","value":"关键词","enter":true}', '断言 state.notes.count 或 click 后看 #list .row 数量'],
    '顶栏右键菜单': ['POST /api/el/click {"sel":"#top","which":"right","wait":300}', '读 data.state.panels.gmenu.items 取菜单文字'],
    '批量做一串': ['POST /api/el/do {"steps":[{"op":"click","sel":"#btn-settings"},{"op":"state"},{"op":"click","sel":"#btn-settings"}]}'],
    '截图核对外观': ['GET /api/el/shot?save=E:\\path\\shot.png（主进程 capturePage）']
  },
  cli: [
    'E:\\Copy_LAPIGE\\NanoNote\\el.py 是同一套接口的命令行封装，agent 优先用它，减少 JSON 手写',
    'python el.py state | map [sel] | find <sel> | tree [sel] | click <sel> [--right --index N --force --wait ms] | input <sel> <值> [--enter] | key <键> [--ctrl] | call <fn> [args] | eval <expr> | do <json> | wait <sel> [--until] | shot [路径] | errors [--clear]',
    '任何命令加 --json 拿原始结构'
  ],
  anchors: '常用锚点（实测存在，可用但非唯一手段，#list .row 每次刷新会变，优先用 map）：#btn-settings #btn-archive #btn-pin #top #tablist .tab #tab-add #list #search #settings .set-nav-i .arch-tab'
};

async function handleEl(method, seg, q, body) {
  const sub = String((seg && seg[0]) || '').toLowerCase();

  if (!sub) {
    return {
      ok: true,
      data: {
        name: 'el',
        about: '元素级 UI 调试接口：用选择器读/点/输入，不需要鼠标坐标',
        endpoints: [
          'GET  /api/el',
          'GET  /api/el/state',
          'GET  /api/el/find?sel=&limit=&all=',
          'GET  /api/el/tree?sel=&depth=&limit=',
          'GET  /api/el/map?sel=&limit=&all=1   (可交互元素清单，AI 找选择器用)',
          'GET  /api/el/wait?sel=&until=visible|hidden|count|text&text=&count=&timeout=',
          'GET  /api/el/errors?clear=1',
          'GET  /api/el/shot?save=<路径>&full=1',
          'POST /api/el/click   { sel, index, which: left|right|dblclick|press, at, dx, dy, force, wait }',
          'POST /api/el/input   { sel, value, enter, focus, wait }',
          'POST /api/el/key     { key, ctrl, shift, alt, sel, times }',
          'POST /api/el/call    { fn, args }',
          'POST /api/el/eval    { code }',
          'POST /api/el/do      { steps: [{ op, ... }] }'
        ],
        fns: EL_FNS,
        danger: EL_DANGER,
        contract: EL_CONTRACT
      }
    };
  }

  if (sub === 'state' && method === 'GET') return { ok: true, data: elState() };

  if (sub === 'find' && method === 'GET') {
    return elFind(q.get('sel'), q.get('limit'), q.get('all') === '1' || q.get('all') === 'true');
  }

  if (sub === 'tree' && method === 'GET') {
    return elTree(q.get('sel'), q.get('depth'), q.get('limit'));
  }

  if (sub === 'map' && method === 'GET') {
    const a = String(q.get('all') || '');
    return elMap(q.get('sel'), q.get('limit'), a === '1' || a === 'true');
  }

  if (sub === 'wait' && method === 'GET') {
    return elWait({
      sel: q.get('sel'),
      until: q.get('until'),
      text: q.get('text'),
      count: q.get('count'),
      timeout: q.get('timeout')
    });
  }

  if (sub === 'errors' && method === 'GET') {
    const list = elLogs.slice();
    if (q.get('clear') === '1') elLogs.length = 0;
    return { ok: true, data: { count: list.length, items: list } };
  }

  if (sub === 'click' && method === 'POST') return elClick(body);
  if (sub === 'input' && method === 'POST') return elInput(body);
  if (sub === 'key' && method === 'POST') return elKey(body);
  if (sub === 'wheel' && method === 'POST') return elWheel(body);
  if (sub === 'call' && method === 'POST') return elCall(body);
  if (sub === 'eval' && method === 'POST') return elEval(body);
  if (sub === 'do' && method === 'POST') return elDo(body);

  return { ok: false, error: 'not-found', path: '/api/el/' + sub };
}

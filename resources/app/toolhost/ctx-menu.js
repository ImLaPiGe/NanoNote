'use strict';

function refreshCtxMenu() {
  if (!ctxToolsEl) return;
  ctxToolsEl.replaceChildren();
  for (const h of NanoNoteTools.ctxHooks) {
    const btn = document.createElement('button');
    btn.className = 'ctx-item ctx-tool';
    btn.dataset.ctxInst = h.inst;
    btn.dataset.ctxId = h.id;
    if (h.when) btn.dataset.ctxWhen = JSON.stringify(h.when);
    btn.textContent = h.label;
    // hint：右侧那行灰色小字（工具名）。以前收了但没画出来，等于死字段。
    if (h.hint) {
      btn.classList.add('has-hint');
      const s = document.createElement('span');
      s.className = 'ctx-hint';
      s.textContent = h.hint;
      btn.appendChild(s);
    }
    ctxToolsEl.appendChild(btn);
  }
}

/* 工具菜单项适不适合当前这条便签。
 *
 *   when 不写            → 所有便签都显示（老工具不受影响）
 *   when.kind            → 'file' | 'url' | 'cmd' | 'text'（可传数组）
 *   when.ext             → 文件后缀，'py' / ['.py','.pyw']，带不带点都行
 *   when.match           → 正文正则（字符串）
 *   多个条件同时写        → 必须全部满足
 *
 * 不写 when 的老工具会到处出现（比如图片便签上也冒出「用 Python 运行」），
 * 所以新工具一律带上 when。 */
function ctxToolMatch(when, text) {
  if (!when) return true;
  const t = String(text == null ? '' : text).trim();
  const d = typeof detectType === 'function' ? detectType(t) : null;
  const kind = d ? d.id : 'text';

  if (when.kind) {
    const want = Array.isArray(when.kind) ? when.kind : [when.kind];
    if (want.indexOf(kind) < 0) return false;
  }

  if (when.ext) {
    if (kind !== 'file') return false;
    const want = (Array.isArray(when.ext) ? when.ext : [when.ext])
      .map((x) => String(x).toLowerCase().replace(/^\./, ''));
    const got = String(extOf(t) || '').toLowerCase();
    if (!got || want.indexOf(got) < 0) return false;
  }

  if (when.match) {
    try {
      if (!new RegExp(String(when.match), 'i').test(t)) return false;
    } catch (e) {
      return false;
    }
  }

  return true;
}

/* 打开右键菜单时按当前便签重算哪些工具项该出现。
 * 全都不适用就把整个容器藏掉，免得留一段空白。 */
function filterCtxTools(text) {
  if (!ctxToolsEl) return;
  let shown = 0;
  ctxToolsEl.querySelectorAll('.ctx-tool').forEach((btn) => {
    let when = null;
    try { when = btn.dataset.ctxWhen ? JSON.parse(btn.dataset.ctxWhen) : null; } catch (e) { when = null; }
    const ok = ctxToolMatch(when, text);
    btn.style.display = ok ? '' : 'none';
    if (ok) shown++;
  });
  ctxToolsEl.style.display = shown ? '' : 'none';
}

/* ---------- 加号菜单 ---------- */
function closeAddMenu() {
  addmenuEl.classList.remove('show');
  addsubEl.classList.remove('show');
  addOpen = false;
  addSubOpen = false;
}

/* 重扫工具目录。bust=true 时连当前工具页的 iframe 一起重建，
 * 让改过的工具代码立刻生效（串口内核在外部进程里，不受影响）。 */
async function refreshToolCatalog(bust) {
  try { toolCatalog = await api.toolList(); } catch (e) { toolCatalog = []; }
  const out = { n: toolCatalog.length, reloaded: '', missing: '' };
  if (!bust) return out;
  const b = boardOf(activeId);
  if (!isToolBoard(b)) return out;
  const meta = toolCatalog.find((t) => t.id === b.tool.id);
  if (!meta) {
    out.missing = b.name || b.tool.id;
    return out;
  }
  unmountToolFrame(b, true);
  mountToolFrame(b, true);
  out.reloaded = b.name || meta.name || b.tool.id;
  return out;
}

async function openToolCatalog(force) {
  if (force || !toolCatalog.length) {
    try { toolCatalog = await api.toolList(); } catch (e) { toolCatalog = []; }
  }
  addsubEl.replaceChildren();
  if (!toolCatalog.length) {
    const d = document.createElement('div');
    d.className = 'addmi empty';
    d.textContent = '没有已安装工具';
    addsubEl.appendChild(d);
  }
  for (const t of toolCatalog) {
    const btn = document.createElement('button');
    btn.className = 'addmi';
    btn.dataset.toolId = t.id;
    btn.textContent = t.name || t.id;
    addsubEl.appendChild(btn);
  }
  // 装工具目前就是往目录里放，给个直达入口
  const sep = document.createElement('div');
  sep.className = 'addsep';
  addsubEl.appendChild(sep);
  const rfBtn = document.createElement('button');
  rfBtn.className = 'addmi';
  rfBtn.dataset.act = 'refresh';
  rfBtn.textContent = '全局刷新';
  addsubEl.appendChild(rfBtn);
  const dirBtn = document.createElement('button');
  dirBtn.className = 'addmi';
  dirBtn.dataset.act = 'open-dir';
  dirBtn.textContent = '打开工具目录…';
  addsubEl.appendChild(dirBtn);
  const mr = addmenuEl.getBoundingClientRect();
  addsubEl.style.left = Math.min(mr.right + 2, window.innerWidth - (addsubEl.offsetWidth || 120) - 4) + 'px';
  addsubEl.style.top = mr.top + 'px';
  addsubEl.classList.add('show');
  addSubOpen = true;
}

function addToolBoard(toolId) {
  const meta = toolCatalog.find((t) => t.id === toolId);
  if (!meta) return;
  mark('新建工具栏');
  const id = uid();
  const b = {
    id,
    name: meta.name || toolId,
    notes: [],
    tool: { id: toolId, inst: id, cfg: {}, live: false }
  };
  boards.push(b);
  activeId = id;
  notes = b.notes;
  closeAddMenu();
  renderTabs();
  mountToolFrame(b);
  renderList();
  save();
  emit('tool:add', { id, toolId });
}

/* ---------- 事件绑定 ---------- */
$('tab-add').addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.stopPropagation();
  if (addOpen) { closeAddMenu(); addBoard(); return; }
  addOpen = true;
  addmenuEl.classList.add('show');
  const r = $('tab-add').getBoundingClientRect();
  const mw = addmenuEl.offsetWidth || 120;
  addmenuEl.style.left = Math.max(4, Math.min(window.innerWidth - mw - 4, r.left - 4)) + 'px';
  addmenuEl.style.top = (r.bottom + 2) + 'px';
});

addmenuEl.addEventListener('pointerdown', (e) => {
  const mi = e.target.closest('.addmi');
  if (!mi) return;
  e.stopPropagation();
  const kind = mi.dataset.add;
  if (kind === 'board') { closeAddMenu(); addBoard(); }
  else if (kind === 'folder') { closeAddMenu(); pickFolderBoard(); }
  else if (kind === 'tool') {
    if (addSubOpen) closeAddMenu();
    else openToolCatalog();
  }
});

addsubEl.addEventListener('pointerdown', async (e) => {
  const rf = e.target.closest('.addmi[data-act="refresh"]');
  if (rf) {
    e.stopPropagation();
    // 有了热载，这里不再单独重扫目录：直接全局刷新，工具目录跟着重扫一遍
    closeAddMenu();
    try {
      const ok = await api.reloadApp();
      if (!ok) location.reload();
    } catch (err) {
      try { location.reload(); } catch (e2) {}
    }
    return;
  }
  const dir = e.target.closest('.addmi[data-act="open-dir"]');
  if (dir) {
    e.stopPropagation();
    closeAddMenu();
    api.toolRoot().then((p) => { if (p) api.openPath(p); }).catch(() => {});
    return;
  }
  const mi = e.target.closest('.addmi[data-tool-id]');
  if (!mi) return;
  e.stopPropagation();
  addToolBoard(mi.dataset.toolId);
});

window.addEventListener('pointerdown', (e) => {
  if (!addOpen) return;
  if (e.target.closest('#addmenu, #addsub, #tab-add')) return;
  closeAddMenu();
});

ctxToolsEl.addEventListener('click', (e) => {
  const btn = e.target.closest('.ctx-tool');
  if (!btn) return;
  const inst = btn.dataset.ctxInst;
  const action = btn.dataset.ctxId;
  const text = ctxIds.map((id) => { const n = byId(id); return n ? n.text : ''; }).filter(Boolean).join('\n');
  hideCtx();
  NanoNoteTools.invokeCtx(inst, action, text);
});

window.onToolConfig = onToolConfig;
window.onToolRegister = onToolRegister;
window.onToolLabel = onToolLabel;
window.onToolBadge = onToolBadge;
window.onToolTicker = onToolTicker;
window.refreshCtxMenu = refreshCtxMenu;
window.filterCtxTools = filterCtxTools;

/* 工具页转上来的按键：处理「在顶栏标签网格里移动」这类全局键 */
window.onToolKey = function onToolKey(key) {
  const k = String(key || '').toLowerCase();
  if (!k || boards.length <= 1) return;
  let dir = '';
  if (k === keymap.prevBoard) dir = 'left';
  else if (k === keymap.nextBoard) dir = 'right';
  else if (k === keymap.gridUp) dir = 'up';
  else if (k === keymap.gridDown) dir = 'down';
  if (!dir) return;
  if (tabGridMove(dir)) return;
  if (dir === 'up' || dir === 'down') return;   // 到顶 / 到底就不动
  const i = boards.findIndex((b) => b.id === activeId);
  if (i < 0) return;
  const step = dir === 'right' ? 1 : -1;
  switchBoard(boards[(i + step + boards.length) % boards.length].id);
};

'use strict';

const DEFAULT_LOOK = { thumbFit: 'cover', thumbMask: 70, bgMask: 85, bgBlur: 0, tailBdg: 52, tailText: 52, icoStyle: 'badge', icoMask: 55 };
let toolCfgCache = {};

function toolSettingRow(owner, it) {
  const row = document.createElement('div');
  row.className = 'set-row tool-row';

  const label = document.createElement('span');
  label.className = 'set-k';
  label.textContent = it.label;
  row.appendChild(label);

  const saved = toolCfgCache[owner] || {};
  const val = (it.key in saved) ? saved[it.key] : it.def;

  let el;
  if (it.type === 'check') {
    el = document.createElement('input');
    el.type = 'checkbox';
    el.checked = !!val;
  } else if (it.type === 'select') {
    el = document.createElement('select');
    it.options.forEach((o) => {
      const isObj = o && typeof o === 'object';
      const op = document.createElement('option');
      op.value = String(isObj ? o.value : o);
      op.textContent = String(isObj ? (o.label || o.value) : o);
      el.appendChild(op);
    });
    el.value = String(val == null ? '' : val);
  } else {
    el = document.createElement('input');
    el.type = it.type === 'number' ? 'number' : 'text';
    el.value = val == null ? '' : String(val);
  }

  el.addEventListener('change', async () => {
    let v;
    if (it.type === 'check') v = !!el.checked;
    else if (it.type === 'number') v = Number(el.value) || 0;
    else v = el.value;
    toolCfgCache[owner] = Object.assign({}, toolCfgCache[owner] || {}, { [it.key]: v });
    try { await api.cfgSet({ toolCfg: { [owner]: { [it.key]: v } } }); } catch (e) {}
    // 工具可能正开着，立刻把新值推过去，不用等它重新加载
    try { NanoNoteTools.pushCfg(owner, toolCfgCache[owner]); } catch (e) {}
  });

  row.appendChild(el);
  return row;
}

/* 已安装工具清单：以前「工具」分类只有一行「还没有工具声明设置项」，
 * 没工具声明 settings 时整个分类看着就是一片空白。
 * 这里直接列目录扫到的工具（和「新建工具」菜单同一个数据源），
 * 顺带能看出某个工具到底有没有被扫到。 */
async function renderToolList() {
  const box = $('set-tools-list');
  if (!box) return;
  let list = [];
  try { list = await api.toolList(); } catch (e) { list = []; }
  box.replaceChildren();
  if (!list.length) {
    const d = document.createElement('div');
    d.className = 'set-hint';
    d.textContent = '没有扫到工具。工具放在 tools/ 目录下（子目录带 config.json，或单个 .html 文件），放进去会自动热载，不用手动刷新。';
    box.appendChild(d);
    return;
  }
  list.forEach((t) => {
    const row = document.createElement('div');
    row.className = 'set-row tool-row';

    const k = document.createElement('span');
    k.className = 'set-k';
    k.textContent = t.name || t.id;
    row.appendChild(k);

    const id = document.createElement('span');
    id.className = 'tool-id';
    id.textContent = t.single ? '单文件 HTML' : t.id;
    row.appendChild(id);

    const btn = document.createElement('button');
    btn.className = 'ed-act plain tool-open';
    btn.textContent = '打开';
    btn.title = '新建一个「' + (t.name || t.id) + '」工具栏';
    btn.addEventListener('click', () => {
      try { addToolBoard(t.id); closeSettings(); } catch (e) {}
    });
    row.appendChild(btn);

    box.appendChild(row);
  });
}

async function renderToolSettings() {
  const box = $('set-tools');
  const empty = $('set-tools-empty');
  if (!box) return;
  const groups = NanoNoteContrib.settingGroups();
  const has = groups.some((g) => g.items.length);
  if (empty) empty.style.display = has ? 'none' : '';

  // 先挂「加载中」：主进程慢或工具多的时候，别让人对着空白以为没生效
  const loading = document.createElement('div');
  loading.className = 'set-hint';
  loading.textContent = '加载中…';
  box.replaceChildren(loading);
  if (!has) { box.replaceChildren(); return; }

  try {
    const c = await api.cfgGet();
    toolCfgCache = (c && c.toolCfg) || {};
    // 主进程还是旧版本（不认 toolCfg）：改了也存不下去，先说清楚
    if (!c || !('toolCfg' in c)) {
      const warn = document.createElement('div');
      warn.className = 'set-hint';
      warn.style.color = 'var(--danger)';
      warn.textContent = '主进程还是旧版本，这里的改动暂时不会保存 —— 重启一次 NanoNote 即可。';
      box.replaceChildren(warn);
    } else {
      box.replaceChildren();
    }
  } catch (e) {
    toolCfgCache = {};
    box.replaceChildren();
  }

  /* 工具多了以后一屏放不下：顶部一排可横向滑动的工具名（chips），
   * 点一个就滚到对应分组，滚轮 / 触控板横滑也能翻。 */
  if (groups.length > 1) {
    const nav = document.createElement('div');
    nav.className = 'set-tool-chips';
    groups.forEach((g, gi) => {
      const c = document.createElement('button');
      c.className = 'ed-act plain set-tool-chip';
      c.textContent = g.name || g.owner;
      c.addEventListener('click', () => {
        const t = box.querySelector('[data-tool-group="' + gi + '"]');
        if (t && t.scrollIntoView) t.scrollIntoView({ block: 'start', behavior: 'smooth' });
      });
      nav.appendChild(c);
    });
    box.appendChild(nav);
  }

  groups.forEach((g, gi) => {
    const head = document.createElement('div');
    head.className = 'set-label';
    head.style.marginTop = '0.75rem';
    head.dataset.toolGroup = String(gi);
    head.textContent = g.name || g.owner;
    box.appendChild(head);
    g.items.forEach((it) => {
      box.appendChild(toolSettingRow(g.owner, it));
      if (it.hint) {
        const h = document.createElement('div');
        h.className = 'set-hint';
        h.textContent = it.hint;
        box.appendChild(h);
      }
    });
  });
}

function syncLookUI() {
  $('set-thumb-fit').value = look.thumbFit;
  $('set-thumb-mask').value = look.thumbMask;
  $('set-thumb-mask-v').textContent = look.thumbMask + '%';
  $('set-bg-mask').value = look.bgMask;
  $('set-bg-mask-v').textContent = look.bgMask + '%';
  $('set-bg-blur').value = look.bgBlur;
  $('set-bg-blur-v').textContent = look.bgBlur + 'px';
  $('set-ico-mask').value = look.icoMask;
  $('set-ico-mask-v').textContent = look.icoMask + '%';
  $('set-tail-bdg').value = look.tailBdg;
  $('set-tail-bdg-v').textContent = look.tailBdg + 'px';
  $('set-tail-text').value = look.tailText;
  $('set-tail-text-v').textContent = look.tailText + 'px';
}

function setSettingsPane(name) {
  document.querySelectorAll('.set-nav-i').forEach((b) => b.classList.toggle('on', b.dataset.pane === name));
  document.querySelectorAll('.set-pane').forEach((p) => p.classList.toggle('on', p.dataset.pane === name));
  if (name === 'api') refreshApiPane();
  if (name === 'tools') { renderToolList(); renderToolSettings(); }
}

function openSettings(pane) {
  if (editing) endEdit(true);
  setExtsEl.value = saveExts.join(', ');
  syncLookUI();
  syncKeysUI();
  syncTrayUI();
  syncWheelLockUI();
  syncDragTextMaxUI();
  syncAutoStartUI();
  renderToolList();       // 已安装工具清单（异步，不阻塞面板打开）
  renderToolSettings();   // 异步，不阻塞面板打开
  // 每次打开都问一次主进程：启动时那个异步请求可能还没回来，
  // 主进程侧也可能被别处改过（比如以后加托盘菜单里的快捷设置）
  try {
    api.trayHotkey().then((a) => { trayHotkey = a || ''; syncTrayUI(); }).catch(() => {});
  } catch (e) {}
  settingsEl.classList.add('show');
  setSettingsPane(pane || 'general');
}

function closeSettings() {
  settingsEl.classList.remove('show');
  hideAppBg();
}

$('btn-settings').addEventListener('click', () => openSettings());
$('set-close').addEventListener('click', closeSettings);
document.querySelectorAll('.set-nav-i').forEach((b) => {
  b.addEventListener('click', () => setSettingsPane(b.dataset.pane));
});

$('set-save').addEventListener('click', async () => {
  const list = parseExts(setExtsEl.value);
  if (!list.length) { toastMsg('至少保留一个后缀'); return; }
  saveExts = list;
  try { await api.cfgSet({ saveExts: list }); } catch (e) {}
  toastMsg('已保存');
});

$('set-reset').addEventListener('click', async () => {
  setExtsEl.value = DEFAULT_SAVE_EXTS.join(', ');
  keymap = Object.assign({}, DEFAULT_KEYS);
  applyTabRows(1);
  tabWheelSpeed = 6;
  tabWheelLock = false;
  dragTextMax = 200;
  syncTabSpeedUI();
  syncKeysUI();
  try { await api.cfgSet({ keys: keymap, tabRows: 1, tabWheelSpeed: 6, tabWheelLock: false, dragTextMax: 200 }); } catch (e) {}
});

/* 顶栏标签行数：改完立刻生效并落盘（列表会随顶栏高度自动让位） */
const tabRowsSel = $('set-tab-rows');
if (tabRowsSel) {
  tabRowsSel.addEventListener('change', (e) => {
    applyTabRows(Number(e.target.value), true);
    toastMsg('顶栏最多显示 ' + clampTabRows(e.target.value) + ' 行');
  });
}

/* 滚轮切页速度：拖动即时生效，松手落盘 */
const tabSpeedEl = $('set-tab-speed');
if (tabSpeedEl) {
  tabSpeedEl.addEventListener('input', (e) => {
    tabWheelSpeed = clampTabWheelSpeed(e.target.value);
    syncTabSpeedUI();
  });
  tabSpeedEl.addEventListener('change', () => {
    try { api.cfgSet({ tabWheelSpeed }); } catch (err) {}
    toastMsg('切页速度 ' + tabWheelSpeed);
  });
}

/* 全局锁：滚轮不切页。勾上立刻生效，同时落盘。 */
function syncWheelLockUI() {
  const el = $('set-tab-lock');
  if (el) el.checked = !!tabWheelLock;
}
const tabLockEl = $('set-tab-lock');
if (tabLockEl) {
  tabLockEl.addEventListener('change', () => {
    tabWheelLock = !!tabLockEl.checked;
    try { api.cfgSet({ tabWheelLock }); } catch (err) {}
    if (typeof syncTabLockBtn === 'function') syncTabLockBtn();
    toastMsg(tabWheelLock ? '滚轮切页已锁定' : '滚轮切页已恢复');
  });
}

/* 开机自启：读系统当前状态，勾选立刻写注册表 */
const autoStartEl = $('set-autostart');
function syncAutoStartUI() {
  if (!autoStartEl || !api.autostart) return;
  api.autostart().then((r) => {
    if (r && r.ok) autoStartEl.checked = !!r.on;
  }).catch(() => {});
}
if (autoStartEl && api.autostart) {
  autoStartEl.addEventListener('change', async () => {
    const want = !!autoStartEl.checked;
    let r = null;
    try { r = await api.autostart(want); } catch (e) {}
    if (!r || !r.ok) {
      autoStartEl.checked = !want;
      toastMsg('设置开机自启失败');
      return;
    }
    autoStartEl.checked = !!r.on;
    toastMsg(r.on ? '已设为开机自动启动' : '已取消开机自动启动');
  });
}

/* 拖出纯文本阈值：改完立刻生效，失焦落盘 */
function syncDragTextMaxUI() {
  const el = $('set-drag-text-max');
  if (el && String(el.value) !== String(dragTextMax)) el.value = String(dragTextMax);
}
const dragMaxEl = $('set-drag-text-max');
if (dragMaxEl) {
  dragMaxEl.addEventListener('change', () => {
    const n = Math.round(Number(dragMaxEl.value));
    dragTextMax = Number.isFinite(n) ? Math.max(0, Math.min(200000, n)) : 200;
    dragMaxEl.value = String(dragTextMax);
    try { api.cfgSet({ dragTextMax }); } catch (err) {}
    toastMsg(dragTextMax > 0 ? '不超过 ' + dragTextMax + ' 字符时复制文字' : '一律拖出为文件');
  });
}

/* 外观：滑块即时预览，点保存才落盘 */
$('set-thumb-fit').addEventListener('change', (e) => {
  look.thumbFit = e.target.value === 'contain' ? 'contain' : 'cover';
  applyLook();
});
$('set-thumb-mask').addEventListener('input', (e) => {
  look.thumbMask = Number(e.target.value) || 0;
  $('set-thumb-mask-v').textContent = look.thumbMask + '%';
  applyLook();
});
$('set-bg-mask').addEventListener('input', (e) => {
  look.bgMask = Number(e.target.value) || 0;
  $('set-bg-mask-v').textContent = look.bgMask + '%';
  applyLook();
});
$('set-bg-blur').addEventListener('input', (e) => {
  look.bgBlur = Number(e.target.value) || 0;
  $('set-bg-blur-v').textContent = look.bgBlur + 'px';
  applyLook();
});
$('set-ico-mask').addEventListener('input', (e) => {
  look.icoMask = Number(e.target.value) || 0;
  $('set-ico-mask-v').textContent = look.icoMask + '%';
  applyLook();
});
$('set-tail-bdg').addEventListener('input', (e) => {
  look.tailBdg = Number(e.target.value) || 52;
  $('set-tail-bdg-v').textContent = look.tailBdg + 'px';
  applyLook();
});
$('set-tail-text').addEventListener('input', (e) => {
  look.tailText = Number(e.target.value) || 52;
  $('set-tail-text-v').textContent = look.tailText + 'px';
  applyLook();
});
$('set-open-look').addEventListener('click', async () => {
  try { await api.lookOpen(); } catch (e) {}
});
$('set-open-data').addEventListener('click', async () => {
  try {
    const p = await api.dataDir();
    if (p) api.openPath(p);
  } catch (e) {}
});

/* 工具分类里的两个入口：全局刷新 / 直接开目录放工具。
 * 「刷新工具栏」已并入全局刷新——只重扫工具目录的局部刷新不再单独留入口，
 * 热载会自动接管，这里保留的是手动兜底（重载整个渲染层）。 */
const setToolsReload = $('set-tools-reload');
if (setToolsReload) {
  setToolsReload.addEventListener('click', async () => {
    try { if (editing) endEdit(true); } catch (e) {}   // 先提交正在编辑的那条，别被重载吞掉
    try {
      const ok = await api.reloadApp();
      if (!ok) location.reload();
    } catch (e) {
      try { location.reload(); } catch (err) {}
    }
  });
}

/* 主进程文件（main.js / preload.js）被改：热载带不动主进程，只能提示退出重开 */
if (api.onMainChanged) {
  api.onMainChanged(() => { try { toastMsg('主进程文件已改，需退出重开才生效'); } catch (e) {} });
}

const setToolsOpenDir = $('set-tools-opendir');
if (setToolsOpenDir) {
  setToolsOpenDir.addEventListener('click', () => {
    try { api.toolRoot().then((p) => { if (p) api.openPath(p); }).catch(() => {}); } catch (e) {}
  });
}

/* 托盘建不起来时这是唯一的退出路径，所以放在设置里而不是只留托盘菜单。
 * 先提交编辑并落盘，等防抖（120ms）跑完再退，别把最后一次修改丢了。 */
$('set-quit').addEventListener('click', () => {
  if (editing) endEdit(true);
  try { save(); } catch (e) {}
  setTimeout(() => { try { api.quit(); } catch (e) {} }, 240);
});

$('set-look-save').addEventListener('click', async () => {
  try { await api.cfgSet({ look }); } catch (e) {}
  toastMsg('已保存');
});
$('set-look-reset').addEventListener('click', () => {
  // 图标样式是右键单独设的，不归外观滑杆管：恢复默认时保留它
  const keepIco = look.icoStyle;
  look = Object.assign({}, DEFAULT_LOOK, { icoStyle: keepIco });
  syncLookUI();
  applyLook();
});

/* ==================================================================== *
 *  本地接口：路由（主进程把 HTTP 请求转发到这里执行）
 * ==================================================================== */

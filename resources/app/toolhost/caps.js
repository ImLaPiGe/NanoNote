'use strict';

function onToolRegister(inst, caps) {
  if (caps.label) onToolLabel(inst, caps.label);
  if (typeof caps.badge === 'boolean') onToolBadge(inst, caps.badge);
  const b = boards.find((x) => x.tool && x.tool.inst === inst);
  if (b && caps.cfg) {
    b.tool.cfg = Object.assign({}, b.tool.cfg || {}, caps.cfg);
    save();
  }
  // 工具自己的多标签页（caps.tabs）：宿主在工具页顶部画一条 tab 条，
  // 点击只发消息，内容怎么切由工具自己决定。
  if (caps.tabs) onToolTabs(inst, caps.tabs);
  /* 静默后台实例（inst = bg:<工具id>）是这个工具的「常驻代表」：
   * 顶栏按钮 / 菜单 / 右键项都由它注册。用户手动打开的可见实例，在有后台时
   * 一律跳过 —— 否则同一个工具会长出两套一模一样的图标。 */
  if (instIsShadowed(inst)) {
    contribRemove(inst);   // 之前注册过的话也摘掉
    return;
  }
  // 后台实例后挂载时，把同工具可见实例先前注册的那套摘掉，避免并存
  if (String(inst || '').indexOf('bg:') === 0) {
    const tid = toolIdOfInst(inst);
    boards.forEach((b) => {
      if (b.tool && b.tool.id === tid && b.tool.inst && b.tool.inst !== inst) contribRemove(b.tool.inst);
    });
  }
  // 菜单 / 顶栏按钮这两类 UI 贡献走统一的注册表
  contribSet(inst, caps);
}

/* inst → 工具 id。后台实例的 inst 就是 bg:<工具id>。 */
function toolIdOfInst(inst) {
  const s = String(inst || '');
  if (s.indexOf('bg:') === 0) return s.slice(3);
  const b = boards.find((x) => x.tool && x.tool.inst === inst);
  return (b && b.tool && b.tool.id) || '';
}

/* 这个可见实例要不要让位给同工具的后台实例 */
function instIsShadowed(inst) {
  if (String(inst || '').indexOf('bg:') === 0) return false;
  const id = toolIdOfInst(inst);
  return !!(id && toolFramesById.has('bg:' + id));
}

/* 工具注册的标签页： [{ id, label }] */
function onToolTabs(inst, tabs) {
  const list = (Array.isArray(tabs) ? tabs : [])
    .filter((t) => t && t.id)
    .map((t) => ({ id: String(t.id), label: String(t.label || t.id) }));
  toolTabsById.set(inst, list);
  renderToolTabs(inst);
}

/* 在工具 iframe 上方画 tab 条。工具没声明 tabs 就什么都不做，
 * 已经画过的要摘掉并把 iframe 的高度还回去。 */
function renderToolTabs(inst) {
  const list = toolTabsById.get(inst) || [];
  const b = boards.find((x) => x.tool && x.tool.inst === inst);
  if (!b) return;
  const rec = toolFramesById.get(b.id);
  if (!rec) return;
  const frame = rec.frame;
  let bar = frame.__tabsBar;

  if (!list.length) {
    if (bar) { bar.remove(); frame.__tabsBar = null; }
    frame.style.top = '';
    frame.style.height = '';
    return;
  }

  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'tool-tabs';
    frame.parentNode.insertBefore(bar, frame);
    frame.__tabsBar = bar;
  }
  // 工具可能在后台重注册页签（轮询里再喊一次），这时它是隐藏的，条子也得跟着藏
  bar.classList.toggle('off', frame.classList.contains('tool-off'));
  if (!frame.__tabId || !list.some((t) => t.id === frame.__tabId)) {
    // 记住上次选的那页（b.tool.tab），没有就落第一页；
    // 切完顺手把结果推给工具页，避免「栏上高亮 A、内容还停在 B」。
    frame.__tabId = (b.tool.tab && list.some((t) => t.id === b.tool.tab)) ? b.tool.tab : list[0].id;
    try {
      frame.contentWindow.postMessage({ ns: 'nanonote:host', type: 'tab', id: frame.__tabId }, '*');
    } catch (e) {}
  }

  bar.replaceChildren();
  list.forEach((t) => {
    const btn = document.createElement('button');
    btn.className = 'tool-tab' + (frame.__tabId === t.id ? ' on' : '');
    btn.textContent = t.label;
    btn.addEventListener('click', () => {
      frame.__tabId = t.id;
      b.tool.tab = t.id;
      save();
      bar.querySelectorAll('.tool-tab').forEach((x) => x.classList.toggle('on', x === btn));
      try { frame.contentWindow.postMessage({ ns: 'nanonote:host', type: 'tab', id: t.id }, '*'); } catch (e) {}
    });
    bar.appendChild(btn);
  });
  frame.style.top = '30px';
  frame.style.height = 'calc(100% - 30px)';
}

function onToolLabel(inst, text) {
  toolLabelById.set(inst, String(text || ''));
  const b = boards.find((x) => x.tool && x.tool.inst === inst);
  if (!b) return;
  const tab = tablistEl.querySelector('.tab[data-id="' + b.id + '"] .t-name');
  if (tab) tab.textContent = String(text || '');
  save();
}

function onToolBadge(inst, on) {
  const b = boards.find((x) => x.tool && x.tool.inst === inst);
  if (!b) return;
  b.tool.live = !!on;
  const tab = tablistEl.querySelector('.tab[data-id="' + b.id + '"]');
  if (tab) tab.classList.toggle('live', !!on);
  if (b.id === activeId) appEl.classList.toggle('tool-live', !!on);
  save();
}

function onToolConfig(inst, cfg) {
  const b = boards.find((x) => x.tool && x.tool.inst === inst);
  if (!b) return;
  b.tool.cfg = Object.assign({}, b.tool.cfg || {}, cfg);
  save();
}

/* 快照 / 撤销后灯可能过期：以内核实际运行状态重新对齐所有工具栏 */
async function syncToolLive() {
  for (const b of boards) {
    if (!isToolBoard(b)) continue;
    const inst = toolInstOf(b.id);
    if (!inst) continue;
    let running = false;
    try {
      const st = await api.serialStatus(inst);
      running = !!(st && st.running);
    } catch (e) {}
    b.tool.live = running;
  }
  refreshToolTabs();
  save();
}

function refreshToolTabs() {
  for (const b of boards) {
    if (!isToolBoard(b)) continue;
    const tab = tablistEl.querySelector('.tab[data-id="' + b.id + '"]');
    if (!tab) continue;
    const inst = toolInstOf(b.id);
    const label = toolLabelById.get(inst);
    if (label) {
      const name = tab.querySelector('.t-name');
      if (name) name.textContent = label;
    }
    tab.classList.toggle('live', !!b.tool.live);
  }
  appEl.classList.toggle('tool-live', currentIsTool() && !!boardOf(activeId).tool.live);
}

/* ---------- 底部信息条 ---------- */
function onToolTicker(inst, text) {
  if (currentIsTool()) return;
  const label = toolLabelById.get(inst) || '';
  const name = /^COM\s*\d+$/i.test(label) ? label.replace(/\s+/g, '') : (label || 'COM');
  tickerEl.textContent = name + ': ' + shortTicker(decodeHexText(text));
  tickerEl.classList.add('show');
  clearTimeout(tickerTimer);
  tickerTimer = setTimeout(() => tickerEl.classList.remove('show'), 2600);
}

function decodeHexText(s) {
  const parts = String(s || '').trim().split(/\s+/).filter((x) => /^[0-9a-fA-F]{2}$/.test(x));
  if (!parts.length) return String(s || '');
  try {
    const bytes = new Uint8Array(parts.map((h) => parseInt(h, 16)));
    const text = new TextDecoder('utf-8').decode(bytes);
    if (text && /[\x20-\x7e\u4e00-\u9fff]/.test(text)) return text;
  } catch (e) {}
  return parts.join(' ');
}

function shortTicker(s) {
  const t = String(s || '').trim();
  return t.length > 90 ? t.slice(0, 90) + '…' : t;
}

/* ---------- 右键菜单注入 ---------- */

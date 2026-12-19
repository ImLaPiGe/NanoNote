
/* ---------------- 便签栏交互 ---------------- */
'use strict';

/* 单击 = 切栏；Ctrl（⌘）点 = 单条加减；Shift 拖 = 在标签上框选。
 * 带修饰键的点击只动选中集、不切栏 —— 边选边跳页会选不准。 */
tablistEl.addEventListener('click', (e) => {
  if (suppressTabClick) { suppressTabClick = false; return; }
  const tab = e.target.closest('.tab');
  if (!tab || !tab.dataset.id) { clearTabSel(); return; }   // 点标签栏空白 = 取消多选
  const id = tab.dataset.id;
  if (e.ctrlKey || e.metaKey) { toggleTabSel(id); return; }
  clearTabSel();
  switchBoard(id);
});

/* 标签页右键：复制 / 删除。删除只能从这里走，标签上没有 × 按钮。
 * 右键落在多选集里的某一栏上时，整组一起处理。 */
tabctxEl.addEventListener('click', (e) => {
  const btn = e.target.closest('.ctx-item');
  if (!btn) return;
  const act = btn.dataset.tabact;
  const ids = (tabctxEl.dataset.ids || tabctxEl.dataset.id || '')
    .split(',').filter((x) => !!boardOf(x));
  hideTabCtx();
  if (!ids.length) return;
  if (act === 'dup') {
    if (ids.length === 1) dupBoard(ids[0]);
    else tabMenuAct('dup', ids);
  } else if (act === 'merge') {
    tabMenuAct('merge', ids);
  } else if (act === 'ainame') {
    const one = boardOf(ids[0]);
    if (one && typeof aiNameBoard === 'function') aiNameBoard(one);
  } else if (act === 'del') {
    if (ids.length === 1) removeBoard(ids[0]);
    else tabMenuAct('del', ids);
  }
});

function showTabCtx(id, x, y) {
  const b = boardOf(id);
  if (!b) return;
  // 右键点在选中的那一栏上：目标是整组；点在别处：只对这一栏
  const group = (tabSel.size > 1 && tabSel.has(id))
    ? boards.map((x) => x.id).filter((x) => tabSel.has(x))
    : [id];
  const multi = group.length > 1;
  const tool = isToolBoard(b);
  const allTool = multi && group.every((x) => { const o = boardOf(x); return o && isToolBoard(o); });
  tabctxEl.dataset.id = id;
  tabctxEl.dataset.ids = group.join(',');
  // 工具栏只能移除，复制没有意义（会多起一个内核）
  const dup = tabctxEl.querySelector('[data-tabact="dup"]');
  const merge = tabctxEl.querySelector('[data-tabact="merge"]');
  const del = tabctxEl.querySelector('[data-tabact="del"]');
  if (dup) dup.style.display = (tool || allTool) ? 'none' : '';
  // 「复制为新便签栏」只在多选时有意义：单栏就是「复制便签页」
  if (merge) {
    merge.style.display = (multi && !allTool) ? '' : 'none';
    merge.textContent = '复制为新便签栏' + (multi ? '（' + group.length + ' 栏）' : '');
  }
  if (del) {
    del.textContent = (tool ? '移除工具栏' : '删除便签页') + (multi ? '（' + group.length + ' 栏）' : '');
  }
  hideCtx();
  tabctxEl.classList.add('show');
  const r = tabctxEl.getBoundingClientRect();
  tabctxEl.style.left = Math.max(4, Math.min(x, window.innerWidth - r.width - 6)) + 'px';
  tabctxEl.style.top = Math.max(4, Math.min(y, window.innerHeight - r.height - 6)) + 'px';
}

function hideTabCtx() {
  tabctxEl.classList.remove('show');
}

/* ---------------- 标签栏拖动排序（同样用 transform 跟手） ---------------- */
let dragTab = null;
let tabRaf = 0;
let tabPointerX = 0;
let tabPointerY = 0;

/* 量出每个标签的二维位置：row 是按视觉 top 分出来的行号（多行网格才有意义） */
function tabGeo() {
  const c = tablistEl.getBoundingClientRect();
  const arr = Array.from(tablistEl.querySelectorAll('.tab')).map((el) => {
    const r = el.getBoundingClientRect();
    return {
      el, id: el.dataset.id, row: 0,
      left: r.left - c.left, top: r.top - c.top,
      w: r.width, h: r.height, vTop: r.top, vLeft: r.left
    };
  });
  const tops = [];
  arr.forEach((g) => {
    let i = tops.findIndex((y) => Math.abs(y - g.vTop) < 2);
    if (i < 0) { tops.push(g.vTop); i = tops.length - 1; }
    g.row = i;
  });
  return arr;
}

function paintTabDrag() {
  tabRaf = 0;
  const d = dragTab;
  if (!d) return;
  const base = d.geo[d.from];
  const dx = tabPointerX - d.start;
  const dy = tabPointerY - d.startY;
  d.el.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';

  // 指针纵向落到哪一行，就以哪一行为目标行（行高按标签高度算）
  const geo = d.geo;
  const rowIds = [];
  geo.forEach((g) => { if (rowIds.indexOf(g.row) < 0) rowIds.push(g.row); });
  rowIds.sort((a, b) => a - b);
  const pointerTop = tabPointerY - d.listTop;
  let targetRow = rowIds[0];
  rowIds.forEach((r) => {
    const rowEls = geo.filter((g) => g.row === r);
    const top = Math.min.apply(null, rowEls.map((g) => g.top));
    if (pointerTop >= top - base.h / 2) targetRow = r;
  });

  // 目标列：目标行里有多少个标签的中心在拖动标签中心左侧
  const centerX = base.vLeft + base.w / 2 + dx;
  const others = [];
  geo.forEach((g, i) => { if (i !== d.from) others.push(g); });
  let to = 0;
  others.forEach((g) => {
    if (g.row < targetRow) to++;
    else if (g.row === targetRow && g.vLeft + g.w / 2 < centerX) to++;
  });

  if (to === d.to && targetRow === d.row) return;
  d.to = to;
  d.row = targetRow;

  // 只在目标行和原行相同时做让位滑动，跨行落手后由重渲染负责
  if (targetRow !== base.row) {
    d.geo.forEach((g) => { if (g.el !== d.el) g.el.style.transform = ''; });
    return;
  }
  d.geo.forEach((g) => {
    if (g.el === d.el) return;
    let shift = 0;
    if (d.to < d.from && g.row === base.row) {
      const idxInRow = others.filter((o) => o.row === base.row).indexOf(g);
      const toIdxInRow = d.to - others.filter((o) => o.row < base.row).length;
      if (idxInRow >= toIdxInRow) shift = base.w;
    } else if (d.to > d.from && g.row === base.row) {
      const idxInRow = others.filter((o) => o.row === base.row).indexOf(g);
      const fromIdxInRow = d.from - geo.filter((o) => o.row < base.row).length;
      const toIdxInRow = d.to - others.filter((o) => o.row < base.row).length;
      if (idxInRow >= fromIdxInRow && idxInRow < toIdxInRow) shift = -base.w;
    }
    g.el.style.transform = shift ? 'translateX(' + shift + 'px)' : '';
  });
}

tablistEl.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  const tab = e.target.closest('.tab');
  if (!tab || !tab.dataset.id) return;
  // 标签本体的普通拖动 = 排序。Shift / 空白处那两种手势交给 #tabs 上的监听，
  // 这里直接放行，别抢同一个 mousedown。
  if (e.shiftKey) return;
  if (e.ctrlKey || e.metaKey) return;

  const x0 = e.clientX, y0 = e.clientY;
  let on = false;

  const move = (ev) => {
    if (!on) {
      if (Math.abs(ev.clientX - x0) < 5 && Math.abs(ev.clientY - y0) < 5) return;
      on = true;
      const geo = tabGeo();
      const from = geo.findIndex((g) => g.el === tab);
      if (from < 0) return;
      dragTab = { el: tab, geo, from, to: from, row: geo[from].row, start: ev.clientX, startY: ev.clientY, listTop: tablistEl.getBoundingClientRect().top, snap: snapState() };
      tab.classList.add('dragging');
      geo.forEach((g) => { if (g.el !== tab) g.el.classList.add('shift'); });
      suppressTabClick = true;
    }
    if (!dragTab) return;
    tabPointerX = ev.clientX;
    tabPointerY = ev.clientY;
    if (!tabRaf) tabRaf = requestAnimationFrame(paintTabDrag);
  };

  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    if (!dragTab) return;
    const d = dragTab;
    dragTab = null;
    if (tabRaf) { cancelAnimationFrame(tabRaf); tabRaf = 0; }
    d.el.classList.remove('dragging');
    d.el.style.transform = '';
    d.geo.forEach((g) => { g.el.classList.remove('shift'); g.el.style.transform = ''; });
    setTimeout(() => { suppressTabClick = false; }, 40);
    if (d.to === d.from) return;
    pushSnapshot('调整标签顺序', d.snap);
    const ids = boards.map((b) => b.id);
    const [moved] = ids.splice(d.from, 1);
    ids.splice(d.to, 0, moved);
    boards.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    renderTabs();
    save();
  };

  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
});


tablistEl.addEventListener('dblclick', (e) => {
  if (e.shiftKey || e.ctrlKey || e.metaKey) return;   // 多选手势里的双击不重命名
  const tab = e.target.closest('.tab');
  if (!tab) return;
  // 双击标签 = 重命名，不是最小化。#top 上也挂了 dblclick→最小化，
  // 不拦住的话事件会冒泡过去，点一下标签名窗口就缩了。
  e.stopPropagation();
  const b = boardOf(tab.dataset.id);
  if (!b) return;
  const nameEl = tab.querySelector('.t-name');
  const input = document.createElement('input');
  input.value = b.name;
  nameEl.replaceWith(input);
  input.focus();
  input.setSelectionRange(0, input.value.length);
  let finished = false;
  const done = (ok) => {
    if (finished) return;
    finished = true;
    window.removeEventListener('mousedown', outside, true);
    const v = ok ? input.value.trim() : '';
    if (v && v !== b.name) { mark('重命名便签栏'); b.name = v; }
    // 只换回文本节点，不重建整条标签栏：否则会把正在点击的目标删掉，
    // 导致那一次点击被吞，用户得点两次
    const span = document.createElement('span');
    span.className = 't-name';
    span.textContent = b.name;
    input.replaceWith(span);
    save();
  };
  // 列表空白的 mousedown 会 preventDefault，焦点不会转移、blur 不触发。
  // 捕获阶段先处理一次外部点击，单击即可退出保存。
  function outside(ev) {
    if (ev.target !== input) done(true);
  }
  window.addEventListener('mousedown', outside, true);

  input.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter') { ev.preventDefault(); done(true); }
    else if (ev.key === 'Escape') { ev.preventDefault(); done(false); }
  });
  input.addEventListener('blur', () => done(true));
});


/* ==================================================================== *
 *  标签多选：Shift 拖框选（顶栏任意位置都算）、Ctrl（⌘）点加减，
 *  标签栏空白处按住鼠标也直接框选；选中后栏下浮出多选菜单
 *  · 选中不等于切栏：带修饰键的点击不挪当前栏
 *  · 菜单和整组右键共用一个出口，动作按整组做：复制 / 删除（整栏归档）
 * ==================================================================== */
let tabSel = new Set();   // 选中的便签栏 id

function tabEls() { return Array.from(tablistEl.querySelectorAll('.tab')); }

/* 只改 class，不重建标签：重建会打断拖拽，也会让指示灯闪一下 */
function paintTabSel() {
  const live = new Set(boards.map((b) => b.id));
  for (const id of Array.from(tabSel)) if (!live.has(id)) tabSel.delete(id);
  tabEls().forEach((el) => el.classList.toggle('sel', tabSel.has(el.dataset.id)));
  syncTabMenu();
}

function clearTabSel() {
  if (!tabSel.size) return;
  tabSel.clear();
  paintTabSel();
}

function toggleTabSel(id) {
  if (!id || !boardOf(id)) return;
  if (tabSel.has(id)) tabSel.delete(id);
  else tabSel.add(id);
  paintTabSel();
}

/* ---------------- Shift 框选 ---------------- */
let tabMarqueeEl = null;

function tabMarqueeBox() {
  if (tabMarqueeEl) return tabMarqueeEl;
  const el = document.createElement('div');
  el.id = 'tabmarquee';
  document.body.appendChild(el);
  tabMarqueeEl = el;
  return el;
}

/* 按住 Shift 在标签栏上拉一个框，框到哪栏算哪栏。
 * 用视口坐标比标签的 getBoundingClientRect，多行网格也是同一套算法。 */
function startTabMarquee(e) {
  const box = tabMarqueeBox();
  const x0 = e.clientX;
  const y0 = e.clientY;
  const base = (e.ctrlKey || e.metaKey) ? new Set(tabSel) : new Set();  // Ctrl+Shift 是往已有选中里加
  const hit = e.target.closest('.tab');
  const hitId = (hit && hit.dataset.id) ? hit.dataset.id : '';
  let dragging = false;

  e.preventDefault();
  if (window.getSelection) window.getSelection().removeAllRanges();

  function move(ev) {
    const x = ev.clientX;
    const y = ev.clientY;
    if (!dragging) {
      // 动够 3px 才算框，免得手抖把一次点击变成 0 面积的框
      if (Math.abs(x - x0) < 3 && Math.abs(y - y0) < 3) return;
      dragging = true;
      box.style.display = 'block';
    }
    const left = Math.min(x, x0);
    const top = Math.min(y, y0);
    const w = Math.abs(x - x0);
    const h = Math.abs(y - y0);
    box.style.left = left + 'px';
    box.style.top = top + 'px';
    box.style.width = w + 'px';
    box.style.height = h + 'px';

    const right = left + w;
    const bottom = top + h;
    const next = new Set(base);
    tabEls().forEach((el) => {
      const b = el.getBoundingClientRect();
      // 只碰到一角也算选中，和列表框选一路手感
      if (b.left < right && b.right > left && b.top < bottom && b.bottom > top) next.add(el.dataset.id);
    });
    tabSel = next;
    paintTabSel();
  }

  function up() {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    box.style.display = 'none';
    // 松手后必定跟一个 click，别让它把选中清掉、或者顺手切了栏
    suppressTabClick = true;
    setTimeout(() => { suppressTabClick = false; }, 40);
    if (dragging) return;
    // 没拖动就是一次点击
    if (hitId && boardOf(hitId)) {
      // Shift 点一下 = 把这一栏加进选中
      tabSel.add(hitId);
      paintTabSel();
    } else if (!base.size) {
      // 空白处按一下 = 取消选择（这一下本来会被吞掉，自己补上）
      clearTabSel();
    }
  }

  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

/* 标签栏上这两种手势都归框选：
 *  · 按住 Shift（在任意标签上、或空白处）
 *  · 不按修饰键、落在没有标签的空白处（含 #tabs 的内边距）
 * 标签本体不按 Shift 的拖动仍然是排序，由 #tablist 上的监听处理。 */
{
  const nav = tabsNavEl();
  if (nav) {
    nav.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('.tab-add, button')) return;
      const tab = e.target.closest('.tab');
      if (tab && tab.dataset.id && !e.shiftKey) return;
      startTabMarquee(e);
    });
  }
  // 品牌行（顶栏空白）按住 Shift 也走框选：不然这里会去拖窗口，和框选抢同一个手势
  const bar = $('bar');
  if (bar) {
    bar.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !e.shiftKey) return;
      if (e.target.closest('button, input, textarea')) return;
      startTabMarquee(e);
    });
  }
}

let tabMenuEl = null;

/* 多选菜单：第一次选中才建 DOM，index.html 不用动 */
function tabMenuBuild() {
  if (tabMenuEl) return tabMenuEl;
  const el = document.createElement('div');
  el.id = 'tabmenu';
  el.innerHTML =
    '<span class="tabmenu-n"></span>' +
    '<button class="tabmenu-btn" data-tabsel="dup">复制</button>' +
    '<button class="tabmenu-btn danger" data-tabsel="del">删除</button>' +
    '<button class="tabmenu-x" data-tabsel="clear" title="取消选择">' +
      '<svg viewBox="0 0 12 12"><path d="M3.2 3.2l5.6 5.6M8.8 3.2L3.2 8.8"/></svg>' +
    '</button>';
  // 菜单里的按下不往下走，免得把手势当成点在别处
  el.addEventListener('mousedown', (e) => e.stopPropagation());
  el.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tabsel]');
    if (!btn) return;
    e.preventDefault();
    if (btn.dataset.tabsel === 'clear') clearTabSel();
    else tabMenuAct(btn.dataset.tabsel, []);
  });
  document.body.appendChild(el);
  tabMenuEl = el;
  return el;
}

/* 贴着标签栏下沿、右对齐：标签有几行就跟着落到第几行下面 */
function tabMenuPlace() {
  if (!tabMenuEl || !tabMenuEl.classList.contains('show')) return;
  const r = tabsNavEl().getBoundingClientRect();
  const w = tabMenuEl.offsetWidth;
  const h = tabMenuEl.offsetHeight;
  const left = Math.max(6, Math.min(r.right - w, window.innerWidth - w - 6));
  let top = r.bottom + 4;
  if (top + h > window.innerHeight - 6) top = Math.max(6, r.top - h - 4);
  tabMenuEl.style.left = Math.round(left) + 'px';
  tabMenuEl.style.top = Math.round(top) + 'px';
}

function syncTabMenu() {
  const el = tabMenuBuild();
  const n = tabSel.size;
  el.classList.toggle('show', n > 0);
  if (!n) return;
  el.querySelector('.tabmenu-n').textContent = '已选 ' + n + ' 栏';
  const allTool = Array.from(tabSel).every((id) => { const b = boardOf(id); return !b || isToolBoard(b); });
  el.querySelector('[data-tabsel="dup"]').style.display = allTool ? 'none' : '';
  tabMenuPlace();
}

/* 整组动作的唯一出口：ids 为空就用当前选中集 */
function tabMenuAct(act, ids) {
  const list = (ids && ids.length ? ids : boards.map((b) => b.id).filter((id) => tabSel.has(id)))
    .filter((id) => !!boardOf(id));
  if (!list.length) return;
  if (act === 'dup') {
    const copyable = list.filter((id) => !isToolBoard(boardOf(id)));
    if (!copyable.length) { toastMsg('工具栏不能复制'); return; }
    copyable.forEach((id) => dupBoard(id));
    toastMsg('已复制 ' + copyable.length + ' 栏');
  } else if (act === 'merge') {
    const copyable = list.filter((id) => !isToolBoard(boardOf(id)));
    if (!copyable.length) { toastMsg('工具栏不能复制'); return; }
    if (copyable.length < 2) return;
    mergeBoardsToNew(copyable);
  } else if (act === 'del') {
    let del = list;
    let kept = false;
    if (del.length >= boards.length) {
      // 全选时留当前栏，不然连落脚的地方都没有
      del = del.filter((id) => id !== activeId);
      kept = true;
    }
    if (!del.length) return;
    // 一次快照、一次提示：removeBoard 的记账在批量里关掉，撤销一步回到整组
    mark('删除便签页');
    let n = 0;
    for (const id of del) {
      if (boards.length <= 1) break;
      removeBoard(id, true);
      n++;
    }
    if (n) toastMsg('已归档 ' + n + ' 栏' + (kept ? '，当前栏留着' : ''));
  }
  clearTabSel();
}

window.addEventListener('resize', () => tabMenuPlace());

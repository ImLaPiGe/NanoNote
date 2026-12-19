'use strict';

function spMove(step) {
  if (!spFlat.length) return;
  if (spSel < 0) spSel = step > 0 ? 0 : spFlat.length - 1;
  else spSel += step;
  if (spSel < 0) spSel = spFlat.length - 1;
  if (spSel >= spFlat.length) spSel = 0;
  spPaintSel();
}

function spCycleGroup(dir) {
  const keys = spChipKeys.length ? spChipKeys : ['all'];
  let i = keys.indexOf(spGroupKey);
  if (i < 0) i = 0;
  i = (i + (dir > 0 ? 1 : -1) + keys.length) % keys.length;
  spGroupKey = keys[i];
  spSel = 0;
  spPaint();
  spPaintSel();
}

/* 返回 true 表示这次按键被面板吃掉了 */
function spHandleKey(e) {
  const key = e.key;
  if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Enter' && key !== 'Tab') return false;
  if (!spIsOpen()) {
    // 面板没开（比如刚清空又按了下箭头）：先按当前输入重算一次
    if (!String(searchEl.value || '').trim()) return false;
    renderSearchPanel(searchEl.value);
    if (!spIsOpen()) return false;
  }
  if (key === 'ArrowDown') { spMove(1); return true; }
  if (key === 'ArrowUp') { spMove(-1); return true; }
  if (key === 'Tab') { spCycleGroup(e.shiftKey ? -1 : 1); return true; }
  const h = spFlat[spSel >= 0 ? spSel : 0];
  if (!h) return false;
  openHit(h);
  return true;
}

/* ==================================================================== *
 *  跳转与定位
 * ==================================================================== */
function spResetSearch() {
  if (searchEl.value) searchEl.value = '';
  applyFilter();
}

/* 打开归档面板并定位到某一行（sel 传 .arow / .barow） */
function spOpenArch(paneName, sel, id) {
  pane = paneName;
  document.querySelectorAll('.arch-tab').forEach((x) => {
    x.classList.toggle('on', x.dataset.pane === paneName);
  });
  if (typeof renderPanel === 'function') renderPanel();   // editor.js 的归档渲染
  archEl.classList.add('show');
  const row = archListEl.querySelector(sel + '[data-id="' + String(id).replace(/"/g, '\\"') + '"]');
  if (row) {
    if (row.scrollIntoView) row.scrollIntoView({ block: 'center' });
    spFlash(row);
  }
}

/**
 * 打开一条命中：跨栏切换 / 归档定位 / 行闪烁。
 * @param {object} h searchAll() 返回的命中对象
 */
function openHit(h) {
  if (!h) return;
  spResetSearch();

  if (h.type === 'note') {
    if (h.boardId && h.boardId !== activeId && typeof switchBoard === 'function') switchBoard(h.boardId);
    const n = (typeof byId === 'function') ? byId(h.id) : null;
    if (n && n.row) {
      n.hidden = false;
      if (n.row.scrollIntoView) n.row.scrollIntoView({ block: 'center' });
      spFlash(n.row);
    }
    return;
  }
  if (h.type === 'boardName') {
    if (h.boardId && h.boardId !== activeId && typeof switchBoard === 'function') switchBoard(h.boardId);
    return;
  }
  // 工具名命中：直接新建该工具栏（和「新建工具」菜单一致）
  if (h.type === 'tool') {
    try { if (typeof addToolBoard === 'function') addToolBoard(h.id); } catch (e) {}
    return;
  }
  if (h.type === 'archive') { spOpenArch('archive', '.arow', h.id); return; }
  if (h.type === 'trash') { spOpenArch('trash', '.arow', h.id); return; }
  if (h.type === 'barchNote' || h.type === 'barch') { spOpenArch('archive', '.barow', h.boardId); }
}

/* ==================================================================== *
 *  输入（60ms 防抖，时长可在设置页调）
 * ==================================================================== */
function spInput() {
  clearTimeout(spTimer);
  const d = Math.max(0, Math.min(500, Number(spCfg.debounce) || 0));
  if (!d) { applyFilter(); return; }
  spTimer = setTimeout(() => { spTimer = 0; applyFilter(); }, d);
}

/* ==================================================================== *
 *  配置：读 / 存 / 设置页联动
 * ==================================================================== */

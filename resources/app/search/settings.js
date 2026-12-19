'use strict';

/* ==================================================================== *
 *  底栏全库搜索 —— 检索层 + 结果面板 + 跳转定位
 *
 *  设计要点（都是硬约束，改之前先看清楚）：
 *  1. 面板状态完全独立：spQuery / spHits / spFlat / spSel / spGroupKey。
 *     **绝不写全局 query** —— query 驱动当前栏内联过滤、行内高亮、
 *     工具广播和空态判断，被污染会连锁错乱。
 *  2. 只是「视图叠加」：applyFilter() 里原有的隐藏过滤、renderList()、
 *     NanoNoteTools.search(q) 全都不动，面板只额外读一遍 searchEl.value。
 *  3. 顶层标识符统一 sp 前缀，避免和 events.js 的 query / searchEl /
 *     clearBtn 这些全局撞名（classic script 共享同一个全局作用域）。
 *  4. 只对外露三个入口：searchAll / renderSearchPanel / openHit。
 *     其余一律 sp 前缀，宿主别的地方不要直接调。
 * ==================================================================== */

/* ---------------- 默认配置（与 main.js 的 DEFAULT_SEARCH_CFG 对齐） ---------------- */
const SP_DEFAULT_CFG = {
  includeArchive: true,    // 归档 / 垃圾站 / 栏归档
  includeBoardName: true,  // 便签栏名称
  includeMeta: true,       // note.meta 里的附属信息
  max: 200,                // 面板最多渲染条数
  debounce: 60             // 输入防抖（毫秒）
};

let spCfg = Object.assign({}, SP_DEFAULT_CFG);
function spClampCfg(v) {
  const o = Object.assign({}, SP_DEFAULT_CFG);
  if (!v || typeof v !== 'object') return o;
  if ('includeArchive' in v) o.includeArchive = !!v.includeArchive;
  if ('includeBoardName' in v) o.includeBoardName = !!v.includeBoardName;
  if ('includeMeta' in v) o.includeMeta = !!v.includeMeta;
  const m = Math.round(Number(v.max));
  if (Number.isFinite(m) && m >= 20) o.max = Math.min(1000, m);
  const d = Math.round(Number(v.debounce));
  if (Number.isFinite(d) && d >= 0) o.debounce = Math.min(500, d);
  return o;
}

function spSyncUI() {
  const a = $('set-sp-archive');
  const b = $('set-sp-board-name');
  const m = $('set-sp-meta');
  const mx = $('set-sp-max');
  const db = $('set-sp-debounce');
  if (a) a.value = spCfg.includeArchive ? '1' : '0';
  if (b) b.value = spCfg.includeBoardName ? '1' : '0';
  if (m) m.value = spCfg.includeMeta ? '1' : '0';
  if (mx) mx.value = String(spCfg.max);
  if (db) db.value = String(spCfg.debounce);
  const mxv = $('set-sp-max-v');
  const dbv = $('set-sp-debounce-v');
  if (mxv) mxv.textContent = String(spCfg.max);
  if (dbv) dbv.textContent = spCfg.debounce + 'ms';
}

function spSaveCfg() {
  try {
    const p = api.cfgSet({ searchCfg: Object.assign({}, spCfg) });
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (e) {}
}

function spLoadCfg() {
  try {
    const p = api.cfgGet();
    if (!p || typeof p.then !== 'function') return;
    p.then((c) => {
      const v = (c && c.searchCfg && typeof c.searchCfg === 'object') ? c.searchCfg : null;
      if (v) spCfg = spClampCfg(v);
      spSyncUI();
    }).catch(() => {});
  } catch (e) {}
}

function spBindSettings() {
  document.querySelectorAll('.set-nav-i').forEach((b) => {
    if (b.dataset.pane === 'search') b.addEventListener('click', spSyncUI);
  });
  const mx = $('set-sp-max');
  if (mx) mx.addEventListener('input', (e) => {
    const v = $('set-sp-max-v');
    if (v) v.textContent = e.target.value;
  });
  const db = $('set-sp-debounce');
  if (db) db.addEventListener('input', (e) => {
    const v = $('set-sp-debounce-v');
    if (v) v.textContent = e.target.value + 'ms';
  });
  const save = $('set-sp-save');
  if (save) save.addEventListener('click', () => {
    const a = $('set-sp-archive');
    const b = $('set-sp-board-name');
    const m = $('set-sp-meta');
    const mxv = $('set-sp-max');
    const dbv = $('set-sp-debounce');
    spCfg = spClampCfg({
      includeArchive: a ? a.value === '1' : spCfg.includeArchive,
      includeBoardName: b ? b.value === '1' : spCfg.includeBoardName,
      includeMeta: m ? m.value === '1' : spCfg.includeMeta,
      max: mxv ? Number(mxv.value) : spCfg.max,
      debounce: dbv ? Number(dbv.value) : spCfg.debounce
    });
    spSyncUI();
    spSaveCfg();
    if (String(searchEl.value || '').trim()) renderSearchPanel(searchEl.value);
    if (typeof toastMsg === 'function') toastMsg('已保存');
  });
  const reset = $('set-sp-reset');
  if (reset) reset.addEventListener('click', () => {
    spCfg = Object.assign({}, SP_DEFAULT_CFG);
    spSyncUI();
    spSaveCfg();
    if (String(searchEl.value || '').trim()) renderSearchPanel(searchEl.value);
    if (typeof toastMsg === 'function') toastMsg('已恢复默认');
  });
}

/* ---------------- 面板自身的鼠标交互 ---------------- */
if (spChipsEl) {
  spChipsEl.addEventListener('click', (e) => {
    const c = e.target.closest('.sp-chip');
    if (!c) return;
    e.stopPropagation();
    spGroupKey = c.dataset.group || 'all';
    spSel = 0;
    spPaint();
    spPaintSel();
    searchEl.focus();
  });
}
if (spBodyEl) {
  spBodyEl.addEventListener('mousedown', (e) => { e.preventDefault(); });
  spBodyEl.addEventListener('click', (e) => {
    const row = e.target.closest('.sp-hit');
    if (!row) return;
    e.stopPropagation();
    const i = Number(row.dataset.i);
    const h = spFlat[i];
    if (h) openHit(h);
  });
}

if (typeof api !== 'undefined' && api) spLoadCfg();
spBindSettings();

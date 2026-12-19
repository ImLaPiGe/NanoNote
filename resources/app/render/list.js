'use strict';

/* ==================================================================== *
 *  列表
 * ==================================================================== */
function renderList() {
  const frag = document.createDocumentFragment();
  for (const n of notes) {
    if (!n.row) n.row = makeRow(n);
    paintRow(n);
    if (n.hidden) continue;
    frag.appendChild(n.row);
  }
  listEl.replaceChildren(frag);
  if (typeof spSyncPanel === 'function') spSyncPanel();
  renderOtherHits();
  updateEmpty();
  if (typeof noteSel !== 'undefined' && noteSel.size) paintNoteSel();
}

/* ---------------- 跨栏搜索：已收敛到底栏全库搜索面板 ----------------
 * 旧版会在 main#list 尾部再追加一份 .hits 结果，和底栏面板重复。
 * 现在结果统一由 search.js 的 renderSearchPanel() 呈现，这里只负责
 * 兜底清掉历史遗留节点；renderList() 仍会照旧调用它，二进制兼容。 */
function renderOtherHits() {
  const old = listEl.querySelector('.hits');
  if (old) old.remove();
}

/* ---------------- 悬停图片标签 → 整窗背景 ---------------- */
let bgTimer = 0;
let bgTimerPath = '';
let bgHideTimer = 0;
let bgCur = '';
let bgSeq = 0;
const bgCache = new Map();

async function showAppBg(p) {
  const seq = ++bgSeq;
  let url = bgCache.get(p);
  if (url === undefined) {
    try { url = await api.imgBg(p); } catch (e) { url = ''; }
    bgCache.set(p, url || '');
  }
  if (seq !== bgSeq || !url) return;
  bgCur = p;
  appEl.style.setProperty('--bg-img', 'url("' + url + '")');
  appEl.style.setProperty('--bg-on', '1');
}

function hideAppBg() {
  bgSeq++;
  bgCur = '';
  clearTimeout(bgHideTimer);
  appEl.style.setProperty('--bg-on', '0');
}

/* 切页 / 切栏时立即复位悬停背景：
 * 鼠标没动，但列表内容已经换了，旧图的悬停背景不能留着；
 * 排队中的"等会儿再显示"也要一并取消，否则淡出后又被排上一张。 */
function resetHoverBg() {
  clearTimeout(bgTimer);
  clearTimeout(bgHideTimer);
  bgTimer = 0;
  bgTimerPath = '';
  if (bgCur) hideAppBg();
}

function updateEmpty() {
  const span = emptyEl.querySelector('span');
  const anyVisible = notes.some((n) => !n.hidden);
  if (query) {
    span.textContent = '无匹配';
    // 当前栏没命中、但底栏全库面板压根没开时才显示空态，
    // 否则面板自己会给出「无匹配」，两处一起闪很吵。
    const panelBusy = (typeof spHasHits === 'function' && spHasHits()) ||
                      (typeof spIsOpen === 'function' && spIsOpen());
    emptyEl.classList.toggle('show', !anyVisible && !panelBusy);
  } else {
    span.textContent = 'Ctrl + 右键';
    emptyEl.classList.toggle('show', notes.length === 0);
  }
}

function applyFilter() {
  const q = searchEl.value.trim().toLowerCase();
  query = q;
  for (const n of notes) n.hidden = q ? n.text.toLowerCase().indexOf(q) < 0 : false;
  clearBtn.classList.toggle('on', !!q);
  // 先算面板：updateEmpty() 要读它的结果；面板有独立状态，不碰 query
  if (typeof renderSearchPanel === 'function') renderSearchPanel(searchEl.value);
  renderList();
  if (window.NanoNoteTools) NanoNoteTools.search(q);
}

/* ==================================================================== *
 *  便签操作
 * ==================================================================== */

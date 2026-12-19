'use strict';

let cbSwipe = null;
let cbRaf = 0;

/* 只改勾选状态，不走 paintRow：滑动时每个 mousemove 都要刷，别重复做高亮和缩略图 */
function cbSwipePaint(n) {
  if (n.row) n.row.classList.toggle('on', !!n.checked);
}

/* 指针下的行（可能在列表外，那就返回 null） */
function cbRowAt(x, y) {
  const el = document.elementFromPoint(x, y);
  return el && el.closest ? el.closest('#list .row') : null;
}

function cbSwipeApply() {
  if (!cbSwipe) return;
  const rows = Array.from(listEl.querySelectorAll('.row'));
  const i0 = rows.findIndex((r) => r.dataset.id === cbSwipe.startId);
  const i1 = rows.findIndex((r) => r.dataset.id === cbSwipe.lastId);
  if (i0 < 0 || i1 < 0) return;
  const a = Math.min(i0, i1);
  const b = Math.max(i0, i1);
  let changed = false;
  rows.forEach((r, i) => {
    const n = byId(r.dataset.id);
    if (!n) return;
    // 第一次碰到这一行时记下原状态，用来还原
    if (!cbSwipe.orig.has(n.id)) cbSwipe.orig.set(n.id, !!n.checked);
    const want = i >= a && i <= b ? cbSwipe.on : cbSwipe.orig.get(n.id);
    if (!!n.checked !== want) {
      n.checked = want;
      cbSwipePaint(n);
      changed = true;
    }
  });
  if (changed) save();
}

/* 滑到列表上下边缘时自动滚动：指针停着不动也能继续往下勾 */
function cbAutoScroll() {
  cbRaf = 0;
  if (!cbSwipe) return;
  if (edgeScroll(cbSwipe.box, cbSwipe.py)) {
    // 内容滚了、指针没动，指针下的行已经换了一行，按新位置重算区间
    const row = cbRowAt(cbSwipe.px, cbSwipe.py);
    if (row) cbSwipe.lastId = row.dataset.id;
    cbSwipeApply();
  }
  cbRaf = requestAnimationFrame(cbAutoScroll);
}

listEl.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  const cb = e.target.closest('.cb');
  if (!cb) return;
  const row = cb.closest('.row');
  const n = row ? byId(row.dataset.id) : null;
  if (!n) return;
  e.preventDefault();
  const was = !!n.checked;
  // 整段滑动只留一个快照：一次划掉二十条，Ctrl+Z 要能一步全还回来。
  // 必须在 toggleCheck 之前拍，否则拍到的是已经翻过的状态。
  mark('勾选');
  toggleCheck(n);
  cbSwipe = {
    on: !!n.checked, startId: n.id, lastId: n.id,
    orig: new Map([[n.id, was]]),
    px: e.clientX, py: e.clientY,
    box: mqScrollBox(listEl)
  };
  suppressClick = true;
  if (!cbRaf) cbRaf = requestAnimationFrame(cbAutoScroll);
});

window.addEventListener('mousemove', (e) => {
  if (!cbSwipe) return;
  cbSwipe.px = e.clientX;
  cbSwipe.py = e.clientY;
  const row = cbRowAt(e.clientX, e.clientY);
  // 指针滑出列表时保持最后一次的行，区间不会突然塌回起手行
  if (row && row.dataset.id !== cbSwipe.lastId) cbSwipe.lastId = row.dataset.id;
  cbSwipeApply();
});

window.addEventListener('mouseup', () => {
  if (!cbSwipe) return;
  cbSwipe = null;
  if (cbRaf) { cancelAnimationFrame(cbRaf); cbRaf = 0; }
  // 这一次的 click 由 suppressClick 吞掉；没产生 click（比如在窗外松手）也不会误吞下一次
  setTimeout(() => { suppressClick = false; }, 40);
});

/* ---------------- 拖动排序：transform 跟手，不动物理 DOM ---------------- *
 * 旧做法每帧 insertBefore + 全量量尺寸，浏览器每帧都要重排，所以一顿一顿。
 * 现在拖动期间只改 transform（走合成层，不触发重排），松手才真正改顺序。 */

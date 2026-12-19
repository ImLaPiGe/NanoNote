'use strict';

let dragNote = null;   // { id, from, to, start, el, geo }
let noteRaf = 0;
let notePointerY = 0;

function rowGeo() {
  const c = listEl.getBoundingClientRect();
  return Array.from(listEl.querySelectorAll('.row')).map((el) => {
    const r = el.getBoundingClientRect();
    return { el, id: el.dataset.id, top: r.top - c.top + listEl.scrollTop, h: r.height };
  });
}

function paintNoteDrag() {
  noteRaf = 0;
  const d = dragNote;
  if (!d) return;
  const delta = notePointerY - d.start;
  const gset = new Set(d.group);

  // 组内每一行都跟手
  d.group.forEach((i) => { d.geo[i].el.style.transform = 'translateY(' + delta + 'px)'; });

  const g0 = d.group[0];
  let groupH = 0;
  for (const i of d.group) groupH += d.geo[i].h;
  const center = d.geo[g0].top + groupH / 2 + delta;

  // 其余行按「抽掉整组」后的紧凑位置排一遍
  const others = [];
  let y = d.geo[0].top;
  d.geo.forEach((g, i) => {
    if (gset.has(i)) return;
    others.push({ g, y });
    y += g.h;
  });

  let to = 0;
  for (const o of others) {
    if (center > o.y + o.g.h / 2) to++;
  }
  d.to = to;

  // 落点在谁前面，谁就让开整组的高度
  others.forEach((o, j) => {
    const target = o.y + (j >= to ? groupH : 0);
    const dy = target - o.g.top;
    o.g.el.style.transform = dy ? 'translateY(' + dy + 'px)' : '';
  });
}

function pushSnapshot(label, state) {
  undoStack.push({ label, state });
  if (undoStack.length > UNDO_MAX) undoStack.shift();
  redoStack.length = 0;
}

function moveNoteToBoard(id, boardId, quiet) {
  const i = notes.findIndex((n) => n.id === id);
  const target = boardOf(boardId);
  if (i < 0 || !target) return;
  // 工具栏不是便签容器：它的列表是隐藏的，写进去就成了看不见的脏数据
  if (target.tool && target.tool.id) { toastMsg('工具栏不能放便签'); return; }
  if (!quiet) mark('移动便签');
  const n = notes[i];
  if (n.row) n.row.remove();
  notes.splice(i, 1);
  n.row = null;
  // P1：跨栏拖动保留勾选态（原来硬编码 false，拖过去勾选就没了）
  target.notes.push({ id: n.id, text: n.text, checked: !!n.checked, meta: n.meta || {}, hidden: false, row: null });
  renderList();
  save();
  toastMsg('已移到「' + target.name + '」');
}

/* 指针是否正落在文字上：是的话让浏览器自己做文本选择，别抢去排序 */
function onTextChar(x, y) {
  let r = null;
  try { r = document.caretRangeFromPoint(x, y); } catch (e) { return false; }
  if (!r || !r.startContainer || r.startContainer.nodeType !== 3) return false;
  const s = r.startContainer.textContent || '';
  const ch = s.charAt(Math.min(r.startOffset, s.length - 1));
  return /\S/.test(ch);
}

/* ---------- 拖出窗口：写成文件交给系统原生拖放 ---------- *
 * 拖到桌面 / 资源管理器 = 复制文件，拖到微信、VS Code、浏览器 = 以文件形式交给对方。
 * 阈值 80px：拖到列表底部排序时 clientY 最多贴到 innerHeight，
 * 不会平白越过 80px，所以不会误触发。 */

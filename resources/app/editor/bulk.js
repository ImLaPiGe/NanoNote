'use strict';

/* 归档 / 垃圾站里框选中的行：'board|id' / 'note|id' */
const archSel = new Set();

function updateBulkBar() {
  const bar = $('arch-bulk');
  if (!bar) return;
  const n = archSel.size;
  bar.classList.toggle('show', n > 0);
  $('arch-bulk-n').textContent = '已选 ' + n + ' 项';
  // 全选按钮：已经全选就点亮，再点一次是取消
  const all = $('arch-all');
  if (all) {
    const total = archListEl.querySelectorAll('.arow, .barow').length;
    all.classList.toggle('on', total > 0 && n >= total);
  }
}

/* 单条归档操作。
 * quiet=true：批量循环里调用——不重绘，也不单独打撤销快照
 * （快照由调用方在整批开始前统一打一次，否则删 5 条要按 5 次撤销）。 */
function archApply(kind, id, restore, quiet) {
  const list = kind === 'board' ? boardArchive : (pane === 'trash' ? trash : archive);
  const item = list.find((x) => x.id === id);
  if (!item) return false;

  if (!quiet) {
    mark(kind === 'board'
      ? (restore ? '恢复便签栏' : '彻底删除便签栏')
      : (restore ? (pane === 'trash' ? '恢复便签' : '取消归档') : '彻底删除'));
  }

  if (restore) {
    if (kind === 'board') {
      boardArchive = boardArchive.filter((x) => x.id !== id);
      let name = item.name;
      let k = 2;
      while (boards.some((b) => b.name === name)) { name = item.name + ' ' + k; k++; }
      const nb = {
        id: uid(),
        name,
        // P1：恢复便签栏时保留每条便签的勾选态和 meta（原来一律 checked:false）；
        // 顺手兜住 notes 不是数组 / 含空项的旧数据，别让一条脏数据把整栏恢复搞崩。
        notes: (Array.isArray(item.notes) ? item.notes : [])
          .filter((n) => n && typeof n === 'object')
          .map((n) => ({
            id: uid(), text: String(n.text == null ? '' : n.text), checked: !!n.checked,
            meta: n.meta || {}, hidden: false, row: null
          }))
      };
      boards.push(nb);
      // 走 switchBoard：搜索词、工具栏 iframe、列表隐藏状态都要跟着换，
      // 否则会停在上一个栏（甚至停在工具页）上，出现张冠李戴
      switchBoard(nb.id);
      if (!quiet) toastMsg('已恢复「' + name + '」');
    } else {
      if (pane === 'trash') trash = trash.filter((x) => x.id !== id);
      else archive = archive.filter((x) => x.id !== id);
      const target = boardOf(item.boardId);
      const keepChecked = !!item.checked;
      const keepMeta = item.meta || {};
      if (target && target.id !== activeId && !isToolBoard(target)) {
        target.notes.push({ id: uid(), text: item.text, checked: keepChecked, meta: keepMeta, hidden: false, row: null });
      } else {
        // noMark：本函数开头已经打过快照，再让 addNote 打一次就成了两层撤销
        addNote(item.text, true);
        if (keepChecked && notes.length) {
          const added = notes[notes.length - 1];
          added.checked = true;
          added.meta = keepMeta;
          renderList();
        }
      }
    }
  } else {
    if (kind === 'board') boardArchive = boardArchive.filter((x) => x.id !== id);
    else if (pane === 'trash') trash = trash.filter((x) => x.id !== id);
    else archive = archive.filter((x) => x.id !== id);
  }
  if (!quiet) { renderPanel(); save(); }
  return true;
}

/* 刷归档 / 垃圾站的选中态。
 * 连续块只在最后一行收底边——相邻两行各画一条 1.5px 会叠成 3px，看起来「变粗」。
 * 收口判定用 nextElementSibling 而不是数组下一项：面板里会夹分组标题，
 * 那种情况下下一行视觉上并不相邻，必须收口。 */
function paintArchSel() {
  if (!archListEl) return;
  const rows = Array.from(archListEl.querySelectorAll('.arow, .barow'));
  rows.forEach((el) => el.classList.toggle('insel', archSel.has(selKey(el))));
  rows.forEach((el) => {
    const nx = el.nextElementSibling;
    el.classList.toggle('sel-end', el.classList.contains('insel') && !(nx && nx.classList.contains('insel')));
  });
}

/* 一键清除归档里的空便签栏：一条便签都没有的整栏记录留着没用。
 * 先打一次快照，撤销一步全回来。 */
function clearEmptyBoardArchive() {
  const n = emptyBoardArchCount();
  if (!n) { toastMsg('没有空便签栏'); return; }
  mark('清除空便签栏');
  boardArchive = boardArchive.filter((g) => !(g && !(g.tool && g.tool.id) && !((g.notes || []).length)));
  renderPanel();
  save();
  toastMsg('已清除 ' + n + ' 个空便签栏');
}

/* 归档 / 垃圾站：Ctrl+A 全选当前面板的所有行（整栏归档和单条一起选） */
function selectAllArch() {
  archSel.clear();
  const rows = Array.from(archListEl.querySelectorAll('.arow, .barow'));
  rows.forEach((el) => archSel.add(selKey(el)));
  paintArchSel();
  updateBulkBar();
  return rows.length;
}

/* 归档 / 垃圾站里按 Del：整批彻底删除。
 * 和便签列表一致——先整批淡出，再一次性重建列表，不要一条条塌陷。 */
function deleteArchSel() {
  const items = Array.from(archSel, (s) => s.split('|')).filter((p) => p[0] && p[1]);
  if (!items.length) { toastMsg('先框选要删除的条目'); return; }
  archSel.clear();
  updateBulkBar();

  const keys = new Set(items.map((p) => p[0] + '|' + p[1]));
  archListEl.querySelectorAll('.arow, .barow').forEach((el) => {
    if (keys.has(selKey(el))) el.classList.add('gone');
  });

  mark('彻底删除');
  items.forEach(([kind, id]) => archApply(kind, id, false, true));
  save();
  // 等淡出走完再重建：数据已经改了，重建只是收尾
  setTimeout(renderPanel, 150);
  toastMsg('已彻底删除 ' + items.length + ' 项');
}

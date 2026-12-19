'use strict';

/* 行内编辑时按这一行的 ✓：mousedown 先挡住默认行为，别让输入框先失焦。
 * 不然真实鼠标点击的顺序是 mousedown → blur（提交 + 把 ✓ 还原成 X）→ click，
 * 最后那下 click 落在已经变回 X 的按钮上，保存就变成了归档删除。 */
listEl.addEventListener('mousedown', (e) => {
  if (!editing || e.button !== 0) return;
  const row = e.target.closest('.row');
  if (row && row === editing.n.row && e.target.closest('.del')) e.preventDefault();
}, true);

listEl.addEventListener('click', (e) => {
  if (suppressClick) { suppressClick = false; return; }
  if (e.detail > 1) return;
  const row = e.target.closest('.row');
  // 正在行内编辑：点输入框内部必须交给浏览器定位光标。
  // 以前这里会一路走到 beginEdit()，它先 endEdit 再新建一个 input 并把光标顶到末尾，
  // 结果就是「编辑时点哪儿光标都跑回最后」。
  if (editing) {
    if (e.target.closest('.edit')) return;
    // 同一行的空白处：保持编辑态，不要把输入框重建（重建=光标跳末尾）
    if (row && row === editing.n.row && !e.target.closest('.cb, .del, .bdg')) {
      editing.input.focus();
      return;
    }
  }
  if (!row) {
    if (editing) endEdit(true);
    clearNoteSel();
    return;
  }
  const n = byId(row.dataset.id);
  if (!n) return;
  lastActiveId = n.id;

  const bdg = e.target.closest('.bdg');
  if (bdg && bdg.classList.contains('click')) { openNoteTarget(n); return; }
  if (e.target.closest('.cb')) { if (editing) endEdit(true); toggleCheck(n); return; }
  // 行内编辑时这一行的按钮显示的是 ✓：点它是保存，不是归档
  const delBtn = e.target.closest('.del');
  if (delBtn) {
    if (editing && editing.n === n) { endEdit(true); return; }
    // 兜底：若 blur 抢在 click 前面提交并把 ✓ 还原成 X，这一下 click 仍是冲着 ✓ 来的，
    // 刚提交完的几百毫秒里不当成删除（再点一下才归档）
    if (Date.now() - Number(delBtn.dataset.okAt || 0) < 400) return;
    if (editing) endEdit(true);
    archiveNote(n.id);
    return;
  }
  // 有选中集时，左键短按只负责取消选择：框选完随手点一下就能退出，不会误进编辑
  if (noteSel.size) { clearNoteSel(); if (editing) endEdit(true); return; }
  // .lnk 快捷方式：单击不点进编辑，双击才打开
  if (isShortcutNote(n)) return;
  beginEdit(n);
});

/* 归档空白单击：取消选择 */
archListEl.addEventListener('click', (e) => {
  // 框选松手后浏览器还会补一个 click：起止两行不是同一个元素，
  // 落点是它们的共同祖先，也就是 #arch-list 本身，看起来就是「点了空白」。
  // 不吞掉它，刚框好的集合会在松手瞬间被清空，批量条永远不出现。
  if (suppressClick) { suppressClick = false; return; }
  if (e.target.closest('.arow, .barow')) return;
  if (!archSel.size) return;
  archSel.clear();
  updateBulkBar();
  clearInsel();
});

/* 双击：行上 = 进入这条便签的编辑态并选中文本；空白 = 新建一条 */
listEl.addEventListener('dblclick', (e) => {
  if (e.target.closest('#editor, #settings, #arch')) return;
  // 跨栏搜索结果区不是空白，双击不该新建
  if (e.target.closest('.hits')) return;
  const row = e.target.closest('.row');
  if (!row) {
    if (editing) endEdit(true);
    beginEdit(addNote(''));
    return;
  }
  const n = byId(row.dataset.id);
  if (!n) return;
  if (e.target.closest('.cb, .del, .bdg')) return;
  // .lnk 快捷方式：双击 = 用系统默认方式打开它
  if (isShortcutNote(n)) { lastActiveId = n.id; openNoteTarget(n); return; }
  // 只选中这条便签的文本范围，不做整行选中
  if (editing && editing.n === n) { editing.input.select(); return; }
  if (edNote && edNote === n) { edArea.focus(); edArea.select(); return; }
  beginEdit(n);
  if (editing && editing.n === n) editing.input.select();
  else if (edNote === n) { edArea.focus(); edArea.select(); }
});

/* 右键：标签页出栏菜单，便签行出条目菜单，Ctrl+右键新建 */

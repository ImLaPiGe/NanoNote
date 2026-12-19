'use strict';

function clearInsel() {
  document.querySelectorAll('.insel').forEach((el) => el.classList.remove('insel'));
}

function paintNoteSel() {
  const rows = Array.from(document.querySelectorAll('#list .row'));
  rows.forEach((el, i) => {
    const on = noteSel.has(el.dataset.id);
    el.classList.toggle('insel', on);
    // 连续选中块只在最后一行画下边框，避免相邻两行叠成双倍粗
    const next = rows[i + 1];
    el.classList.toggle('sel-end', on && !(next && noteSel.has(next.dataset.id)));
  });
}

function clearNoteSel() {
  noteSel.clear();
  paintNoteSel();
}

/* Ctrl+A：选中当前栏所有可见便签（搜索过滤掉的不算） */
function selectAllNotes() {
  noteSel.clear();
  notes.forEach((n) => { if (!n.hidden) noteSel.add(n.id); });
  paintNoteSel();
  return noteSel.size;
}

function selKey(el) {
  return el.dataset.kind ? el.dataset.kind + '|' + el.dataset.id : el.dataset.id;
}

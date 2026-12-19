'use strict';

function toolNoteList(scope) {
  const out = [];
  const push = (b) => (b.notes || []).forEach((n) => out.push({
    id: n.id, text: n.text, checked: !!n.checked, board: b.id, boardName: b.name
  }));
  if (scope === 'all') boards.forEach((b) => { if (!(b.tool && b.tool.id)) push(b); });
  else {
    const b = boardOf(activeId);
    if (b && !(b.tool && b.tool.id)) push(b);
  }
  return out;
}

function toolNotePush(text, boardId) {
  const b = boardId ? boardOf(boardId) : boardOf(activeId);
  if (!b || (b.tool && b.tool.id)) return null;
  if (typeof mark === 'function') mark('工具写入便签');
  const n = {
    id: uid(), text: String(text == null ? '' : text),
    checked: false, meta: {}, hidden: false, row: null
  };
  b.notes.push(n);
  if (b.id === activeId) { notes = b.notes; renderList(); }
  save();
  return { id: n.id, board: b.id };
}

function toolNoteUpdate(id, text) {
  for (const b of boards) {
    if (b.tool && b.tool.id) continue;
    const n = (b.notes || []).find((x) => x.id === id);
    if (!n) continue;
    if (typeof mark === 'function') mark('工具改写便签');
    n.text = String(text == null ? '' : text);
    if (b.id === activeId) renderList();
    save();
    return { id: n.id, board: b.id };
  }
  return null;
}

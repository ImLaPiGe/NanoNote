'use strict';

const UNDO_MAX = 120;
const undoStack = [];
const redoStack = [];
let applying = false; // 正在套用快照，期间不再记录

function snapState() {
  return {
    activeId,
    // 快照与落盘共用同一份序列化，tool 字段不会再被撤销抹掉
    boards: boards.map(serializeBoard),
    archive: archive.map((a) => ({ id: a.id, text: a.text, at: a.at, boardId: a.boardId })),
    trash: trash.map((a) => ({ id: a.id, text: a.text, at: a.at, boardId: a.boardId })),
    boardArchive: boardArchive.map(serializeBoardArchive)
  };
}

function applyState(s) {
  applying = true;
  try {
    let next = (s.boards || []).map(hydrateBoard);
    if (!next.length) next = [{ id: uid(), name: '主便签', notes: [] }];
    boards = next;
    activeId = boards.some((b) => b.id === s.activeId) ? s.activeId : boards[0].id;
    archive = (s.archive || []).map((a) => ({ ...a }));
    trash = (s.trash || []).map((a) => ({ ...a }));
    boardArchive = (s.boardArchive || []).map((g) => ({
      id: g.id,
      name: g.name,
      at: g.at,
      notes: (g.notes || []).map((n) => ({ ...n, meta: n.meta || {} }))
    }));
    notes = (boards.find((b) => b.id === activeId) || boards[0]).notes;
    query = '';
    if (searchEl) searchEl.value = '';
    if (clearBtn) clearBtn.classList.remove('on');
    renderTabs();
    renderList();
    renderPanel();
    // 撤销可能把活动栏换成/换出工具栏，iframe 要跟着挂载或收起
    const ab = boards.find((b) => b.id === activeId);
    if (ab && ab.tool && ab.tool.id) mountToolFrame(ab);
    else hideToolFrame();
    save();
    // 快照里的 live 可能过期：以内核实际运行状态重新对一次灯
    if (typeof syncToolLive === 'function') syncToolLive();
  } finally {
    applying = false;
  }
}

// 在任何会改动数据的操作之前调用
function mark(label) {
  if (applying) return;
  undoStack.push({ label, state: snapState() });
  if (undoStack.length > UNDO_MAX) undoStack.shift();
  redoStack.length = 0;
}

function undo() {
  if (!undoStack.length) { toastMsg('没有可撤回的操作'); return; }
  const cur = snapState();
  const e = undoStack.pop();
  redoStack.push({ label: e.label, state: cur });
  applyState(e.state);
  toastMsg('已撤回：' + e.label);
}

function redo() {
  if (!redoStack.length) { toastMsg('没有可重做的操作'); return; }
  const cur = snapState();
  const e = redoStack.pop();
  undoStack.push({ label: e.label, state: cur });
  applyState(e.state);
  toastMsg('已重做：' + e.label);
}

/* ==================================================================== *
 *  编辑
 * ==================================================================== */

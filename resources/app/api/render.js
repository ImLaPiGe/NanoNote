'use strict';

function noteOut(n) { return { id: n.id, text: n.text, checked: !!n.checked, meta: n.meta || {} }; }
/* P1 修复：入桶时 checked / meta 要一并带出来，否则归档恢复后勾选态和链接、颜色、
 * 提醒时间这些 meta 全丢，用户看到的就是“恢复回来变了样”。 */
function bucketOut(a) {
  return {
    id: a.id, text: a.text, at: a.at, boardId: a.boardId,
    checked: !!a.checked, meta: a.meta || {}
  };
}

function stateOut() {
  return {
    activeId,
    boards: boards.map((b) => ({ id: b.id, name: b.name, notes: b.notes.map(noteOut) })),
    archive: archive.map(bucketOut),
    trash: trash.map(bucketOut),
    boardArchive: boardArchive.map((g) => ({
      id: g.id, name: g.name, at: g.at, count: g.notes.length,
      notes: g.notes.map(noteOut)
    }))
  };
}

function findNoteAnywhere(id) {
  for (const b of boards) {
    const i = b.notes.findIndex((n) => n.id === id);
    if (i >= 0) return { board: b, index: i, note: b.notes[i] };
  }
  return null;
}

function boardFrom(v) {
  const id = String(v || '');
  return boardOf(id) || boardOf(activeId) || boards[0] || null;
}

/* P1 修复：显式传了 board 却找不到时，不要静默落到当前栏——那会把便签写进用户没
 * 指定的地方，调用方还以为成功。返回 null 让调用方如实报 board-not-found。 */
function boardStrict(v) {
  const id = String(v || '');
  if (!id) return boardFrom('');
  return boardOf(id);
}

/* ---------------- 全库搜索的检索内核（/api/search 用） ----------------
 * 和 search.js 的 spScore 口径一致：多词 AND，位置越靠前分越高。
 * 前缀 ap 是为了和面板的 sp 系列区分，两边各自独立、互不依赖。 */

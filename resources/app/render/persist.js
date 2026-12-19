'use strict';

/* ==================================================================== *
 *  持久化
 * ==================================================================== */
function save() {
  api.save({
    boards: boards.map(serializeBoard),
    activeId,
    archive: archive.map((a) => ({ id: a.id, text: a.text, at: a.at, boardId: a.boardId })),
    trash: trash.map((a) => ({ id: a.id, text: a.text, at: a.at, boardId: a.boardId })),
    boardArchive: boardArchive.map(serializeBoardArchive)
  });
}

/* 热载 / 全局刷新前主进程会先问一次：把当前栏和未落盘改动交上去，
 * 不然重载回来会发现活动栏跳回第一栏。 */
if (typeof api !== 'undefined' && api && typeof api.onFlushState === 'function') {
  api.onFlushState(() => { try { save(); } catch (e) {} });
}
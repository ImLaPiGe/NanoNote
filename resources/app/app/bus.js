'use strict';

const listeners = {};

function on(evt, fn) {
  (listeners[evt] || (listeners[evt] = [])).push(fn);
  return () => off(evt, fn);
}
function off(evt, fn) {
  const arr = listeners[evt];
  if (!arr) return;
  const i = arr.indexOf(fn);
  if (i >= 0) arr.splice(i, 1);
}
function emit(evt, payload) {
  // 推给本地接口的 SSE 订阅者（/api/watch）
  try { api.event(evt, payload); } catch (e) {}
  // 推给订阅了这个事件的工具（caps.events）。宿主事件全走这里，
  // 新增事件只要在关键位置 emit 一次，工具侧就能订阅。
  if (typeof emitToolEvent === 'function') emitToolEvent(evt, payload);
  const arr = listeners[evt];
  if (!arr) return;
  for (const fn of arr.slice()) {
    try { fn(payload); } catch (e) { console.error('[NanoNote]', evt, e); }
  }
}

window.NanoNoteTools = window.NanoNoteTools || null;

window.NanoNote = {
  version: '2.0.0',

  /* 类型系统：追加自定义识别规则
     NanoNote.registerType({
       id: 'jira', label: 'JIRA', clickable: true,
       test: (t) => /^JIRA-\d+$/i.test(t),
       open: (t) => NanoNote.openExternal('https://jira.example.com/' + t)
     }) */
  registerType(def) {
    if (!def || !def.id || typeof def.test !== 'function') throw new Error('registerType 需要 {id, test}');
    TYPES.unshift(def);
    renderList();
    return () => {
      const i = TYPES.indexOf(def);
      if (i >= 0) TYPES.splice(i, 1);
      renderList();
    };
  },

  /* 事件：note:add / note:update / note:remove / note:archive / note:trash
           board:add / board:switch / board:remove / app:ready */
  on, off, emit,

  /* 数据访问 */
  getNotes: () => notes.map((n) => ({ id: n.id, text: n.text, checked: !!n.checked })),
  getBoards: () => boards.map((b) => ({ id: b.id, name: b.name, count: b.notes.length })),
  getActiveBoard: () => activeId,

  /* 操作 */
  addNote: (text) => { const n = addNote(text); return n.id; },
  updateNote: (id, text) => { const n = byId(id); if (n) setText(n, text); },
  removeNote: (id) => removeNote(id),
  archiveNote: (id) => archiveNote(id),
  trashNote: (id) => trashNote(id),
  switchBoard: (id) => switchBoard(id),
  addBoard: () => addBoard().id,
  removeBoard: (id) => removeBoard(id),

  /* 系统能力 */
  openExternal: (url) => api.openExternal(url),
  openPath: (p) => api.openPath(p),
  copy: (t) => copyText(t),

  /* 工具 */
  detectType,
  utils: { esc, highlightHTML, extOf }
};

/* ==================================================================== *
 *  启动
 * ==================================================================== */

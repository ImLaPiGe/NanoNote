'use strict';

function normalize(data) {
  const cleanBoards = (arr) => (Array.isArray(arr) ? arr : [])
    // 工具栏不是便签栏，绝不进归档；顺手清掉早期误归档的空「串口」记录。
    .filter((g) => g && Array.isArray(g.notes)
      && !(g.tool && g.tool.id)
      && !(g.name === '串口' && g.notes.length === 0))
    .map((g) => ({
      id: g.id || uid(),
      name: g.name || '便签栏',
      at: Number(g.at) || Date.now(),
      ...(g.tool && g.tool.id ? { tool: { ...g.tool } } : {}),
      notes: (g.notes || []).filter((n) => n && typeof n.text === 'string').map((n) => ({
        ...serializeNote(n),
        id: n.id || uid(),
        meta: (n.meta && typeof n.meta === 'object' && !Array.isArray(n.meta)) ? n.meta : {}
      }))
    }));

  const clean = (arr) => (Array.isArray(arr) ? arr : [])
    .filter((n) => n && typeof n.text === 'string')
    .map((n) => ({
      ...serializeNote(n),
      id: n.id || uid(),
      meta: (n.meta && typeof n.meta === 'object' && !Array.isArray(n.meta)) ? n.meta : {},
      hidden: false,
      row: null
    }));

  if (data && Array.isArray(data.boards) && data.boards.length) {
    const bs = data.boards.map((b) => {
      const id = b.id || uid();
      const hasTool = !!(b.tool && b.tool.id);
      // 工具栏不是便签容器：早期误拖进去的文本在这里清掉，避免看不见的脏数据
      const keep = hasTool ? [] : clean(b.notes);
      let tool = hasTool ? { ...b.tool } : null;
      // 早期撤销快照丢过 tool 字段，把名字能对上已安装工具、且已经空了的栏认回来
      if (!tool && !keep.length && Array.isArray(toolCatalog)) {
        const meta = toolCatalog.find((t) => (t.name || t.id) === b.name);
        if (meta) { tool = { id: meta.id, inst: id, cfg: {}, live: false }; toolRepaired = true; }
      }
      return {
        id,
        name: b.name || '便签',
        ...(tool ? { tool } : {}),
        ...(b.folder && b.folder.path ? { folder: { path: String(b.folder.path) } } : {}),
        notes: keep
      };
    });
    return {
      boards: bs,
      activeId: bs.some((b) => b.id === data.activeId) ? data.activeId : bs[0].id,
      archive: Array.isArray(data.archive) ? data.archive : [],
      trash: Array.isArray(data.trash) ? data.trash : [],
      boardArchive: cleanBoards(data.boardArchive)
    };
  }

  // v1 迁移
  const bid = uid();
  return {
    boards: [{ id: bid, name: '便签 1', notes: clean(data && data.notes) }],
    activeId: bid,
    archive: (data && Array.isArray(data.archive)) ? data.archive : [],
    trash: [],
    boardArchive: cleanBoards(data && data.boardArchive)
  };
}

(async function init() {
  let meta = { scale: 1 };
  try { meta = await api.meta(); } catch (e) {}
  Z = meta.scale || 1;
  document.documentElement.style.setProperty('--z', String(Z));

  let raw = {};
  try { raw = await api.load(); } catch (e) {}
  // 先拿工具清单：normalize 要靠它把丢了 tool 字段的工具栏认回来
  try { toolCatalog = await api.toolList(); } catch (e) { toolCatalog = []; }
  const hadBoardArchive = (raw && Array.isArray(raw.boardArchive)) ? raw.boardArchive.length : 0;
  // 工具栏里不该有便签：有就说明是早期误拖进去的，清完要立刻落盘
  const hadToolNotes = (raw && Array.isArray(raw.boards) ? raw.boards : [])
    .some((b) => b && b.tool && b.tool.id && Array.isArray(b.notes) && b.notes.length > 0);

  const d = normalize(raw);
  boards = d.boards;
  activeId = d.activeId;
  archive = d.archive;
  trash = d.trash;
  boardArchive = d.boardArchive || [];
  notes = (boardOf(activeId) || boards[0]).notes;
  if (hadBoardArchive !== boardArchive.length || hadToolNotes || toolRepaired) save();

  pinned = meta.pinned !== false;
  $('btn-pin').classList.toggle('on', pinned);

  /* 设置必须在第一次画之前就位。
   * 原来先 renderTabs()/renderList()，再 await cfgGet()/lookGet()：首帧按默认值
   * 排版（顶栏 1 行、默认外观），设置回来后再 applyTabRows()/applyLook() 重排一次。
   * 顶栏设成 2 行的人，开局就看见整列便签先高后低地跳一下。 */
  try {
    const cfg = await api.cfgGet();
    if (cfg && Array.isArray(cfg.saveExts) && cfg.saveExts.length) saveExts = cfg.saveExts;
    if (cfg && cfg.look) look = Object.assign({}, DEFAULT_LOOK, cfg.look);
    if (cfg && cfg.keys) keymap = Object.assign({}, keymap, cfg.keys);
    if (cfg && cfg.tabRows != null) tabRows = clampTabRows(cfg.tabRows);
    if (cfg && cfg.tabWheelSpeed != null) tabWheelSpeed = clampTabWheelSpeed(cfg.tabWheelSpeed);
    if (cfg && cfg.tabWheelLock != null) tabWheelLock = !!cfg.tabWheelLock;
    if (cfg && cfg.dragTextMax != null) dragTextMax = Math.max(0, Number(cfg.dragTextMax) || 0);
    const lc = await api.lookGet();
    if (lc) Object.assign(look, lc);
  } catch (e) {}
  applyLook();
  applyTabRows(tabRows);
  if (typeof syncTabSpeedUI === 'function') syncTabSpeedUI();
  if (typeof syncTabLockBtn === 'function') syncTabLockBtn();

  renderTabs();
  refreshToolTabs();
  const activeBoard = boardOf(activeId);
  if (isToolBoard(activeBoard)) mountToolFrame(activeBoard);
  // 静默后台工具（config.json 的 silent:true）：启动就挂起来，不等用户点开
  if (typeof mountSilentTools === 'function') mountSilentTools();
  renderList();
  renderPanel();

  api.onLookChanged((lc) => {
    if (!lc) return;
    Object.assign(look, lc);
    applyLook();
    renderList();
  });

  /* 后台补算完成（prep.py 给新便签生成了图标）。
   *
   * 主进程已经把 ICON_CACHE 清了，这里必须把渲染层的 icoCache 也清掉，
   * 否则那些「判过没图标」的行会一直用缓存的空结果，界面不会更新，
   * 要等下次重启才看得见 —— 这正是"新快捷方式不加载 ico"的观感。 */
  if (api.onIconsUpdated) {
    api.onIconsUpdated(() => {
      try {
        if (typeof icoCache !== 'undefined' && icoCache.clear) icoCache.clear();
        renderList();
      } catch (e) {}
    });
  }

  try {
    const inf = await api.apiInfo();
    if (inf && inf.port) window.__apiPort = inf.port;
  } catch (e) {}

  emit('app:ready', { version: window.NanoNote.version });
})();

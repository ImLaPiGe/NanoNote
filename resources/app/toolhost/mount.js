'use strict';

/* 工具 iframe 的显隐：用 visibility 而不是 display:none。
 * display:none 会把工具页的布局树整个拆掉，切回来时 Chromium 必须重新排版 + 全量重绘，
 * 而所有这些都发生在宿主同一个渲染进程里（实测 frame pid == 宿主 pid），
 * 于是「切工具卡一下」其实就是宿主在替工具页重排。
 * visibility:hidden 保留布局树，切回来只剩重绘。 */
function toolFrameOff(f) {
  if (!f) return;
  f.classList.add('tool-off');
  // 工具页自己的页签条是 iframe 的兄弟节点、还带 z-index，不一起藏就会盖在别的工具上
  if (f.__tabsBar) f.__tabsBar.classList.add('off');
}
function toolFrameOn(f) {
  if (!f) return;
  f.classList.remove('tool-off');
  if (f.__tabsBar) f.__tabsBar.classList.remove('off');
}

function hideToolFrame() {
  /* 只在确实有可见 iframe 时才动 DOM。
   * 每次改 display 都要重新合成这一层（工具页最贵的一步），
   * 已经全隐藏了还去循环设置一遍，纯属白付合成成本。 */
  let touched = false;
  toolhostEl.querySelectorAll('.tool-frame').forEach((f) => {
    if (!f.classList.contains('tool-off')) { toolFrameOff(f); touched = true; }
  });
  if (toolhostEl.classList.contains('show')) toolhostEl.classList.remove('show');
  if (appEl.classList.contains('tool-live')) appEl.classList.remove('tool-live');
  if (listEl.classList.contains('tool-hidden')) listEl.classList.remove('tool-hidden');
  hideToolLoading();
  return touched;
}

/* ---------- 「加载中」占位 ----------
 * 工具页是独立 iframe，第一次切过去时 Chromium 要解析整页、跑工具自己的脚本
 * （串口轮询、canvas、Keil 扫描…），这一段同步吃主线程，正是切工具时那一下卡顿。
 * 所以分两步：先把占位画出来（立刻有反馈），等这帧画完、下一轮任务里再造 iframe。 */
let toolLoadTimer = 0;

function toolLoadingEl() {
  let el = document.getElementById('tool-loading');
  if (!el) {
    el = document.createElement('div');
    el.id = 'tool-loading';
    el.className = 'tool-loading';
    el.innerHTML = '<div class="tl-spin"></div><div class="tl-msg">加载中…</div><div class="tl-name"></div>';
    toolhostEl.appendChild(el);
  }
  return el;
}

function showToolLoading(name) {
  const el = toolLoadingEl();
  const nm = el.querySelector('.tl-name');
  if (nm) nm.textContent = name || '';
  const msg = el.querySelector('.tl-msg');
  if (msg) msg.textContent = '加载中…';
  el.classList.add('show');
  clearTimeout(toolLoadTimer);
  toolLoadTimer = setTimeout(() => {
    const m = el.querySelector('.tl-msg');
    if (m && el.classList.contains('show')) m.textContent = '还在加载…（这个工具页比较重）';
  }, 6000);
}

function hideToolLoading() {
  clearTimeout(toolLoadTimer);
  const el = document.getElementById('tool-loading');
  if (el) el.classList.remove('show');
}

/* 造 iframe。只在加载中占位已经画出来之后才被调用（见 mountToolFrame）。
 * 造完不负责显示，显示交给外层的 mountToolFrame 继续跑一遍。 */
function buildToolFrame(b, meta, bust) {
  const silent = !!b.silent;
  if (toolFramesById.has(b.id)) return toolFramesById.get(b.id);
  const inst = b.tool.inst || (b.tool.inst = b.id);
  const frame = document.createElement('iframe');
  frame.className = 'tool-frame pending';
  // 用主进程给的绝对 file URL：工具目录不一定在 app 的上一级，'../../' 会失效
  const base = meta.url || ('../../' + meta.entry);
  // bust：重建 iframe 时给 URL 挂个时间戳，绕开 Chromium 对 file:// 的缓存，
  // 不然改完工具页代码重建 iframe 还是旧的那份。
  frame.src = base + (bust ? (base.indexOf('?') < 0 ? '?' : '&') + 'r=' + Date.now() : '');
  // config.json 里声明了 width / height 就限宽居中：固定布局的工具页在大窗口里
  // 拉伸会很难看。不写就照旧填满。
  if (meta.width > 0) {
    frame.style.maxWidth = meta.width + 'px';
    frame.style.marginLeft = 'auto';
    frame.style.marginRight = 'auto';
  }
  if (meta.height > 0) {
    // 只限高、贴顶。.tool-frame 是 inset:0 的绝对定位，一旦保留 margin-top/bottom:auto，
    // 声明高度小于宿主高度时 Chromium 会把剩余空间分给 auto 边距 → iframe 垂直居中，
    // 工具页上方凭空多出 (宿主高 - 声明高)/2 的空白，看着像整页往下偏移一百多像素。
    frame.style.height = meta.height + 'px';
    frame.style.maxHeight = meta.height + 'px';
    frame.style.top = '0';
    frame.style.bottom = 'auto';
    frame.style.marginTop = '0';
    frame.style.marginBottom = '0';
  }
  frame.setAttribute('spellcheck', 'false');
  frame.dataset.boardId = b.id;
  frame.addEventListener('load', async () => {
    // 工具页自己的首帧也画完了：撤掉占位、把 iframe 露出来
    try {
      requestAnimationFrame(() => {
        frame.classList.remove('pending');
        if (frame.dataset.boardId === activeId) hideToolLoading();
      });
    } catch (e) {
      frame.classList.remove('pending');
    }
    try {
    const w = frame.contentWindow;
    let opened = !!b.tool.live;
    try {
      const st = await api.serialStatus(inst);
      // 以内核实际运行状态为准：在跑就是开着，没跑就是关着。
      // 之前只在 running=false 时改，撤销快照把 live 变成 false 后就会「灯灭但串口还在工作」。
      opened = !!(st && st.running);
    } catch (e) {}
    if (opened !== !!b.tool.live) {
      b.tool.live = opened;
      const tab = tablistEl.querySelector('.tab[data-id="' + b.id + '"]');
      if (tab) tab.classList.toggle('live', opened);
      appEl.classList.toggle('tool-live', opened && b.id === activeId);
      save();
    }
      // 工具贡献的设置项（ui.json 的 toolCfg）随 hello 一起给，工具不用自己再问
      let toolCfg = {};
      try {
        const c = await api.cfgGet();
        toolCfg = (c && c.toolCfg && c.toolCfg[inst]) || {};
      } catch (e) {}
      // 本实例的 HTTP 接口端口与数据目录：工具页别再去 7719..7731 盲探——
      // 多开时那样会连到别的实例的库（读别人的、写进别人的栏）。
      if (!window.__apiPort) {
        try { const inf = await api.apiInfo(); if (inf && inf.port) window.__apiPort = inf.port; } catch (e) {}
      }
      if (!window.__hostDataDir) {
        try { if (api.dataDir) window.__hostDataDir = String(await api.dataDir() || ''); } catch (e) {}
      }
      w.postMessage({
        ns: 'nanonote:host', type: 'hello', inst, opened,
        cfg: b.tool.cfg || {}, toolCfg, silent,
        apiPort: window.__apiPort || 0,
        dataDir: window.__hostDataDir || ''
      }, '*');
    } catch (e) {}
  });
  (silent ? bgHost() : toolhostEl).appendChild(frame);
  NanoNoteTools.bind(frame, inst);
  const rec = { frame, inst, toolId: b.tool.id };
  toolFramesById.set(b.id, rec);
  return rec;
}

/* ---------- 工具栏 iframe ---------- */
function mountToolFrame(b, bust, retried) {
  // 不变式：只有「当前栏」允许显示工具页。延迟重建 / 撤销 / 刷新都可能拿着
  // 旧栏对象来调，放进来就会把工具 iframe 盖在别的便签栏上（看着是一片空白）。
  if (!b || !b.id) return;
  if (!b.silent && activeId && b.id !== activeId) return;
  // 切标签不销毁 iframe，只隐藏：这样工具页自己的串口状态和日志都还在。
  // 只隐藏「不是目标」的那几个；目标 iframe 若已显示就不碰，
  // 否则每次切页都要多做一次隐藏→显示的合成分裂。
  const targetId = b && b.id;
  toolhostEl.querySelectorAll('.tool-frame').forEach((f) => {
    if (f.dataset.boardId !== targetId && !f.classList.contains('tool-off')) {
      toolFrameOff(f);
      // 被切走的工具页停掉自己的轮询 / 绘制循环
      try { if (f.contentWindow && f.contentWindow.nnSetActive) f.contentWindow.nnSetActive(false); } catch (e) {}
    }
  });
  if (!isToolBoard(b)) {
    hideToolFrame();
    return;
  }
  // 静默后台实例：不进标签栏、不显示，但 iframe 真的在跑（工具自己的轮询 /
  // 内核启动逻辑照常执行）。所以不能动 listEl，也不能 show toolhost。
  const silent = !!b.silent;
  if (!silent) listEl.classList.add('tool-hidden');
  let rec = toolFramesById.get(b.id);
  if (!rec) {
    let meta = toolCatalog.find((t) => t.id === b.tool.id);
    if (!meta) {
      // 工具目录里找不到：多半是文件改名 / 删掉了，而这一栏还记着旧 id。
      // 不处理的话这里是白屏（列表已被 tool-hidden 藏起来），看着像应用坏了。
      // 例外：toolCatalog 可能还是启动时那份（刚往 tools/ 放了新工具没刷新，
      // 或启动那次扫描没读到）——先重扫一次再决定，别直接判死刑。
      if (!retried && typeof refreshToolCatalog === 'function') {
        hideToolFrame();
        refreshToolCatalog(false).then(() => {
          if (toolCatalog.some((t) => t.id === b.tool.id)) mountToolFrame(b, bust, true);
          else toastMsg('工具「' + (b.name || b.tool.id) + '」已不在目录里，去设置 → 工具 → 全局刷新');
        }).catch(() => {
          toastMsg('工具「' + (b.name || b.tool.id) + '」已不在目录里，去设置 → 工具 → 全局刷新');
        });
        return;
      }
      hideToolFrame();
      toastMsg('工具「' + (b.name || b.tool.id) + '」已不在目录里，去设置 → 工具 → 全局刷新');
      return;
    }
    /* 先把「加载中」这一帧画出来，再把造 iframe 推到下一轮任务。
     * 直接同步造 iframe，标签高亮 / 列表切换会和工具页首帧解析挤在同一次任务里，
     * 表现就是点下去一两百毫秒毫无反应。 */
    if (!silent) {
      toolhostEl.classList.add('show');
      showToolLoading(b.name || (meta && meta.name) || b.tool.id);
    }
    const go = () => {

      // 等待期间用户可能已经切走了，别把旧栏的页面凭空造出来占内存
      if (!b.silent && activeId !== b.id) {
        if (!toolhostEl.querySelector('.tool-frame:not(.tool-off)')) hideToolLoading();
        return;
      }
      if (!toolFramesById.has(b.id)) buildToolFrame(b, meta, bust);
      if (b.silent) {
        const r0 = toolFramesById.get(b.id);
        if (r0) toolFrameOn(r0.frame);
        return;
      }
      mountToolFrame(b);
    };
    // 双 rAF + setTimeout：等排版和「加载中」真的画到屏幕上，再让工具页开工
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(go, 0)));
    return;
  }
  if (silent) {
    // 后台实例：挂在屏幕外的 800×600 容器里，正常渲染但不占界面。
    // 不用 display:none —— 那样 Chromium 可能跳过渲染，工具页的
    // 尺寸测量 / canvas 会拿到 0。
    toolFrameOn(rec.frame);
    return;
  }
  toolFrameOn(rec.frame);
  // 还在解析中的工具页：继续显示占位，别让用户对着半张白页
  if (rec.frame.classList.contains('pending')) showToolLoading(b.name || b.tool.id);
  else hideToolLoading();
  // 切回来的工具页恢复轮询 / 绘制
  try { if (rec.frame.contentWindow && rec.frame.contentWindow.nnSetActive) rec.frame.contentWindow.nnSetActive(true); } catch (e) {}
  if (!toolhostEl.classList.contains('show')) toolhostEl.classList.add('show');
  const live = !!b.tool.live;
  if (appEl.classList.contains('tool-live') !== live) appEl.classList.toggle('tool-live', live);
  // 隐藏过的 iframe 重新显示时，软件渲染下偶尔不重绘：强制一次重排
  void toolhostEl.offsetHeight;
}

/* 静默后台工具：config.json 写 "silent": true，启动时就挂起来。
 * 造一个不进 boards 的临时栏对象 —— 它只用来给 iframe 一个身份
 * （id / inst / cfg），不占标签、不参与切页、不会被序列化。 */
function bgHost() {
  let el = document.getElementById('toolbg');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toolbg';
    document.body.appendChild(el);
  }
  return el;
}

function mountSilentTools() {
  if (typeof toolCatalog === 'undefined' || !Array.isArray(toolCatalog)) return;
  toolCatalog.forEach((t) => {
    if (!t || !t.silent || !t.id) return;
    const key = 'bg:' + t.id;
    if (toolFramesById.has(key)) return;
    const bg = {
      id: key,
      name: t.name || t.id,
      silent: true,
      notes: [],
      tool: { id: t.id, inst: key }
    };
    try { mountToolFrame(bg, false); } catch (e) {}
  });
}

function unmountToolFrame(b, destroy) {
  if (!b) return;
  const rec = toolFramesById.get(b.id);
  const inst = rec ? rec.inst : (b.tool && b.tool.inst);
  if (rec) {
    if (destroy) {
      if (rec.frame.__tabsBar) { rec.frame.__tabsBar.remove(); rec.frame.__tabsBar = null; }
      NanoNoteTools.unbind(rec.frame);
      rec.frame.remove();
      toolFramesById.delete(b.id);
      if (inst) NanoNoteTools.forget(inst);
    } else {
      toolFrameOff(rec.frame);
      // 切走的工具页停掉轮询 / 绘制循环，别在后台跟当前页抢渲染
      try { if (rec.frame.contentWindow && rec.frame.contentWindow.nnSetActive) rec.frame.contentWindow.nnSetActive(false); } catch (e) {}
    }
  }
  // 只有「台面上已经没有别的工具页、当前栏也不是工具栏」时才收掉工具层。
  // 删除别人的工具栏时，当前栏的工具页必须原地不动 —— 否则工具层被收起来，
  // 底下的宿主内容（搜索框 / 便签列表）就顶上来，看着像内容页跳上去了。
  const stillVisible = toolhostEl.querySelector('.tool-frame:not(.tool-off)');
  const activeIsTool = typeof currentIsTool === 'function' && currentIsTool();
  if (!stillVisible && !activeIsTool) {
    toolhostEl.classList.remove('show');
    hideToolLoading();
  }
}

/* ---------- 标签渲染钩子 ---------- */

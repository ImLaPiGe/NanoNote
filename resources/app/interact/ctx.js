'use strict';

function showCtx(id, x, y) {
  ctxNoteId = id;
  lastActiveId = id;
  ctxSubEl.classList.remove('show');

  // 右键点在选中行上 → 菜单作用于整个选中集；否则只作用于这一条
  const n = byId(id);
  ctxIds = noteSel.has(id)
    ? Array.from(noteSel).filter((x) => !!byId(x))
    : [id];

  // 「保存为」只对便签文本开放，文件地址/网址不给
  const t = n ? detectType(n.text) : null;
  const isAddr = !!t && (t.id === 'file' || t.id === 'url');
  const sa = ctxEl.querySelector('[data-act="saveas"]');
  if (sa) sa.style.display = isAddr ? 'none' : '';

  const cp = ctxEl.querySelector('[data-act="copy"]');
  const tr = ctxEl.querySelector('[data-act="archive"]');
  const ck = ctxEl.querySelector('[data-act="check"]');
  // 「复制为新便签栏」只在多选时出现：一条便签摘成一栏没意义
  const tb = ctxEl.querySelector('[data-act="toboard"]');
  if (tb) {
    tb.style.display = ctxIds.length > 1 ? '' : 'none';
    tb.textContent = '复制为新便签栏 ' + ctxIds.length + ' 条';
  }
  // 「复制文件路径 / 打开文件路径」只对路径便签有意义（文件、快捷方式、文件夹都算）
  const paths = ctxIds
    .map((x) => byId(x))
    .filter((x) => !!x)
    .map((x) => pathTextOf(x.text))
    .filter((p) => !!p);
  const cpPath = ctxEl.querySelector('[data-act="copypath"]');
  const opPath = ctxEl.querySelector('[data-act="openpath"]');
  if (cpPath) {
    cpPath.style.display = paths.length ? '' : 'none';
    cpPath.textContent = '复制文件路径' + (paths.length > 1 ? ' ' + paths.length + ' 条' : '');
  }
  if (opPath) {
    opPath.style.display = paths.length ? '' : 'none';
    opPath.textContent = '在资源管理器中打开' + (paths.length > 1 ? ' ' + paths.length + ' 条' : '');
  }
  // 「全屏编辑」对所有便签都有意义；「用记事本打开」只有单文件路径说得通
  const feBtn = ctxEl.querySelector('[data-act="fulledit"]');
  if (feBtn) feBtn.style.display = n ? '' : 'none';
  const npBtn = ctxEl.querySelector('[data-act="notepad"]');
  if (npBtn) npBtn.style.display = paths.length === 1 ? '' : 'none';

  const suf = ctxIds.length > 1 ? ' ' + ctxIds.length + ' 条' : '';
  if (cp) cp.textContent = '复制' + suf;
  if (tr) tr.textContent = '归档' + suf;
  if (ck) {
    const allDone = ctxIds.length > 0 && ctxIds.every((x) => {
      const t = byId(x);
      return !!t && !!t.checked;
    });
    ck.textContent = (allDone ? '取消打钩' : '打钩') + suf;
  }

  // 工具贡献的菜单项要按便签类型过滤：图片便签上不该出现「用 Python 运行」
  if (window.filterCtxTools) window.filterCtxTools(n ? n.text : '');

  ctxEl.classList.add('show');
  const r = ctxEl.getBoundingClientRect();
  const px = Math.min(x, window.innerWidth - r.width - 6);
  const py = Math.min(y, window.innerHeight - r.height - 6);
  ctxEl.style.left = Math.max(4, px) + 'px';
  ctxEl.style.top = Math.max(4, py) + 'px';
}

function hideCtx() {
  ctxEl.classList.remove('show');
  ctxSubEl.classList.remove('show');
  const sa = ctxEl.querySelector('[data-act="saveas"]');
  if (sa) sa.classList.remove('open');
  ctxNoteId = '';
  if (window.hideTabCtx) hideTabCtx();
}

function showCtxSub() {
  ctxSubEl.replaceChildren();
  for (const ext of saveExts) {
    const b = document.createElement('button');
    b.className = 'ctx-item';
    b.dataset.ext = ext;
    b.textContent = ext;
    ctxSubEl.appendChild(b);
  }
  const sa = ctxEl.querySelector('[data-act="saveas"]');
  if (sa) sa.classList.add('open');

  ctxSubEl.classList.add('show');
  const r = ctxEl.getBoundingClientRect();
  const w = ctxSubEl.offsetWidth;
  const h = ctxSubEl.offsetHeight;
  let x = r.right - 1;
  let y = r.top;
  if (x + w > window.innerWidth - 4) x = r.left - w + 1;
  if (y + h > window.innerHeight - 4) y = Math.max(4, window.innerHeight - h - 4);
  ctxSubEl.style.left = Math.max(4, x) + 'px';
  ctxSubEl.style.top = Math.max(4, y) + 'px';
}

ctxEl.addEventListener('click', async (e) => {
  const btn = e.target.closest('.ctx-item');
  if (!btn) return;
  const n = byId(ctxNoteId);
  const act = btn.dataset.act;
  const ids = ctxIds.slice();
  if (act === 'saveas') { showCtxSub(); return; }
  hideCtx();
  if (!n) return;
  clearNoteSel();
  if (act === 'fulledit') {
    if (typeof openCodeEditor === 'function') openCodeEditor(n);
    return;
  }
  if (act === 'notepad') {
    const p = pathTextOf(n.text);
    if (!p) return;
    api.execStart({ reqId: 'np' + Date.now().toString(36), cmd: 'notepad', args: [p] })
      .then((r) => { if (!r || !r.ok) toastMsg('打开记事本失败：' + ((r && r.error) || '未知错误')); })
      .catch(() => toastMsg('打开记事本失败'));
    return;
  }
  if (act === 'check') {
    if (!ids.length) return;
    const allDone = ids.every((x) => {
      const t = byId(x);
      return !!t && !!t.checked;
    });
    mark(allDone ? '取消打钩' : '打钩');
    ids.forEach((x) => {
      const t = byId(x);
      if (t && t.checked === allDone) { t.checked = !allDone; paintRow(t); }
    });
    save();
    toastMsg((allDone ? '已取消打钩 ' : '已打钩 ') + ids.length + ' 条');
    return;
  }
  if (act === 'copy') {
    if (ids.length > 1) {
      const list = ids.map((id) => byId(id)).filter((x) => x && x.text);
      const text = list.map((x) => x.text).join('\n');
      await stashClipboard(text);
      await api.copy(text);
      toastMsg('已复制 ' + list.length + ' 条');
    } else {
      await copyText(n.text);
    }
    return;
  }
  if (act === 'copypath') {
    const list = ids.map((x) => byId(x)).map((x) => (x ? pathTextOf(x.text) : '')).filter((p) => !!p);
    if (!list.length) return;
    const text = list.join('\n');
    await stashClipboard(text);
    await api.copy(text);
    toastMsg('已复制 ' + list.length + ' 条路径');
    return;
  }
  if (act === 'openpath') {
    const list = ids.map((x) => byId(x)).map((x) => (x ? pathTextOf(x.text) : '')).filter((p) => !!p);
    if (!list.length) return;
    // 只调出资源管理器：目录直接打开、文件打开所在文件夹并选中，不用默认程序跑文件
    // 一次最多处理 8 个：批量选中全是文件时不要把桌面炸开
    const open = list.slice(0, 8);
    let bad = 0;
    for (const p of open) {
      let ok = false;
      try { ok = await api.revealPath(p); } catch (e) { ok = false; }
      if (!ok) bad++;
    }
    if (bad) toastMsg('已在资源管理器打开 ' + (open.length - bad) + ' 个，' + bad + ' 个找不到（路径可能已失效）');
    else if (open.length > 1) toastMsg('已在资源管理器打开 ' + open.length + ' 个');
    return;
  }
  if (act === 'toboard') {
    const list = ids.map((x) => byId(x)).filter((t) => !!t);
    // 按列表里的先后排，不按点击先后：复制出来的新栏和眼前这份顺序一致
    const order = new Map(notes.map((x, i) => [x.id, i]));
    list.sort((a, b) => (order.has(a.id) ? order.get(a.id) : 0) - (order.has(b.id) ? order.get(b.id) : 0));
    if (list.length > 1) copyNotesToNewBoard(list);
    return;
  }
  if (act === 'archive') {
    if (ids.length > 1) {
      mark('归档');
      ids.forEach((id) => moveOut(id, archive, true));
      toastMsg('已归档 ' + ids.length + ' 条');
    } else {
      archiveNote(n.id);
    }
    return;
  }
});

// 二级菜单：选后缀 → 存文件
ctxSubEl.addEventListener('click', async (e) => {
  const b = e.target.closest('.ctx-item');
  if (!b) return;
  const n = byId(ctxNoteId);
  const ext = b.dataset.ext || '.txt';
  hideCtx();
  if (!n) return;
  let r = null;
  try { r = await api.saveAs({ text: n.text, ext, name: suggestFileName(n.text) }); } catch (err) { r = null; }
  if (r && r.ok) toastMsg('已保存');
  else if (r && r.reason === 'write') toastMsg('保存失败');
  else if (r && r.reason === 'bad-ext') toastMsg('后缀不合法');
});

function suggestFileName(text) {
  const first = String(text || '').split('\n')[0].trim();
  const s = first.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, 24) : '便签';
}

/* ==================================================================== *
 *  事件
 * ==================================================================== */
/* 悬停整条图片便签。
 * 关键：移到非图片行时不能碰 bgHideTimer，否则刚排好的收起会被取消。 */
listEl.addEventListener('mouseover', (e) => {
  const p = imgPathOf(e.target);
  if (!p) return;                       // 文本行：让 mouseout 排的收起照常发生
  clearTimeout(bgHideTimer);
  if (bgCur === p || bgTimerPath === p) return;
  clearTimeout(bgTimer);
  bgTimerPath = p;
  // 已有图在显示 → 先淡出，再快速换成新图；首次进入才用长一点的防误触延迟
  if (bgCur) appEl.style.setProperty('--bg-on', '0');
  const wait = bgCur ? 90 : 150;
  bgTimer = setTimeout(() => {
    bgTimerPath = '';
    showAppBg(p);
  }, wait);
});
listEl.addEventListener('mouseout', (e) => {
  const p = imgPathOf(e.target);
  if (!p) return;
  const to = e.relatedTarget;
  // 还在同一条便签里移动，不算离开
  if (to && to.closest && to.closest('.row') === e.target.closest('.row')) return;
  clearTimeout(bgTimer);
  bgTimerPath = '';
  bgTimer = 0;
  clearTimeout(bgHideTimer);
  bgHideTimer = setTimeout(() => { if (bgCur === p) hideAppBg(); }, 90);
});

/* 兜底：只盯 list 的 mouseout 会漏掉「鼠标直接出窗口」「行被删掉」等情况 */
appEl.addEventListener('mouseleave', () => {
  clearTimeout(bgTimer);
  clearTimeout(bgHideTimer);
  bgTimerPath = '';
  if (bgCur) hideAppBg();
});
window.addEventListener('blur', () => { if (bgCur) hideAppBg(); });
listEl.addEventListener('scroll', () => { if (bgCur) hideAppBg(); }, { passive: true });

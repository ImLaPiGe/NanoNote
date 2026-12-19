'use strict';

let dragExported = false;

function outOfWindow(ev) {
  /* 出窗口多少算「拖出去」。不能大：窗口最大化时下边只剩任务栏那点高度，
   * 80px 就永远触发不了。24px 足够跟「在窗口里排序」区分开 —— 想排序的人
   * 不会把鼠标拖到窗口外面去。 */
  const PAD = 24;
  return ev.clientX < -PAD || ev.clientY < -PAD ||
    ev.clientX > window.innerWidth + PAD || ev.clientY > window.innerHeight + PAD;
}

function dragFileName(n, i) {
  let base = String(n.text || '').split('\n')[0].trim();
  // 整行就是个路径（E:\work\a.py）时只留最后一段，别把盘符也拖到桌面
  if (base.indexOf(' ') < 0 && /^(?:[A-Za-z]:[\\/]|[\\/]|\.{1,2}[\\/])/.test(base)) {
    const seg = base.split(/[\\/]/).filter(Boolean);
    if (seg.length > 1) base = seg[seg.length - 1];
  }
  base = base.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!base) base = '便签 ' + (i + 1);
  let ext = '';
  try {
    const e = extOf(n.text);
    if (e && /^[A-Za-z0-9]{1,10}$/.test(e)) ext = '.' + e.toLowerCase();
  } catch (err) {}
  // 文本本身就是路径（E:\work\a.py）时别再加一遍后缀
  if (ext && base.toLowerCase().endsWith(ext)) return base;
  return base + (ext || '.txt');
}

/* 正文本身是不是一个本地路径（文件 / 文件夹便签）。
 * 这类便签必须走「复制真实文件」，不能当成文本复制出去。 */
function looksLikePath(text) {
  const raw = String(text == null ? '' : text).trim().replace(/^["']|["']$/g, '').trim();
  if (!raw || raw.length > 260) return false;
  if (raw.indexOf('\n') >= 0 || raw.indexOf('\r') >= 0) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return false;
  return /^(?:[A-Za-z]:[\\/]|\\\\|[\\/]|\.{1,2}[\\/])/.test(raw);
}

function exportDragOut() {
  const d = dragNote;
  if (!d || dragExported) return;
  dragExported = true;

  const items = d.group.map((i, k) => {
    const n = byId(d.geo[i].id);
    return n ? { name: dragFileName(n, k), text: n.text } : null;
  }).filter(Boolean);

  // 先把排序的视觉状态收干净，不然拖放结束后会留一堆 transform
  endNoteDrag();
  listEl.classList.remove('drag-live');
  $('tabs').classList.remove('drag-live');
  document.querySelectorAll('.tab.dragover').forEach((t) => t.classList.remove('dragover'));
  suppressClick = true;
  setTimeout(() => { suppressClick = false; }, 60);

  if (!items.length) return;
  // 全空的便签拖出去只会得到 0 字节文件，先拦一下，别让人以为又出 bug 了
  if (!items.some((it) => String(it.text == null ? '' : it.text).length)) {
    toastMsg('便签是空的，拖出去也是空文件');
    return;
  }

  /* 纯文本便签：不超过阈值就复制文字，别在桌面留一个 .txt。
   * 文件 / 文件夹便签（正文本身是路径）永远走真实文件复制。
   * 阈值 0 = 关掉这个行为，全部按文件拖出。 */
  const lim = (typeof dragTextMax === 'number') ? dragTextMax : 0;
  const plain = items.filter((it) => !looksLikePath(it.text));
  const body = plain.map((it) => String(it.text == null ? '' : it.text)).join('\n');
  if (lim > 0 && plain.length === items.length && body.length <= lim) {
    try { api.copy(body); } catch (e) {}
    toastMsg(items.length > 1 ? '已复制 ' + items.length + ' 条文本' : '已复制文本（未生成文件）');
    return;
  }

  try { api.dragExport({ items }); } catch (e) {}
  toastMsg(items.length > 1 ? '拖出 ' + items.length + ' 个' : '拖出为文件 / 文件夹');
}

function startNoteDrag(row) {
  const geo = rowGeo();
  const from = geo.findIndex((g) => g.el === row);
  if (from < 0) return;
  const n = byId(row.dataset.id);

  // 框选中的行整组走；没选中时退回打钩组
  let group = [from];
  let ids = noteSel.has(row.dataset.id) ? Array.from(noteSel) : [];
  if (!ids.length && n && n.checked) {
    ids = notes.filter((x) => x.checked && !x.hidden).map((x) => x.id);
  }
  if (ids.length > 1) {
    const idx = [];
    geo.forEach((g, i) => { if (ids.indexOf(g.id) >= 0) idx.push(i); });
    // 只处理连续的一段；跳着选时按单条拖，避免让位计算错乱
    const contiguous = idx.every((v, k) => k === 0 || v === idx[k - 1] + 1);
    if (idx.length > 1 && contiguous) group = idx;
  }

  dragNote = {
    id: row.dataset.id, el: row, geo, from, to: from, start: 0,
    snap: snapState(), group
  };
  dragHint(true);
  group.forEach((i) => geo[i].el.classList.add('dragging'));
  geo.forEach((g, i) => { if (group.indexOf(i) < 0) g.el.classList.add('shift'); });
}

/* 拖动时贴在窗口底部的小提示。不写进 index.html，用完就删，
 * 免得在没拖动的 99% 时间里多一个节点参与布局。 */
let dragHintEl = null;

function dragHint(on) {
  if (!on) {
    if (dragHintEl) { dragHintEl.remove(); dragHintEl = null; }
    return;
  }
  if (dragHintEl || !document.body) return;
  dragHintEl = document.createElement('div');
  dragHintEl.className = 'drag-hint';
  dragHintEl.textContent = '拖到窗口外松手 → 存成文件 / 文件夹';
  document.body.appendChild(dragHintEl);
}

function endNoteDrag() {
  if (!dragNote) return null;
  const d = dragNote;
  dragNote = null;
  dragHint(false);
  if (noteRaf) { cancelAnimationFrame(noteRaf); noteRaf = 0; }
  d.geo.forEach((g) => {
    g.el.classList.remove('dragging');
    g.el.classList.remove('shift');
    g.el.style.transform = '';
  });
  return d;
}

listEl.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || e.shiftKey) return;
  if (editing || query) return;
  if (e.target.closest('.cb, .del')) return;
  const row = e.target.closest('.row');
  if (!row || inTailZone(e, row)) return;
  // 普通拖动 = 排序；Alt + 拖动文字 = 选文本（可拖到串口发送区）
  if (e.altKey && onTextChar(e.clientX, e.clientY)) return;
  const y0 = e.clientY, x0 = e.clientX;
  let on = false;
  const begin = (ev) => {
    if (on) return;
    if (Math.abs(ev.clientY - y0) < 4 && Math.abs(ev.clientX - x0) < 4) return;
    on = true;
    dragExported = false;
    startNoteDrag(row);
    if (dragNote) {
      dragNote.start = ev.clientY;
      notePointerY = ev.clientY;
      suppressClick = true;
      listEl.classList.add('drag-live');
      $('tabs').classList.add('drag-live');
    }
  };
  const move = (ev) => {
    begin(ev);
    if (!dragNote || dragNote.el !== row) return;
    // 拖出窗口：转成系统原生拖放（桌面 / 资源管理器 / 其他应用）
    if (outOfWindow(ev)) { exportDragOut(); return; }
    notePointerY = ev.clientY;
    if (!noteRaf) noteRaf = requestAnimationFrame(paintNoteDrag);
    // 拖到标签上时给落点提示
    const el = document.elementFromPoint(ev.clientX, ev.clientY);
    const tab = el && el.closest ? el.closest('.tab') : null;
    document.querySelectorAll('.tab.dragover').forEach((t) => {
      if (!tab || t !== tab) t.classList.remove('dragover');
    });
    if (tab && tab.dataset.id && tab.dataset.id !== activeId) tab.classList.add('dragover');
  };
  const up = (ev) => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    if (!on) return;
    const d = endNoteDrag();
    listEl.classList.remove('drag-live');
    $('tabs').classList.remove('drag-live');
    document.querySelectorAll('.tab.dragover').forEach((t) => t.classList.remove('dragover'));
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 40);
    if (!d) return;

    const el = document.elementFromPoint(ev.clientX, ev.clientY);
    const tab = el && el.closest ? el.closest('.tab') : null;
    if (tab && tab.dataset.id && tab.dataset.id !== activeId) {
      const tb = boardOf(tab.dataset.id);
      // 拖到工具标签 = 把文本交给工具（串口进发送区），便签原地保留，不做任何移动
      if (tb && isToolBoard(tb)) {
        const text = d.group
          .map((i) => { const n = byId(d.geo[i].id); return n ? n.text : ''; })
          .filter(Boolean).join('\n');
        const inst = toolInstOf(tb.id);
        if (text && inst && window.NanoNoteTools) {
          NanoNoteTools.drop(inst, text);
          toastMsg('已发送 ' + d.group.length + ' 条到「' + tb.name + '」');
          // 切过去让人立刻看到发送区里的内容
          setTimeout(() => { if (boardOf(tb.id)) switchBoard(tb.id); }, 80);
        }
        return;
      }
      const moving = d.group.map((i) => d.geo[i].id);
      moving.forEach((id, k) => moveNoteToBoard(id, tab.dataset.id, k > 0));
      if (moving.length > 1) toastMsg('已移动 ' + moving.length + ' 条');
      return;
    }

    // 组原本的插入位次（在「抽掉整组」后的序列里）
    const gset = new Set(d.group);
    const origTo = d.geo.slice(0, d.group[0]).filter((_, i) => !gset.has(i)).length;
    if (d.to === origTo) return;

    pushSnapshot('调整顺序', d.snap);
    const moving = d.group.map((i) => d.geo[i].id);
    const rest = notes.map((n) => n.id).filter((id) => moving.indexOf(id) < 0);
    const next = rest.slice(0, d.to).concat(moving, rest.slice(d.to));
    notes.sort((a, b) => next.indexOf(a.id) - next.indexOf(b.id));
    renderList();
    save();
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
});

/* 点一下没拖动：走原来的点击逻辑（进编辑 / 勾选 / 删除） */

window.addEventListener('mousemove', (e) => {
  if (!mq) return;
  mq.px = e.clientX;
  mq.py = e.clientY;
  const dx = e.clientX - mq.x0;
  const dy = e.clientY - mq.y0;
  if (Math.abs(dx) > 3 || Math.abs(dy) > 3) mq.moved = true;
  updateMq(Math.min(e.clientX, mq.x0), Math.min(e.clientY, mq.y0), Math.abs(dx), Math.abs(dy));
});

/* 收尾。正常拖拽由 mouseup 调；自由框选（右键菜单起手）由确认点击调 */

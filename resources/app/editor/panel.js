'use strict';

const RESTORE_SVG = '<svg viewBox="0 0 24 24"><path d="M4 10a8 8 0 1 1 2.3 6.4"/><path d="M4 4.5V10h5.5"/></svg>';
const TRASH_SVG = '<svg viewBox="0 0 24 24"><path d="M5 7h14M9.5 7V4.8h5V7"/><path d="M7 7l.9 12.2h8.2L17 7"/></svg>';

function dayLabel(ts) {
  const d = new Date(ts);
  const now = new Date();
  const same = (a, b) => a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (same(d, now)) return '今天';
  if (same(d, new Date(now.getTime() - 86400000))) return '昨天';
  const y = d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + '年';
  return y + (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

function clockLabel(ts) {
  const d = new Date(ts);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

/* 已删除的便签栏：按日期分组，每栏显示 名称 / 条数 / 时间 */
function renderBoardArchive() {
  if (!boardArchive.length) return;
  const wrap = document.createElement('div');
  wrap.className = 'bar-wrap';

  const head = document.createElement('div');
  head.className = 'bar-head';
  head.textContent = '已删除的便签栏';
  wrap.appendChild(head);

  const groups = new Map();
  // 工具栏永远不进归档，历史误归档的记录这里也一律跳过
  boardArchive.filter((g) => !(g && g.tool && g.tool.id))
    .slice().sort((a, b) => b.at - a.at).forEach((g) => {
      const k = dayLabel(g.at);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(g);
    });

  groups.forEach((items, day) => {
    const gh = document.createElement('div');
    gh.className = 'bar-day';
    gh.textContent = day + ' · ' + items.length + ' 个';
    wrap.appendChild(gh);

    items.forEach((g) => {
      const row = document.createElement('div');
      row.className = 'barow';
      row.dataset.kind = 'board';
      row.dataset.id = g.id;
      row.innerHTML =
        '<div class="bmain"><div class="bname"></div><div class="bmeta"></div></div>' +
        '<div class="acts">' +
        '<button class="tool" title="恢复整个便签栏">' + RESTORE_SVG + '</button>' +
        '<button class="tool danger" title="彻底删除">' + TRASH_SVG + '</button></div>';
      row.querySelector('.bname').textContent = g.name;
      row.querySelector('.bmeta').textContent = g.notes.length + ' 条 · ' + clockLabel(g.at);

      const btns = row.querySelectorAll('.acts .tool');
      btns[0].addEventListener('click', () => archApply('board', g.id, true, false));
      btns[1].addEventListener('click', () => archApply('board', g.id, false, false));

      wrap.appendChild(row);
    });
  });

  archListEl.appendChild(wrap);
}

/* 空便签栏：整栏归档进来、但一条便签都没有的记录。
 * 「清除空便签栏」按钮就按这个数决定要不要露面。 */
function emptyBoardArchCount() {
  return boardArchive.filter((g) => g && !(g.tool && g.tool.id) && !((g.notes || []).length)).length;
}

function syncArchCleanBtn() {
  const b = $('arch-clean');
  if (!b) return;
  const n = emptyBoardArchCount();
  const on = pane === 'archive' && n > 0;
  b.style.display = on ? '' : 'none';
  if (on) b.title = '清除空便签栏（' + n + ' 个）';
}

function renderPanel() {
  archListEl.replaceChildren();
  archSel.clear();
  updateBulkBar();
  syncArchCleanBtn();

  if (pane === 'archive') renderBoardArchive();

  const list = pane === 'trash' ? trash : archive;

  if (!list.length) {
    if (pane === 'trash' || !boardArchive.length) {
      const d = document.createElement('div');
      d.className = 'arch-empty';
      d.textContent = '空';
      archListEl.appendChild(d);
    }
    return;
  }

  if (pane === 'archive' && boardArchive.length) {
    const sep = document.createElement('div');
    sep.className = 'arch-sep';
    sep.textContent = '归档的便签';
    archListEl.appendChild(sep);
  }

  for (const a of list) {
    const row = document.createElement('div');
    row.className = 'arow';
    row.dataset.kind = 'note';
    row.dataset.id = a.id;
    row.innerHTML = '<div class="at"></div><div class="acts">' +
      '<button class="tool" title="恢复">' + RESTORE_SVG + '</button>' +
      '<button class="tool danger" title="彻底删除">' + TRASH_SVG + '</button></div>';
    row.querySelector('.at').textContent = a.text;

    const btns = row.querySelectorAll('.acts .tool');
    btns[0].addEventListener('click', () => archApply('note', a.id, true, false));
    btns[1].addEventListener('click', () => archApply('note', a.id, false, false));
    archListEl.appendChild(row);
  }
}

/* ==================================================================== *
 *  复制 / 粘贴 / 打开
 * ==================================================================== */

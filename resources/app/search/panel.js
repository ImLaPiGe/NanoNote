'use strict';

function spIsOpen() {
  return !!(spPanelEl && !spPanelEl.hidden);
}

function spHasHits() {
  return !!(spQuery && spHits.length);
}

function spHide() {
  if (spPanelEl) spPanelEl.hidden = true;
}

function spTagOf(h) {
  if (h.type === 'boardName') return '便签栏';
  if (h.type === 'tool') return '工具';
  if (h.type === 'barch') return '栏归档';
  if (h.type === 'archive') return h.boardName ? h.boardName : '归档';
  if (h.type === 'trash') return h.boardName ? h.boardName : '垃圾站';
  return h.boardName || '';
}

/* chip 列表：全部 + 有命中的分组 */
function spBuildChips() {
  const counts = {};
  for (const h of spHits) counts[h.group] = (counts[h.group] || 0) + 1;
  const defs = [{ key: 'all', label: '全部', n: spHits.length }];
  for (const g of SP_GROUPS) {
    if (counts[g.key]) defs.push({ key: g.key, label: g.label, n: counts[g.key] });
  }
  let ok = false;
  for (const d of defs) if (d.key === spGroupKey) ok = true;
  if (!ok) spGroupKey = 'all';
  return defs;
}

function spPaintSel() {
  if (!spBodyEl) return;
  const prev = spBodyEl.querySelector('.sp-hit.on');
  if (prev) prev.classList.remove('on');
  if (spSel < 0 || spSel >= spFlat.length) return;
  const el = spBodyEl.querySelector('.sp-hit[data-i="' + spSel + '"]');
  if (!el) return;
  el.classList.add('on');
  if (el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
}

/* 重画面板（不动检索结果，切 chip 时复用） */
function spPaint() {
  if (!spPanelEl || !spBodyEl || !spChipsEl) return;
  const defs = spBuildChips();
  spChipKeys = defs.map((d) => d.key);

  spChipsEl.replaceChildren();
  const chipFrag = document.createDocumentFragment();
  for (const d of defs) {
    const c = document.createElement('button');
    c.className = 'sp-chip' + (d.key === spGroupKey ? ' on' : '');
    c.dataset.group = d.key;
    c.textContent = d.label + ' ' + d.n;
    chipFrag.appendChild(c);
  }
  spChipsEl.appendChild(chipFrag);

  if (spSumEl) {
    const shown = spHits.filter((h) => spGroupKey === 'all' || h.group === spGroupKey).length;
    let txt = '全部数据 · 命中 ' + spTotal + ' 条';
    if (spTotal > shown) txt += '（显示 ' + shown + ' 条）';
    spSumEl.textContent = txt;
  }

  spBodyEl.replaceChildren();
  spFlat = [];
  if (!spHits.length) {
    const d = document.createElement('div');
    d.className = 'sp-empty';
    d.textContent = '无匹配';
    spBodyEl.appendChild(d);
    spSel = -1;
    return;
  }

  const frag = document.createDocumentFragment();
  let idx = 0;
  for (const g of SP_GROUPS) {
    if (spGroupKey !== 'all' && spGroupKey !== g.key) continue;
    const items = spHits.filter((h) => h.group === g.key);
    if (!items.length) continue;
    const gh = document.createElement('div');
    gh.className = 'sp-group-h';
    gh.textContent = g.label + ' · ' + items.length;
    frag.appendChild(gh);
    for (const h of items) {
      const row = document.createElement('div');
      row.className = 'sp-hit';
      row.dataset.i = String(idx);
      const tag = document.createElement('span');
      tag.className = 'sp-tag';
      tag.textContent = spTagOf(h);
      const txt = document.createElement('span');
      txt.className = 'sp-txt';
      const line = spClip(h.metaHit ? h.metaHit : h.text, spTokens);
      txt.innerHTML = spHighlight(line, spTokens);
      txt.title = String(h.text || '') + (h.metaHit ? '\n' + h.metaHit : '');
      row.appendChild(tag);
      row.appendChild(txt);
      frag.appendChild(row);
      spFlat.push(h);
      idx++;
    }
  }
  // 被 max 截断时给尾行提示，避免用户以为就这么多
  if (spTotal > spHits.length) {
    const more = document.createElement('div');
    more.className = 'sp-empty';
    more.textContent = '还有 ' + (spTotal - spHits.length) + ' 条未显示，请细化关键词';
    frag.appendChild(more);
  }
  spBodyEl.appendChild(frag);
  if (spSel >= spFlat.length) spSel = spFlat.length ? 0 : -1;
  spPaintSel();
}

/**
 * 面板入口：由 applyFilter() 每次调用，也由宿主手动调用。
 * @param {string} [rawQ] 缺省读 searchEl.value
 */
function renderSearchPanel(rawQ) {
  if (!spPanelEl) return;
  const raw = String(rawQ == null ? searchEl.value : rawQ);
  const q = raw.trim();
  spQuery = q;
  if (!q || spEditingNow()) {
    spHits = [];
    spFlat = [];
    spTotal = 0;
    spSel = -1;
    spHide();
    return;
  }
  const r = searchAll(q);
  spTokens = r.tokens;
  spHits = r.hits;
  spTotal = r.total;
  spSel = spHits.length ? 0 : -1;
  spPaint();
  spPanelEl.hidden = false;
}

/* 宿主（notes.js / editor.js）清了输入但没走 applyFilter 时，把面板同步收起来 */
function spSyncPanel() {
  if (!spPanelEl) return;
  const raw = String(searchEl.value || '').trim();
  if (!raw) {
    if (spIsOpen() || spQuery) {
      spQuery = '';
      spHits = [];
      spFlat = [];
      spTotal = 0;
      spSel = -1;
      spHide();
    }
    return;
  }
  if (raw !== spQuery) renderSearchPanel(searchEl.value);
}

/* ==================================================================== *
 *  键盘导航（events.js 在 searchEl 的 keydown 里转过来）
 * ==================================================================== */
function spFlash(el) {
  if (!el) return;
  el.classList.remove('sp-flash');
  void el.offsetWidth;         // 强制回流，动画才会重播
  el.classList.add('sp-flash');
  setTimeout(() => { el.classList.remove('sp-flash'); }, 1300);
}

/* 复位搜索态：清输入 + 重算（等价于用户按 Esc），保证目标行不再 hidden */

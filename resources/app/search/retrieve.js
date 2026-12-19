'use strict';

let spQuery = '';      // 面板自己的关键词（trim 后的原始大小写）
let spTokens = [];     // 小写分词
let spHits = [];       // 全部命中（已排序、已按 max 截断）
let spTotal = 0;       // 截断前的总数
let spFlat = [];       // 当前分组过滤后、按渲染顺序排列的命中
let spSel = -1;        // spFlat 里的选中下标
let spGroupKey = 'all';// 当前分组 chip
let spChipKeys = [];   // 当前可用的 chip key 顺序，Tab 循环用
let spTimer = 0;
const spCache = new Map();   // id -> { t: 原文, l: 小写 }，靠原文比对自动失效

const spPanelEl = document.getElementById('searchpanel');
const spSumEl = document.getElementById('sp-sum');
const spChipsEl = document.getElementById('sp-chips');
const spBodyEl = document.getElementById('sp-body');

/* 分组定义：面板按这个顺序渲染，Tab 也按这个顺序循环 */
const SP_GROUPS = [
  { key: 'cur', label: '当前栏' },
  { key: 'other', label: '其它栏' },
  { key: 'archive', label: '归档' },
  { key: 'trash', label: '垃圾站' },
  { key: 'barch', label: '栏归档' },
  { key: 'bname', label: '栏名' },
  { key: 'tool', label: '工具' },
  { key: 'meta', label: '附加信息' }
];

/* ==================================================================== *
 *  基础工具
 * ==================================================================== */
function spLowerOf(id, text) {
  const t = String(text == null ? '' : text);
  if (!id) return t.toLowerCase();
  const c = spCache.get(id);
  if (c && c.t === t) return c.l;             // 同一个字符串引用/内容 → 直接复用
  const l = t.toLowerCase();
  if (spCache.size > 20000) spCache.clear();  // 硬上限，别让缓存无限长
  spCache.set(id, { t, l });
  return l;
}

/* 多词 AND + 位置加权；任一 token 没命中直接返回 0 */
function spScore(text, tokens) {
  const t = String(text == null ? '' : text).toLowerCase();
  if (!t) return 0;
  let score = 0;
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    const idx = t.indexOf(tk);
    if (idx < 0) return 0;
    if (t === tk) score += 100;
    else if (idx === 0) score += 60;
    else score += 40 - Math.min(30, idx);
    let c = 0;
    let p = -1;
    while ((p = t.indexOf(tk, p + 1)) >= 0) c++;
    score += Math.min(10, c * 2);
  }
  score -= Math.min(20, (t.length / 100) | 0);  // 长文本略降权
  return score > 0 ? score : 1;
}

function spBoardName(id) {
  const b = (typeof boardOf === 'function') ? boardOf(id) : null;
  return (b && b.name) || '';
}

/* meta 里的可检索值：只取标量，键名带上便于人看 */
function spMetaText(meta) {
  if (!meta || typeof meta !== 'object') return '';
  const parts = [];
  for (const k in meta) {
    const v = meta[k];
    if (v == null) continue;
    const ty = typeof v;
    if (ty === 'string' || ty === 'number' || ty === 'boolean') parts.push(k + ': ' + String(v));
  }
  return parts.join(' · ');
}

/* 命中片段：命中位置太靠后就把前面截掉，免得单行省略号把关键词吃掉 */
function spClip(raw, tokens) {
  const s = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const low = s.toLowerCase();
  let idx = -1;
  for (let i = 0; i < tokens.length; i++) {
    const p = low.indexOf(tokens[i]);
    if (p >= 0 && (idx < 0 || p < idx)) idx = p;
  }
  if (idx <= 40) return s;
  return '…' + s.slice(Math.max(0, idx - 20));
}

/* 多词高亮：单趟扫描取最左命中，输出仍走 esc() 转义 */
function spHighlight(text, tokens) {
  const s = String(text == null ? '' : text);
  const list = (tokens || []).filter(Boolean);
  if (!list.length) return esc(s);
  const low = s.toLowerCase();
  const out = [];
  let i = 0;
  while (i < s.length) {
    let best = -1;
    let bestLen = 0;
    for (let x = 0; x < list.length; x++) {
      const p = low.indexOf(list[x], i);
      if (p < 0) continue;
      if (best < 0 || p < best || (p === best && list[x].length > bestLen)) {
        best = p;
        bestLen = list[x].length;
      }
    }
    if (best < 0) { out.push(esc(s.slice(i))); break; }
    if (best > i) out.push(esc(s.slice(i, best)));
    out.push('<mark>' + esc(s.slice(best, best + bestLen)) + '</mark>');
    i = best + bestLen;
  }
  return out.join('');
}

function spEditingNow() {
  return (typeof editing !== 'undefined' && !!editing) ||
         (typeof edNote !== 'undefined' && !!edNote);
}

/* ==================================================================== *
 *  检索层
 * ==================================================================== */

/* 收集全部命中。返回数组，未截断；排序在这里一次做完。 */
function spCollect(tokens, cfg) {
  const out = [];
  const curId = (typeof activeId === 'string') ? activeId : '';
  const liveId = (typeof lastActiveId === 'string') ? lastActiveId : '';

  const bump = (h) => {
    if (h.boardId && h.boardId === curId) h.score += 10;       // 当前栏优先
    if (h.type === 'note' && h.id && h.id === liveId) h.score += 5;
    if (h.type === 'trash') h.score -= 5;
    if (h.type === 'barch' || h.type === 'barchNote') h.score -= 5;
    out.push(h);
  };

  // 1) 各栏便签正文（工具栏没有便签内容，跳过）
  for (const b of boards) {
    if (b.tool && b.tool.id) continue;
    const bn = b.name || '';
    for (const n of (b.notes || [])) {
      const text = String(n.text || '');
      const base = spScore(spLowerOf(n.id, text), tokens);
      if (base) {
        bump({
          type: 'note',
          group: b.id === curId ? 'cur' : 'other',
          boardId: b.id, boardName: bn, id: n.id,
          text, at: 0, score: base, metaHit: ''
        });
        continue;
      }
      if (!cfg.includeMeta) continue;
      const mt = spMetaText(n.meta);
      if (!mt) continue;
      const ms = spScore(mt, tokens);
      if (!ms) continue;
      bump({
        type: 'note',
        group: 'meta',
        boardId: b.id, boardName: bn, id: n.id,
        text, at: 0, score: ms, metaHit: mt
      });
    }
  }

  // 2) 归档 / 垃圾站 / 栏归档
  if (cfg.includeArchive) {
    for (const a of archive) {
      const s = spScore(a.text, tokens);
      if (s) bump({
        type: 'archive', group: 'archive',
        boardId: a.boardId || '', boardName: spBoardName(a.boardId),
        id: a.id, text: String(a.text || ''), at: a.at || 0, score: s, metaHit: ''
      });
    }
    for (const a of trash) {
      const s = spScore(a.text, tokens);
      if (s) bump({
        type: 'trash', group: 'trash',
        boardId: a.boardId || '', boardName: spBoardName(a.boardId),
        id: a.id, text: String(a.text || ''), at: a.at || 0, score: s, metaHit: ''
      });
    }
    for (const g of boardArchive) {
      const gname = String(g.name || '');
      const gs = spScore(gname, tokens);
      if (gs) bump({
        type: 'barch', group: 'barch',
        boardId: g.id, boardName: gname, id: g.id,
        text: gname, at: g.at || 0, score: gs, metaHit: ''
      });
      for (const n of (g.notes || [])) {
        const ns = spScore(n.text, tokens);
        if (!ns) continue;
        bump({
          type: 'barchNote', group: 'barch',
          boardId: g.id, boardName: gname, id: n.id,
          text: String(n.text || ''), at: g.at || 0, score: ns, metaHit: ''
        });
      }
    }
  }

  // 3) 便签栏名称
  if (cfg.includeBoardName) {
    for (const b of boards) {
      const name = String(b.name || '');
      const s = spScore(name, tokens);
      if (!s) continue;
      bump({
        type: 'boardName', group: 'bname',
        boardId: b.id, boardName: name, id: b.id,
        text: name, at: 0, score: s, metaHit: ''
      });
    }
  }

  /* 4) 工具名：扫到就能搜到，不管有没有打开过。
   * 回车直接新建一个该工具栏（和「新建工具」菜单同一个动作）。 */
  if (typeof toolCatalog !== 'undefined' && Array.isArray(toolCatalog)) {
    for (const t of toolCatalog) {
      const nm = String(t.name || t.id || '');
      const s = spScore(nm, tokens);
      if (!s) continue;
      bump({
        type: 'tool', group: 'tool',
        boardId: '', boardName: '工具', id: t.id,
        text: nm, at: 0, score: s, metaHit: ''
      });
    }
  }

  const rank = { note: 0, meta: 0, archive: 1, trash: 1, tool: 1, barchNote: 2, barch: 2, boardName: 3 };
  out.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const ra = rank[a.type] == null ? 9 : rank[a.type];
    const rb = rank[b.type] == null ? 9 : rank[b.type];
    if (ra !== rb) return ra - rb;
    return String(a.text).localeCompare(String(b.text));
  });
  return out;
}

/**
 * 全库检索入口。
 * @param {string} rawQ  原始关键词（允许空格分词，多词 AND）
 * @param {object} [opts] 覆盖 spCfg 的范围开关 / 上限
 * @returns {{total:number, hits:Array, tokens:string[]}}
 */
function searchAll(rawQ, opts) {
  const cfg = Object.assign({}, spCfg, opts || {});
  const tokens = String(rawQ == null ? '' : rawQ).trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return { total: 0, hits: [], tokens: [] };
  const all = spCollect(tokens, cfg);
  const max = Math.max(1, Math.min(1000, Number(cfg.max) || 200));
  return { total: all.length, hits: all.slice(0, max), tokens };
}

/* ==================================================================== *
 *  面板
 * ==================================================================== */

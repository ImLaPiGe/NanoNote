'use strict';

/* ==================================================================== *
 *  文本处理
 * ==================================================================== */
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ESC[c]);

function highlightHTML(text, q) {
  const t = String(text || '');
  if (!q) return esc(t);
  const lower = t.toLowerCase();
  const ql = q.toLowerCase();
  let out = '';
  let i = 0;
  while (true) {
    const idx = lower.indexOf(ql, i);
    if (idx < 0) { out += esc(t.slice(i)); break; }
    out += esc(t.slice(i, idx)) + '<mark>' + esc(t.slice(idx, idx + ql.length)) + '</mark>';
    i = idx + ql.length;
  }
  return out;
}

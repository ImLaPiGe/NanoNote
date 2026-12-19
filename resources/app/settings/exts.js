'use strict';

const DEFAULT_SAVE_EXTS = ['.txt', '.md', '.py', '.js', '.json', '.html', '.css', '.sh', '.bat', '.log'];

function parseExts(str) {
  const out = [];
  for (let s of String(str || '').split(/[\s,，、;；]+/)) {
    s = s.trim();
    if (!s) continue;
    if (s[0] !== '.') s = '.' + s;
    if (!/^\.[A-Za-z0-9_+-]{1,12}$/.test(s)) continue;
    const low = s.toLowerCase();
    if (out.indexOf(low) < 0) out.push(low);
  }
  return out;
}

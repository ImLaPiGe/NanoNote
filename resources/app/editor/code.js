'use strict';

/* ==================================================================== *
 *  代码编辑器（全屏 / 语法高亮 / 换行符切换 / 可写回文件）
 *  纯手写：不引第三方库，避免离线环境拉不到包。
 *  高亮做法是经典的「textarea 在上、pre 在下对位」：
 *  textarea 文字透明只留光标与选区，pre 里放带颜色的同一份文本。
 * ==================================================================== */

const CE_LANGS = {
  js:   { name: 'JavaScript' },
  json: { name: 'JSON' },
  py:   { name: 'Python' },
  c:    { name: 'C / C++' },
  html: { name: 'HTML' },
  css:  { name: 'CSS' },
  md:   { name: 'Markdown' },
  sh:   { name: 'Shell' },
  ini:  { name: 'INI / conf' },
  text: { name: '纯文本' }
};

const CE_EXT_LANG = {
  js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', tsx: 'js',
  json: 'json',
  py: 'py', pyw: 'py',
  c: 'c', h: 'c', cpp: 'c', cc: 'c', hpp: 'c', ino: 'c', cs: 'c', java: 'c',
  html: 'html', htm: 'html', xml: 'html', svg: 'html', vue: 'html',
  css: 'css', scss: 'css', less: 'css',
  md: 'md', markdown: 'md', txt: 'text', log: 'text',
  sh: 'sh', bat: 'sh', cmd: 'sh', ps1: 'sh',
  ini: 'ini', conf: 'ini', cfg: 'ini', toml: 'ini', env: 'ini'
};

const CE_KW = {
  js: 'await async break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while yield true false null undefined'.split(' '),
  py: 'and as assert async await break class continue def del elif else except finally for from global if import in is lambda None nonlocal not or pass raise return True False try while with yield self match case'.split(' '),
  c: 'auto break case char const continue default do double else enum extern float for goto if inline int long register return short signed sizeof static struct switch typedef union unsigned void volatile while class namespace public private protected new delete this true false nullptr include define ifndef endif pragma HIGH LOW INPUT OUTPUT pinMode digitalWrite delay Serial String uint8_t uint16_t'.split(' '),
  json: 'true false null'.split(' '),
  sh: 'echo set cd if for call exit start goto rem do in then fi else elif'.split(' '),
  md: []
};

const CE_ESC = (s) => s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));

function ceKwRe(list) {
  if (!list || !list.length) return null;
  return new RegExp('\\b(?:' + list.join('|') + ')\\b', 'y');
}

/* 每种语言一组「粘性」正则，谁先匹配到就吃谁 */
const CE_RULES = (() => {
  const str = (q) => new RegExp(q + '(?:\\\\.|[^' + q + '\\\\\\n])*' + q, 'y');
  const R = {};
  R.js = [
    { re: /\/\/[^\n]*/y, cls: 'c-com' },
    { re: /\/\*[\s\S]*?\*\//y, cls: 'c-com' },
    { re: /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/y, cls: 'c-str' },
    { re: /\b0x[\da-fA-F]+\b|\b\d+(?:\.\d+)?\b/y, cls: 'c-num' },
    { re: ceKwRe(CE_KW.js), cls: 'c-kw' },
    { re: /\b[A-Za-z_$][\w$]*(?=\s*\()/y, cls: 'c-fn' }
  ];
  R.py = [
    { re: /#[^\n]*/y, cls: 'c-com' },
    { re: /"""[\s\S]*?"""|'''[\s\S]*?'''/y, cls: 'c-str' },
    { re: /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/y, cls: 'c-str' },
    { re: /@[\w.]+/y, cls: 'c-fn' },
    { re: /\b\d+(?:\.\d+)?\b/y, cls: 'c-num' },
    { re: ceKwRe(CE_KW.py), cls: 'c-kw' },
    { re: /\b[A-Za-z_]\w*(?=\s*\()/y, cls: 'c-fn' }
  ];
  R.c = [
    { re: /\/\/[^\n]*/y, cls: 'c-com' },
    { re: /\/\*[\s\S]*?\*\//y, cls: 'c-com' },
    { re: /^\s*#[ \t]*(?:include|define|ifndef|ifdef|endif|pragma)[^\n]*/my, cls: 'c-pre' },
    { re: /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/y, cls: 'c-str' },
    { re: /\b0x[\da-fA-F]+\b|\b\d+(?:\.\d+)?[fFuUlL]?\b/y, cls: 'c-num' },
    { re: ceKwRe(CE_KW.c), cls: 'c-kw' },
    { re: /\b[A-Za-z_]\w*(?=\s*\()/y, cls: 'c-fn' }
  ];
  R.json = [
    { re: /"(?:\\.|[^"\\])*"(?=\s*:)/y, cls: 'c-key' },
    { re: /"(?:\\.|[^"\\])*"/y, cls: 'c-str' },
    { re: /-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/y, cls: 'c-num' },
    { re: ceKwRe(CE_KW.json), cls: 'c-kw' }
  ];
  R.html = [
    { re: /<!--[\s\S]*?-->/y, cls: 'c-com' },
    { re: /<!DOCTYPE[^>]*>/iy, cls: 'c-pre' },
    { re: /<\/?[A-Za-z][\w:-]*/y, cls: 'c-tag' },
    { re: /[A-Za-z_:][\w:.-]*(?=\s*=)/y, cls: 'c-attr' },
    { re: /"[^"]*"|'[^']*'/y, cls: 'c-str' },
    { re: /&[a-z#\d]+;/iy, cls: 'c-num' }
  ];
  R.css = [
    { re: /\/\*[\s\S]*?\*\//y, cls: 'c-com' },
    { re: /@[\w-]+/y, cls: 'c-kw' },
    { re: /#[0-9a-fA-F]{3,8}\b/y, cls: 'c-num' },
    { re: /[.#][\w-]+/y, cls: 'c-tag' },
    { re: /[A-Za-z-]+(?=\s*:)/y, cls: 'c-attr' },
    { re: /"[^"]*"|'[^']*'/y, cls: 'c-str' },
    { re: /\b-?\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|s|ms|fr|deg)?\b/y, cls: 'c-num' }
  ];
  R.md = [
    { re: /^#{1,6}[^\n]*/my, cls: 'c-tag' },
    { re: /^```[\s\S]*?```/my, cls: 'c-com' },
    { re: /`[^`\n]+`/y, cls: 'c-str' },
    { re: /\*\*[^*\n]+\*\*|__[^_\n]+__/y, cls: 'c-kw' },
    { re: /\[[^\]\n]*\]\([^)\n]*\)/y, cls: 'c-fn' },
    { re: /^\s*[-*+]\s|^\s*\d+\.\s/my, cls: 'c-kw' }
  ];
  R.sh = [
    { re: /^[ \t]*(?:rem\b|::|#)[^\n]*/imy, cls: 'c-com' },
    { re: /"[^"\n]*"|'[^'\n]*'/y, cls: 'c-str' },
    { re: /\b\d+\b/y, cls: 'c-num' },
    { re: ceKwRe(CE_KW.sh), cls: 'c-kw' }
  ];
  R.ini = [
    { re: /^[ \t]*[;#][^\n]*/my, cls: 'c-com' },
    { re: /^[ \t]*\[[^\]\n]*\]/my, cls: 'c-tag' },
    { re: /^[ \t]*[\w.-]+(?=\s*=)/my, cls: 'c-attr' },
    { re: /"[^"\n]*"/y, cls: 'c-str' },
    { re: /\b(?:true|false|null)\b/y, cls: 'c-kw' },
    { re: /\b\d+(?:\.\d+)?\b/y, cls: 'c-num' }
  ];
  R.text = [];
  return R;
})();

function ceHighlight(code, lang) {
  if (code.length > 200000) return CE_ESC(code);   // 太大就别高亮了，卡住比没颜色难受
  const rules = CE_RULES[lang] || [];
  if (!rules.length) return CE_ESC(code);
  let out = '';
  let i = 0;
  let guard = 0;
  while (i < code.length && guard++ < 200000) {
    let best = null;
    for (let k = 0; k < rules.length; k++) {
      const r = rules[k];
      r.re.lastIndex = i;
      const m = r.re.exec(code);
      if (!m || !m[0]) continue;
      if (!best || m.index < best.m.index) best = { r, m };
    }
    if (!best) { out += CE_ESC(code[i]); i++; continue; }   // 没规则认领这个字符，原样吐一个走人
    if (best.m.index > i) out += CE_ESC(code.slice(i, best.m.index));
    out += '<span class="' + best.r.cls + '">' + CE_ESC(best.m[0]) + '</span>';
    i = best.m.index + best.m[0].length;
  }
  return out;
}

/* ---------------- DOM ---------------- */
let ceNote = null;
let ceFile = '';        // 非空 = 文件模式，保存写回这个文件
let ceEol = 'LF';
let ceWrap = true;      // 默认折行
let ceRaf = 0;
let ceOrig = null;      // 打开时的原文，用来判断「有没有改过」

function ceRoot() { return document.getElementById('codeed'); }

function ceBuild() {
  if (ceRoot()) return ceRoot();
  const sec = document.createElement('section');
  sec.id = 'codeed';
  sec.innerHTML =
    '<div class="ce-top">' +
      '<div class="ce-zone" id="ce-zone" title="单击：没改动就直接退出，改过就在这儿弹出「保存 / 直接退出」；按住拖动：移动窗口">' +
        '<span class="ce-name" id="ce-name"></span>' +
        '<span class="ce-badge" id="ce-lang">text</span>' +
      '</div>' +
      '<div class="ce-topacts">' +
        '<button class="ce-tbtn" id="ce-close" title="不保存直接退出（Ctrl+Z）">直接退出</button>' +
        '<button class="ce-tbtn save" id="ce-save" title="Ctrl+S / Ctrl+Enter">保存</button>' +
      '</div>' +
    '</div>' +
    '<div class="ce-body">' +
      '<pre class="ce-hl" id="ce-hl" aria-hidden="true"><code id="ce-code"></code></pre>' +
      '<textarea id="ce-area" spellcheck="false" wrap="soft"></textarea>' +
    '</div>' +
    '<div class="ce-head">' +
      '<button class="ce-btn" id="ce-eol" title="点击切换 LF / CRLF（写回文件时按这个换行）">LF</button>' +
      '<button class="ce-btn on" id="ce-wrap" title="长行是折行还是横向滚动">折行</button>' +
      '<span class="ce-stat" id="ce-stat"></span>' +
      '<span class="ce-gap"></span>' +
      '<span class="ce-tip">Ctrl+S 保存 · Ctrl+Z 直接退出</span>' +
    '</div>' +
    /* 顶栏留白不是装饰：它沿用便签全屏编辑那套「空白即按钮」的做法，
     * 点一下按有没有改动给不同结果，按钮就弹在手指底下（见 ceZone 的 pointerdown）。 */
    '<div class="ce-acts" id="ce-acts">' +
      '<button class="ce-act save" id="ce-act-save">保存</button>' +
      '<button class="ce-act plain" id="ce-act-exit">直接退出</button>' +
    '</div>';
  document.getElementById('app').appendChild(sec);

  const area = sec.querySelector('#ce-area');
  area.addEventListener('input', ceSchedulePaint);
  area.addEventListener('scroll', () => { ceSyncScroll(); ceStats(); }, { passive: true });
  area.addEventListener('keydown', ceKey);
  area.addEventListener('click', ceStats);
  area.addEventListener('keyup', ceStats);

  sec.querySelector('#ce-eol').addEventListener('click', ceToggleEol);
  sec.querySelector('#ce-wrap').addEventListener('click', ceToggleWrap);
  sec.querySelector('#ce-close').addEventListener('click', () => ceClose(false));
  sec.querySelector('#ce-save').addEventListener('click', () => ceSave(true));
  sec.querySelector('#ce-act-save').addEventListener('click', () => ceSave(true));
  sec.querySelector('#ce-act-exit').addEventListener('click', () => ceClose(false));

  /* ---- 顶栏留白 = 一个上下文按钮（照搬便签全屏编辑 #ed-zone 的做法）----
   * 拖动超过 3px：拖窗口（无边框窗口只有这条空白能抓着拖）；
   * 单击且没改动：直接退出，连按钮都不弹（没有“保存”这个无意义的选项）；
   * 单击且改过：在点击处弹出「保存 / 直接退出」，手不用离开正在看的地方。 */
  const zone = sec.querySelector('#ce-zone');
  let zoneGuard = 0;
  const zoneDown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try { zone.setPointerCapture(e.pointerId); } catch (err) {}
    const x0 = e.clientX, y0 = e.clientY;
    let dragged = false;
    const move = (ev) => {
      if (dragged) return;
      if (Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 3) return;
      dragged = true;
      ceHideActs();
      try { api.dragStart(); } catch (err) {}
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (dragged) { try { api.dragEnd(); } catch (err) {} return; }
      if (!ceNote) return;
      if (area.value === ceOrig) { ceClose(false); return; }
      ceShowActs(x0, y0);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  zone.addEventListener('pointerdown', (e) => { zoneGuard = Date.now(); zoneDown(e); });
  // 兜底：极少数环境不派发 pointer 事件（也方便 /api/el 的 press 去点）
  zone.addEventListener('mousedown', (e) => { if (Date.now() - zoneGuard < 200) return; zoneDown(e); });

  // 点正文 / 点顶栏或底栏，都把弹出的那一小块收起来
  area.addEventListener('pointerdown', ceHideActs);
  sec.querySelector('.ce-top').addEventListener('pointerdown', ceHideActs);
  sec.querySelector('.ce-head').addEventListener('pointerdown', ceHideActs);

  // Ctrl+滚轮 调字号（默认 15px，范围 11~28），记在本机
  const saved = Number(localStorage.getItem('ceFontPx') || 0);
  if (saved >= 11 && saved <= 28) sec.style.setProperty('--ce-fs', saved + 'px');
  area.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const cur = Number(String(sec.style.getPropertyValue('--ce-fs')).replace('px', '')) || 15;
    const next = Math.min(28, Math.max(11, cur + (e.deltaY < 0 ? 1 : -1)));
    sec.style.setProperty('--ce-fs', next + 'px');
    try { localStorage.setItem('ceFontPx', String(next)); } catch (err) {}
    ceSchedulePaint();
  }, { passive: false });
  ceApplyWrap();
  return sec;
}

function cePaint() {
  ceRaf = 0;
  const sec = ceRoot();
  if (!sec) return;
  const area = sec.querySelector('#ce-area');
  const code = sec.querySelector('#ce-code');
  code.innerHTML = ceHighlight(area.value.replace(/\r\n/g, '\n'), ceLangCurrent) + '\n';
  ceSyncScroll();
  ceStats();
}

function ceSchedulePaint() {
  if (ceRaf) return;
  ceRaf = requestAnimationFrame(cePaint);
}

function ceSyncScroll() {
  const sec = ceRoot();
  if (!sec) return;
  const area = sec.querySelector('#ce-area');
  const hl = sec.querySelector('#ce-hl');
  hl.scrollTop = area.scrollTop;
  hl.scrollLeft = area.scrollLeft;
}

let ceLangCurrent = 'text';

function ceStats() {
  const sec = ceRoot();
  if (!sec) return;
  const area = sec.querySelector('#ce-area');
  const v = area.value;
  const lines = v ? v.split('\n').length : 0;
  const upto = v.slice(0, area.selectionStart || 0);
  const ln = upto.split('\n').length;
  const col = upto.length - upto.lastIndexOf('\n');
  sec.querySelector('#ce-stat').textContent = lines + ' 行 · ' + v.length + ' 字符 · ' + ln + ':' + col;
}

function ceSetEolLabel() {
  const sec = ceRoot();
  if (!sec) return;
  sec.querySelector('#ce-eol').textContent = ceEol;
  sec.querySelector('#ce-eol').classList.toggle('on', ceEol === 'CRLF');
}

function ceToggleEol() {
  const sec = ceRoot();
  if (!sec) return;
  const area = sec.querySelector('#ce-area');
  const pos = area.selectionStart;
  if (ceEol === 'CRLF') {
    area.value = area.value.replace(/\r\n/g, '\n');
    ceEol = 'LF';
  } else {
    area.value = area.value.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
    ceEol = 'CRLF';
  }
  // 光标位置按换行数量补差
  try { area.setSelectionRange(pos, pos); } catch (e) {}
  ceSetEolLabel();
  ceSchedulePaint();
  toastMsg('换行符：' + (ceEol === 'CRLF' ? 'CRLF（Windows）' : 'LF（Unix）'));
}

function ceApplyWrap() {
  const sec = ceRoot();
  if (!sec) return;
  const area = sec.querySelector('#ce-area');
  area.wrap = ceWrap ? 'soft' : 'off';
  area.style.whiteSpace = ceWrap ? 'pre-wrap' : 'pre';
  sec.querySelector('#ce-hl').style.whiteSpace = ceWrap ? 'pre-wrap' : 'pre';
  const b = sec.querySelector('#ce-wrap');
  b.textContent = ceWrap ? '折行' : '不折行';
  b.classList.toggle('on', ceWrap);
}

function ceToggleWrap() {
  ceWrap = !ceWrap;
  ceApplyWrap();
  ceSchedulePaint();
}

function ceKey(e) {
  const area = e.currentTarget;
  if (e.key === 'Escape') { e.preventDefault(); ceClose(true); return; }
  /* Ctrl+Z：和便签行内编辑一个口径 —— 直接退出、不保存。
   * 这里不接管 Shift+Ctrl+Z，原生撤销/重做还留给 textarea 自己。 */
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    ceDiscard();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); ceSave(true); return; }
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); ceSave(true); return; }
  if (e.key === 'Tab') {
    e.preventDefault();
    const s = area.selectionStart;
    const t = area.selectionEnd;
    area.setRangeText('  ', s, t, 'end');
    ceSchedulePaint();
  }
}

function ceLangOf(ext) {
  const k = String(ext || '').toLowerCase().replace(/^\./, '');
  return CE_EXT_LANG[k] || 'text';
}

function ceGuessLang(text) {
  const s = String(text || '').slice(0, 4000);
  if (/^\s*[{[][\s\S]*[}\]]\s*$/.test(s) && /"\s*:/.test(s)) return 'json';
  if (/^\s*(?:#include|#define|#pragma|void\s+\w+\s*\(|int\s+main\s*\()/m.test(s)) return 'c';
  if (/^\s*(?:def|class|import|from)\s+\w+/m.test(s) && /:\s*$/m.test(s)) return 'py';
  if (/^\s*<(!doctype|html|\?xml|\w+[^>]*>)/im.test(s)) return 'html';
  if (/^\s*[.#@]?[\w-]+[^{}]*\{[^}]*:[^}]*\}/m.test(s) && !/[;=]\s*$/m.test(s)) return 'css';
  if (/^\s*#{1,6}\s+\S/m.test(s) || /^\s*[-*]\s+\S/m.test(s)) return 'md';
  if (/^\s*(?:const|let|var|function|import|export|class)\b/m.test(s) || /=>/.test(s)) return 'js';
  return 'text';
}

function ceFileName(p) {
  const s = String(p || '');
  const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  return i >= 0 ? s.slice(i + 1) : s;
}

async function openCodeEditor(n) {
  if (!n) return;
  if (editing) endEdit(true);
  const sec = ceBuild();
  const area = sec.querySelector('#ce-area');

  ceNote = n;
  ceFile = '';
  let text = String(n.text || '');

  // 路径便签：直接改那个文件本身，别去改「路径字符串」
  const p = (typeof pathTextOf === 'function') ? pathTextOf(n.text) : '';
  if (p) {
    let st = null;
    try { st = await api.fsStat({ path: p }); } catch (e) { st = null; }
    if (st && st.ok && !st.dir) {
      let r = null;
      try { r = await api.fsRead({ path: p }); } catch (err) { r = null; }
      if (r && r.ok) { ceFile = p; text = String(r.text || ''); }
      else if (r && r.error) toastMsg('读文件失败：' + r.error);
    }
  }

  ceEol = /\r\n/.test(text) ? 'CRLF' : 'LF';
  area.value = text;
  ceOrig = text;
  const ext = ceFile ? ceFileName(ceFile).split('.').pop() : '';
  ceLangCurrent = ext ? ceLangOf(ext) : ceGuessLang(text);
  sec.querySelector('#ce-lang').textContent = (CE_LANGS[ceLangCurrent] || CE_LANGS.text).name;
  sec.querySelector('#ce-name').textContent = ceFile ? ceFileName(ceFile) : String(n.text || '').split('\n')[0].slice(0, 40);
  sec.querySelector('#ce-name').title = ceFile || '';
  sec.querySelector('#ce-save').textContent = ceFile ? '写回文件' : '保存';
  ceSetEolLabel();
  sec.classList.add('show');
  cePaint();
  area.focus();
  try { area.setSelectionRange(0, 0); area.scrollTop = 0; } catch (e) {}
  ceSyncScroll();
}

function ceSave(closeAfter) {
  const sec = ceRoot();
  if (!sec || !ceNote) return;
  const area = sec.querySelector('#ce-area');
  const val = area.value;

  if (ceFile) {
    const out = ceEol === 'CRLF' ? val.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n') : val.replace(/\r\n/g, '\n');
    api.fsWrite({ path: ceFile, text: out }).then((r) => {
      if (r && r.ok) toastMsg('已写回 ' + ceFileName(ceFile) + '（' + (ceEol === 'CRLF' ? 'CRLF' : 'LF') + '）');
      else toastMsg('写回失败：' + ((r && r.error) || '未知错误'));
    }).catch(() => toastMsg('写回失败'));
  } else {
    // 便签正文统一存 LF，避免列表里混进 \r
    const out = val.replace(/\r\n/g, '\n');
    if (!out.trim()) { toastMsg('内容为空，未保存'); return; }
    if (out !== ceNote.text) setText(ceNote, out);
  }
  if (closeAfter) ceClose(false, true);
}

function ceHideActs() {
  const sec = ceRoot();
  if (!sec) return;
  const a = sec.querySelector('#ce-acts');
  if (a) a.classList.remove('show');
}

/* 弹在点击处，并夹进窗口内（中线对齐光标，和便签编辑面板同一套算法） */
function ceShowActs(cx, cy) {
  const sec = ceRoot();
  if (!sec) return;
  const a = sec.querySelector('#ce-acts');
  if (!a) return;
  a.classList.add('show');
  const r = sec.getBoundingClientRect();
  const w = a.offsetWidth || 132;
  const h = a.offsetHeight || 30;
  let left = cx - r.left - w / 2;
  let top = cy - r.top - h / 2;
  left = Math.max(6, Math.min(r.width - w - 6, left));
  top = Math.max(4, Math.min(r.height - h - 4, top));
  a.style.left = Math.round(left) + 'px';
  a.style.top = Math.round(top) + 'px';
}

function ceDiscard() {
  const sec = ceRoot();
  const area = sec && sec.querySelector('#ce-area');
  const changed = !!(area && ceOrig != null && area.value !== ceOrig);
  ceClose(false);
  if (changed) toastMsg('已放弃改动');
}

function ceClose(saveFirst, alreadySaved) {
  const sec = ceRoot();
  if (!sec) return;
  if (saveFirst && !alreadySaved) { ceSave(true); return; }
  if (ceRaf) { cancelAnimationFrame(ceRaf); ceRaf = 0; }
  ceHideActs();
  sec.classList.remove('show');
  sec.querySelector('#ce-area').value = '';
  sec.querySelector('#ce-code').innerHTML = '';
  ceNote = null;
  ceFile = '';
  ceOrig = null;
}

window.openCodeEditor = openCodeEditor;

'use strict';

/* ==================================================================== *
 *  文件类型图标（扩展名兜底）
 *
 *  真实文件走主进程 icon:file（prep.py 从 exe/dll/ico 里抽的真图标）。
 *  但便签里写的往往只是一行路径文本 —— main.py、app.ts、README.md，
 *  磁盘上根本没有这个文件，prep.py 抽不到东西，那一行就只有后缀徽标、
 *  左侧空着。
 *
 *  这里补上那一层：扩展名 → assets/typeicons/<x>.png（1024×1024 RGBA），
 *  配套 assets/typewash/<x>.png 是 tools/icon-wash 离线烘焙的色晕条，
 *  坐标按 --ico-h: 70px + left: 2.05rem 的既定排版生成，直接引用即可。
 *
 *  只做查表，没有任何运行时计算 —— 拿不到就返回 null，退回原来的无图标。
 * ==================================================================== */

const TYPE_ICO_DIR = 'assets/typeicons/';
const TYPE_WASH_DIR = 'assets/typewash/';

/* 图标包：key 是小写扩展名；a 是这一行色晕用的主色。
 *
 * ★ 为什么不带色晕条（--ico-wash）：
 *   色晕条靠近图标那一段用的是图标真实的边缘像素色。这一套图标是**整块实心品牌色**
 *   （JS 黄块、TS 蓝块、CSS 紫块…），边缘色 = 图标自己的填充色，
 *   铺上去之后图标和底色同色，图形直接被吃掉（实测：黄块里的白字完全消失）。
 *   所以类型图标只给主色，让 .ico::before 那条椭圆渐变当底 —— 图标的实色压在上面才有对比。
 *   色晕条留给 prep.py 抽出来的真实文件图标（那种图标四周有留白，边缘色不等于主体色）。 */
const TYPE_ICO = {
  py:   { f: 'py',   a: '#3572A5' },
  js:   { f: 'js',   a: '#E8B93B' },
  ts:   { f: 'ts',   a: '#3178C6' },
  json: { f: 'json', a: '#E5A032' },
  html: { f: 'html', a: '#E34F26' },
  css:  { f: 'css',  a: '#835ACB' },
  md:   { f: 'md',   a: '#42A5F5' },
  sh:   { f: 'sh',   a: '#F5673F' },
  /* ── 第二批：文档 / 办公 ───────────────────────────── */
  doc:  { f: 'doc',  a: '#01579B' },
  xls:  { f: 'xls',  a: '#8BC34A' },
  ppt:  { f: 'ppt',  a: '#E64A19' },
  pdf:  { f: 'pdf',  a: '#EF5350' },
  /* ── 第二批：媒体 ─────────────────────────────────── */
  video: { f: 'video', a: '#FF9800' },
  audio: { f: 'audio', a: '#EF5350' },
  img:   { f: 'img',   a: '#26A69A' },
  /* ── 第二批：系统 ─────────────────────────────────── */
  exe:  { f: 'exe',  a: '#E64A19' },
  dll:  { f: 'dll',  a: '#42A5F5' },
  zip:  { f: 'zip',  a: '#AFB42B' },
  cmd:  { f: 'cmd',  a: '#FF7043' },
  db:   { f: 'db',   a: '#FFCA28' }
};

/* 同族扩展名 → 图标包的 key */
const TYPE_ICO_ALIAS = {
  pyw: 'py', pyi: 'py',
  mjs: 'js', cjs: 'js', jsx: 'js',
  tsx: 'ts', mts: 'ts', cts: 'ts',
  jsonc: 'json', json5: 'json',
  htm: 'html', xhtml: 'html', shtml: 'html',
  scss: 'css', sass: 'css', less: 'css', styl: 'css',
  markdown: 'md', mdx: 'md',
  bash: 'sh', zsh: 'sh', fish: 'sh', ksh: 'sh', ps1: 'sh',
  /* 文档 / 办公 */
  docx: 'doc', rtf: 'doc', odt: 'doc', docm: 'doc', pages: 'doc', wps: 'doc',
  xlsx: 'xls', csv: 'xls', ods: 'xls', xlsm: 'xls', numbers: 'xls', et: 'xls',
  pptx: 'ppt', odp: 'ppt', pptm: 'ppt', dps: 'ppt',
  /* 媒体 */
  mp4: 'video', mkv: 'video', mov: 'video', avi: 'video', webm: 'video', m4v: 'video',
  flv: 'video', wmv: 'video', mpg: 'video', mpeg: 'video', ogv: 'video', '3gp': 'video',
  mp3: 'audio', wav: 'audio', flac: 'audio', m4a: 'audio', ogg: 'audio',
  aac: 'audio', wma: 'audio', ape: 'audio', aiff: 'audio',
  png: 'img', jpg: 'img', jpeg: 'img', webp: 'img', gif: 'img', bmp: 'img',
  ico: 'img', tif: 'img', tiff: 'img', psd: 'img', svg: 'img', avif: 'img',
  /* 系统 */
  msi: 'exe', msix: 'exe', appx: 'exe', dmg: 'exe', pkg: 'exe',
  ocx: 'dll', so: 'dll', dylib: 'dll', sys: 'dll',
  rar: 'zip', '7z': 'zip', tar: 'zip', gz: 'zip', bz2: 'zip', xz: 'zip',
  tbz2: 'zip', tgz: 'zip', cab: 'zip',
  bat: 'cmd', vbs: 'cmd', vbe: 'cmd', wsf: 'cmd', reg: 'cmd',
  sqlite: 'db', sqlite3: 'db', mdb: 'db', accdb: 'db', sql: 'db', dbf: 'db'
};

/* 返回 { url, wash, accent, h, src } —— 形状和主进程 icon:file 的返回一致，
 * 好让 render/media.js 直接复用 applyIco。 */
function typeIcoOf(text) {
  const ext = extOf(text);                 // core/type.js，返回大写后缀
  if (!ext) return null;
  const k = String(ext).toLowerCase();
  const hit = TYPE_ICO[k] || TYPE_ICO[TYPE_ICO_ALIAS[k]];
  if (!hit) return null;
  return {
    url: TYPE_ICO_DIR + hit.f + '.png',
    wash: '',
    accent: hit.a,
    h: 70,
    src: 1024
  };
}

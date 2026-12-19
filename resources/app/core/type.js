'use strict';

/* ==================================================================== *
 *  类型识别（可扩展）
 * ==================================================================== */
const CMD_RE = /^(?:sudo\s+)?(?:npm|npx|yarn|pnpm|bun|git|cd|dir|ls|ll|cat|type|copy|move|del|rm|mv|cp|mkdir|rmdir|python|python3|py|pip|pip3|node|deno|docker|docker-compose|kubectl|helm|curl|wget|ssh|scp|rsync|powershell|pwsh|cmd|bash|sh|zsh|taskkill|tasklist|netstat|ipconfig|ping|tracert|systemctl|service|apt|apt-get|yum|dnf|brew|choco|winget|go|cargo|rustc|java|javac|mvn|gradle|dotnet|ffmpeg|robocopy|xcopy|tar|zip|unzip|7z|chmod|chown|export|source|conda|nvm|flutter|adb|gh|code|start|explorer|reg|sc|netsh|sfc|dism|make|cmake|gcc|g\+\+|cl|msbuild|nuget|composer|php|ruby|gem|perl|vim|nano|vi|cls|echo|setx|where|which|find|findstr|grep|sed|awk|tail|head|sort|diff|patch|openssl|base64|sha256sum)\b/i;

function extOf(t) {
  const s = String(t || '').trim();
  if (!s || s.indexOf('\n') >= 0) return '';
  // 任意「看起来是磁盘路径」的写法都按路径处理，包括：
  //   C:\a b\x.lnk   \\\\server\share\a.txt   /home/a b/c.md   ./a b/c.py   ~/a b/c.txt
  // 早期只认盘符开头，导致「Desktop\AI\WorkBuddy AI.lnk」这种带空格的路径
  // 被判成普通句子，后缀徽标和图标一起丢失。
  const isPath = /^(?:[a-zA-Z]:[\\/]|\\\\|\/|~[\\/]|\.{1,2}[\\/])/.test(s);
  // 有空格但不是路径：只有当整行确实以某个文件后缀结尾、且不像一句自然语言时才认。
  // 判据：后缀前必须是路径分隔符或紧随一段不含标点的文件名主体。
  if (/\s/.test(s) && !isPath) {
    if (!/[\\/]/.test(s)) return '';
  }
  const m = s.match(/\.([a-zA-Z0-9][a-zA-Z0-9_+-]{0,11})(?:[?#]\S*)?$/);
  if (!m) return '';
  const ext = m[1];
  // 至少要含一个字母，排除 "1.5" 这种数字小数被当成后缀
  if (!/[a-zA-Z]/.test(ext)) return '';
  return ext.toUpperCase();
}

const URL_RE = /^(?:https?:\/\/|www\.)[^\s]+$/i;

// 后缀 → 色系分类。新增后缀只改这张表即可。
const EXT_CAT = {
  img: 'PNG JPG JPEG JPE JFIF GIF WEBP SVG BMP ICO ICNS HEIC HEIF AVIF TIFF TIF PSD PSB AI EPS RAW CR2 CR3 NEF ARW DNG ORF RW2 PEF SRW X3F JP2 JXL APNG',
  text: 'TXT TEXT MD MARKDOWN RST ADOC JSON JSONC JSON5 HTML HTM XHTML SHTML CSS SCSS SASS LESS STYL JS MJS CJS JSX TS TSX PY PYI PYTHON IPYNB RMD JAVA C H CPP CC CXX HPP HXX CS GO RS RUST YAML YML XML XSL XSD CSV TSV PSV LOG INI TOML CONF CFG ENV SQL SH BASH ZSH FISH RB PHP SWIFT KT KTS LUA PL PM R VUE SVELTE ASTRO GRADLE GROOVY PROPERTIES GITIGNORE GITATTRIBUTES EDITORCONFIG DOCKERFILE MAKE CMAKE TEX BIB CLS STY DIFF PATCH REG HCL TF VARS',
  doc: 'PDF DOC DOCX DOCM XLS XLSX XLSM XLSB PPT PPTX PPTM PAGES NUMBERS KEY ODT ODS ODP RTF EPUB MOBI AZW AZW3 FB2 DJVU CHM ONE NOTE',
  media: 'MP4 MOV AVI MKV WEBM WMV FLV M4V MPG MPEG 3GP M2TS MP3 WAV FLAC AAC OGG OGA M4A WMA AIFF AIF MID MIDI OPUS AMR APE',
  zip: 'ZIP RAR 7Z TAR GZ TGZ BZ2 TBZ2 XZ ZST LZ4 LZMA ISO CAB ARJ LZH Z',
  exec: 'EXE MSI BAT CMD PS1 VBS VBE JAR APK APPX MSIX DMG PKG DEB RPM SCR COM DLL SO DYLIB BIN RUN APPIMAGE',
  font: 'TTF OTF WOFF WOFF2 EOT FNT FON PFB AFM'
};
const EXT_TO_CAT = (() => {
  const m = Object.create(null);
  for (const k in EXT_CAT) for (const e of EXT_CAT[k].split(' ')) if (e) m[e] = k;
  return m;
})();

function catOfExt(ext) {
  return EXT_TO_CAT[String(ext || '').toUpperCase()] || 'other';
}

// 内置类型；外部可通过 NanoNote.registerType 追加
const TYPES = [
  {
    id: 'url', cat: 'url', label: 'URL', clickable: true,
    test: (t) => URL_RE.test(t),
    open: (t) => api.openExternal(/^www\./i.test(t) ? 'http://' + t : t)
  },
  {
    id: 'file', cat: (t) => catOfExt(extOf(t)), label: (t) => extOf(t), clickable: true,
    test: (t) => !!extOf(t),
    open: (t) => api.openPath(t.trim())
  },
  {
    id: 'cmd', cat: 'cmd', label: 'cmd', clickable: false,
    test: (t) => CMD_RE.test(t)
  }
];

/* 便签文本当路径看：单行 + 盘符 / UNC / 斜杠开头。
 * 文件夹没有后缀，只靠 extOf 认不出来，这里单独给一条。 */
function pathTextOf(text) {
  const s = String(text || '').trim();
  if (!s || s.indexOf('\n') >= 0) return '';
  return /^(?:[a-zA-Z]:[\\/]|\\\\|\/|~[\\/])/.test(s) ? s : '';
}

/* 快捷方式（.lnk）：文本就是路径本身，既不能编辑也不能被手滑改坏，
 * 双击 / 回车直接交给系统打开。 */
function isShortcutNote(n) {
  const t = n && typeof n.text === 'string' ? n.text.trim() : '';
  if (!t) return false;
  return extOf(t) === 'LNK';
}

function detectType(text) {
  const t = String(text || '').trim();
  if (!t || t.indexOf('\n') >= 0) return null;
  for (const def of TYPES) {
    try {
      if (def.test(t)) {
        return {
          id: def.id,
          cat: typeof def.cat === 'function' ? def.cat(t) : (def.cat || def.id),
          label: typeof def.label === 'function' ? def.label(t) : def.label,
          clickable: !!def.clickable,
          open: def.open || null,
          text: t
        };
      }
    } catch (e) {}
  }
  return null;
}

'use strict';
/* 拖出窗口：把便签变成文件，交给系统做原生拖放。
 *
 * 拖到桌面 / 资源管理器 = 复制文件；拖到微信、VS Code、浏览器 = 以文件形式交给对方。
 * 缓存放 data\drag\，拖完 5 分钟清掉。
 * 图片 / 文档便签的正文本身就是一个本地路径，拖出去直接复制那个文件本身。
 * startDrag 会一直阻塞到用户松手，所以放 setImmediate 里。 */
const fs = require('fs');
const path = require('path');
const { nativeImage, ipcMain } = require('electron');

let dep = null;   // { APP_DIR, DATA_DIR }
let dragIcon = null;

function dragIconImage() {
  if (dragIcon) return dragIcon;
  try {
    const p = path.join(dep.APP_DIR, 'app.ico');
    if (fs.existsSync(p)) {
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) {
        dragIcon = img.resize({ width: 32, height: 32 });
        return dragIcon;
      }
    }
  } catch (e) {}
  dragIcon = nativeImage.createEmpty();
  return dragIcon;
}

function dragSafeName(s, fallback) {
  let t = String(s || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 40);
  return t || fallback;
}

function dragRoot() {
  const root = path.join(dep.DATA_DIR, 'drag');
  try { fs.mkdirSync(root, { recursive: true }); } catch (e) {}
  return root;
}

/* 便签正文本身就是一个存在的本地路径（图片 / 文档 / 文件夹便签）时，返回它。 */
function dragSourcePath(text) {
  const raw = String(text == null ? '' : text).trim().replace(/^["']|["']$/g, '').trim();
  if (!raw || raw.length > 260) return null;
  if (raw.indexOf('\n') >= 0 || raw.indexOf('\r') >= 0) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return null;   // URL 不是本地路径
  try {
    if (!fs.existsSync(raw)) return null;
    const st = fs.statSync(raw);
    if (st.isFile()) return { path: raw, dir: false };
    if (st.isDirectory()) return { path: raw, dir: true };
  } catch (e) {}
  return null;
}

/* 异常退出可能留下没清掉的目录，每次导出顺手扫一遍（超过 10 分钟就删）。 */
function sweepDragDirs() {
  let names = [];
  try { names = fs.readdirSync(dragRoot()); } catch (e) { return; }
  const now = Date.now();
  names.forEach((n) => {
    if (n.indexOf('drag-') !== 0) return;
    const p = path.join(dragRoot(), n);
    try {
      if (now - fs.statSync(p).mtimeMs > 10 * 60 * 1000) fs.rmSync(p, { recursive: true, force: true });
    } catch (e) {}
  });
}

/* 追加写，只保留最后 20 行，不会涨。 */
function dragLog(line) {
  try {
    const p = path.join(dep.DATA_DIR, 'drag.log');
    let old = '';
    try { old = fs.readFileSync(p, 'utf8'); } catch (e) {}
    const lines = (old + new Date().toLocaleString('zh-CN') + ' ' + line + '\n')
      .split('\n').filter(Boolean).slice(-20);
    fs.writeFileSync(p, lines.join('\n') + '\n', 'utf8');
  } catch (e) {}
}

function onDragExport(event, payload) {
  const items = (payload && Array.isArray(payload.items)) ? payload.items.slice(0, 40) : [];
  if (!items.length) return;

  sweepDragDirs();
  const dir = path.join(dragRoot(), 'drag-' + Date.now().toString(36));
  const files = [];
  const used = new Set();
  let copied = 0;
  let dirs = 0;
  try {
    fs.mkdirSync(dir, { recursive: true });
    items.forEach((it, i) => {
      const src = dragSourcePath(it && it.text);
      /* 文件夹：直接把原路径交给系统，不复制。 */
      if (src && src.dir) {
        if (files.indexOf(src.path) < 0) { files.push(src.path); dirs++; }
        return;
      }
      // 文件便签用源文件名，文本便签用渲染层算好的名字
      const raw = src ? path.basename(src.path) : dragSafeName(it && it.name, '便签 ' + (i + 1));
      const ext = path.extname(raw);
      const stem = ext ? raw.slice(0, -ext.length) : raw;
      let name = raw;
      let k = 2;
      while (used.has(name.toLowerCase())) { name = stem + ' ' + k + ext; k++; }
      used.add(name.toLowerCase());
      const p = path.join(dir, name);

      if (src) {
        fs.copyFileSync(src.path, p);
        copied++;
        try { const fd = fs.openSync(p, 'r+'); fs.fsyncSync(fd); fs.closeSync(fd); } catch (e) {}
      } else {
        const body = String((it && it.text) == null ? '' : it.text);
        /* 写完 fsync 再往下走，避免资源管理器读到「有文件、没内容」的空壳。 */
        const fd = fs.openSync(p, 'w');
        try {
          fs.writeSync(fd, body, null, 'utf8');
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
      }
      files.push(p);
    });
  } catch (e) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (err) {}
    dragLog('写文件失败: ' + (e && e.message));
    return;
  }

  // 写完先自检：一个字节都没有就别拖了，拖出去也是空壳
  let total = 0;
  let dirsOk = 0;
  /* 文件夹的 stat.size 在 Windows 上是 0，不能只按字节数判断「拖了没内容」 */
  try {
    files.forEach((p) => {
      try {
        const st = fs.statSync(p);
        if (st.isDirectory()) dirsOk++;
        else total += st.size;
      } catch (e) {}
    });
  } catch (e) {}
  dragLog('导出 ' + files.length + ' 个（复制真实文件 ' + copied + ' 个 / 文件夹 ' + dirsOk + ' 个）/ ' + total + ' 字节 → ' + dir);
  if (!total && !dirsOk) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
    return;
  }

  const icon = dragIconImage();
  setImmediate(() => {
    try { event.sender.startDrag({ files, icon }); } catch (e) {
      dragLog('startDrag 异常: ' + (e && e.message));
    }
    let left = 0;
    try { left = files.filter((p) => fs.existsSync(p)).length; } catch (e) {}
    dragLog('拖放结束，源文件残留 ' + left + '/' + files.length);
    setTimeout(() => {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
    }, 5 * 60 * 1000);
  });
}

function init(deps) {
  dep = deps;
  ipcMain.on('drag:export', onDragExport);
}

module.exports = { init };
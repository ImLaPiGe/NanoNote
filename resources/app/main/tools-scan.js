'use strict';
/* 工具清单：扫描 tools/ —— 目录式（config.json）和单文件 HTML 都认
 *
 * 路径不写死：便携版跟着 exe 走（exe 同级的 tools/），
 * 开发时退到 resources/app 的上两级，最后兜底 app 目录下的 tools/。 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { app, ipcMain } = require('electron');

let dep = null;   // { APP_DIR, DATA_DIR }
let toolDirCache = '';

function toolDir() {
  if (toolDirCache) return toolDirCache;
  const APP_DIR = dep.APP_DIR;
  const cands = [];
  try { cands.push(path.join(path.dirname(app.getPath('exe')), 'tools')); } catch (e) {}
  cands.push(path.join(APP_DIR, '..', '..', 'tools'));
  cands.push(path.join(APP_DIR, 'tools'));
  for (const p of cands) {
    try { if (fs.statSync(p).isDirectory()) { toolDirCache = p; return p; } } catch (e) {}
  }
  toolDirCache = cands[0];
  return toolDirCache;
}

function scanToolRoot(root, out, seen) {
  let dirents = [];
  try { dirents = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { return; }
  for (const d of dirents) {
    if (d.isDirectory()) {
      const cf = path.join(root, d.name, 'config.json');
      if (!fs.existsSync(cf)) continue;
      try {
        const c = JSON.parse(fs.readFileSync(cf, 'utf8'));
        if (!c || !c.entry) continue;
        const id = c.id || d.name;
        if (seen.has(id)) continue;
        seen.add(id);
        let url = '';
        try { url = pathToFileURL(path.join(root, d.name, c.entry)).href; } catch (e) {}
        out.push({
          id,
          name: c.name || d.name,
          entry: 'tools/' + d.name + '/' + c.entry,
          url,
          icon: c.icon || '',
          width: c.width || 0,
          height: c.height || 0,
          // 静默后台：应用启动时就把这个工具挂起来（隐藏 iframe），不等用户点开
          silent: !!c.silent
        });
      } catch (e) {}
      continue;
    }
    // 单文件工具：tools/<name>.html，纯 HTML 无依赖，直接当工具用
    if (!/\.html?$/i.test(d.name)) continue;
    const base = d.name.replace(/\.html?$/i, '');
    if (!base || seen.has(base)) continue;
    seen.add(base);
    let url = '';
    try { url = pathToFileURL(path.join(root, d.name)).href; } catch (e) {}
    // 单文件工具尺寸靠 HTML 头部 meta 声明：<meta name="nanonote-size" content="640x480">
    let w = 0;
    let h = 0;
    try {
      const head = fs.readFileSync(path.join(root, d.name), 'utf8').slice(0, 4096);
      const mm = /name=["']nanonote-size["'][^>]*content=["'](\d+)\s*[x×]\s*(\d+)["']/i.exec(head)
        || /content=["'](\d+)\s*[x×]\s*(\d+)["'][^>]*name=["']nanonote-size["']/i.exec(head);
      if (mm) { w = Number(mm[1]) || 0; h = Number(mm[2]) || 0; }
    } catch (e) {}
    out.push({
      id: base,
      name: base,
      entry: 'tools/' + d.name,
      url,
      icon: '',
      width: w,
      height: h,
      single: true
    });
  }
}

function register() {
  ipcMain.handle('tool:root', () => toolDir());
  ipcMain.handle('data:dir', () => dep.DATA_DIR);

  ipcMain.handle('tool:list', () => {
    const out = [];
    const seen = new Set();
    const primary = toolDir();
    scanToolRoot(primary, out, seen);
    // 自带工具跟着 app 走（resources/app/tools）：用户 tools/ 里同名的那份优先
    const builtin = path.join(dep.APP_DIR, 'tools');
    if (path.resolve(builtin) !== path.resolve(primary)) {
      const before = out.length;
      scanToolRoot(builtin, out, seen);
      for (let i = before; i < out.length; i++) out[i].builtin = true;
    }
    return out;
  });
}

function init(deps) {
  dep = deps;
  register();
}

module.exports = { init, toolDir, scanToolRoot };
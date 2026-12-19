'use strict';
/* 串口工具：独立内核进程 + 行协议桥接
 * 内核 serial_core.exe 放运行目录 tools/serial/，stdio 交换行。
 * 主进程侧只负责起停进程、桥接 IPC 和 128MB 环形收发日志。 */
const fs = require('fs');
const path = require('path');
const { ipcMain } = require('electron');

function serialCore() {
  return path.join(dep.APP_ROOT, 'tools', 'serial', 'serial_core.exe');
}
const serialProcs = new Map();   // inst -> { proc, buf, alive }

let dep = null;   // { DATA_DIR, ensureDir, getWin }

function serialEmit(inst, line) {
  const win = dep.getWin();
  if (!win || win.isDestroyed()) return;
  try { win.webContents.send('serial:event', { inst, line }); } catch (e) {}
}

function serialStart(inst) {
  inst = String(inst || 'default');
  const cur = serialProcs.get(inst);
  if (cur && cur.alive) return true;
  try {
    const core = serialCore();
    if (!fs.existsSync(core)) { serialEmit(inst, 'ERR core not found'); return false; }
    const { spawn } = require('child_process');
    const proc = spawn(core, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const ent = { proc, buf: '', alive: true };
    serialProcs.set(inst, ent);
    proc.stdout.on('data', (chunk) => {
      ent.buf += chunk.toString('utf8');
      let i;
      while ((i = ent.buf.indexOf('\n')) >= 0) {
        const line = ent.buf.slice(0, i).replace(/\r$/, '');
        ent.buf = ent.buf.slice(i + 1);
        if (line) serialEmit(inst, line);
      }
    });
    proc.stderr.on('data', () => {});
    proc.on('error', () => { ent.alive = false; serialEmit(inst, 'ERR core error'); });
    proc.on('close', () => {
      const was = ent.alive;
      ent.alive = false;
      if (serialProcs.get(inst) === ent) serialProcs.delete(inst);
      if (was) serialEmit(inst, 'CORE_EXIT');
    });
    return true;
  } catch (e) {
    serialEmit(inst, 'ERR core start failed');
    return false;
  }
}

function serialStop(inst) {
  if (inst === undefined || inst === null) {
    // 退出路径：不等延时，全部立刻杀掉，否则 COM 口会挂到下次启动
    const ents = Array.from(serialProcs.values());
    serialProcs.clear();
    for (const ent of ents) {
      ent.alive = false;
      try { ent.proc.stdin.write('QUIT\n'); } catch (e) {}
      try { ent.proc.kill(); } catch (e) {}
    }
    return;
  }
  const key = String(inst);
  const ent = serialProcs.get(key);
  if (!ent) return;
  // 先删表：立刻重开时不会复用这个正在退出的实例
  serialProcs.delete(key);
  ent.alive = false;
  try { ent.proc.stdin.write('QUIT\n'); } catch (e) {}
  // 内核卡在阻塞读时不处理 QUIT，必须强杀，否则 COM 口一直被占着
  setTimeout(() => {
    try { if (!ent.proc.killed) ent.proc.kill(); } catch (e) {}
  }, 150);
}

function serialCmd(inst, line) {
  const ent = serialProcs.get(String(inst || 'default'));
  if (!ent || !ent.alive) return false;
  const s = String(line || '').replace(/[\r\n]+$/, '');
  if (!s) return false;
  try { ent.proc.stdin.write(s + '\n'); return true; }
  catch (e) { return false; }
}

/* 串口自动保存：128MB 环形缓存，满后从头覆盖 */
const SERIAL_LOG_MAX = 128 * 1024 * 1024;
let serialLogSize = 0;
let serialLogReady = false;

function serialLogPath() { return path.join(dep.DATA_DIR, 'serial_capture.log'); }

function initSerialLog() {
  if (serialLogReady) return;
  serialLogReady = true;
  try { serialLogSize = fs.statSync(serialLogPath()).size; } catch (e) { serialLogSize = 0; }
}

function register() {
  ipcMain.handle('serial:start', (_e, inst) => serialStart(inst));
  ipcMain.handle('serial:stop', (_e, inst) => { serialStop(inst); return true; });
  ipcMain.handle('serial:cmd', (_e, inst, line) => serialCmd(inst, line));
  ipcMain.handle('serial:status', (_e, inst) => {
    const ent = serialProcs.get(String(inst || 'default'));
    return { running: !!(ent && ent.alive), core: serialCore() };
  });

  ipcMain.handle('serial:append', (_e, text) => {
    try {
      const s = String(text == null ? '' : text);
      if (!s) return true;
      initSerialLog();
      const SERIAL_LOG = serialLogPath();
      let buf = Buffer.from(s, 'utf8');
      if (buf.length > SERIAL_LOG_MAX) buf = buf.slice(-SERIAL_LOG_MAX);
      dep.ensureDir();
      if (serialLogSize + buf.length > SERIAL_LOG_MAX) {
        // 环形覆盖：读回尾部腾出空间，再把窗口前移
        const keepFrom = serialLogSize + buf.length - SERIAL_LOG_MAX;
        let tail = Buffer.alloc(0);
        try {
          const fd = fs.openSync(SERIAL_LOG, 'r');
          const st = fs.fstatSync(fd);
          const start = Math.max(0, st.size - (SERIAL_LOG_MAX - buf.length));
          tail = Buffer.alloc(st.size - start);
          fs.readSync(fd, tail, 0, tail.length, start);
          fs.closeSync(fd);
        } catch (e) {}
        void keepFrom;
        fs.writeFileSync(SERIAL_LOG, Buffer.concat([tail, buf]));
        serialLogSize = tail.length + buf.length;
      } else {
        fs.appendFileSync(SERIAL_LOG, buf);
        serialLogSize += buf.length;
      }
    } catch (e) {}
    return true;
  });

  ipcMain.handle('serial:logInfo', () => {
    initSerialLog();
    return { path: serialLogPath(), size: serialLogSize, max: SERIAL_LOG_MAX };
  });

  /* 读日志尾部：默认 256KB，够看最近一段收发记录 */
  ipcMain.handle('serial:logTail', (_e, bytes) => {
    const SERIAL_LOG = serialLogPath();
    initSerialLog();
    const want = Math.max(1024, Math.min(4 * 1024 * 1024, Number(bytes) || 256 * 1024));
    try {
      const st = fs.statSync(SERIAL_LOG);
      const start = Math.max(0, st.size - want);
      const fd = fs.openSync(SERIAL_LOG, 'r');
      const buf = Buffer.alloc(st.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      fs.closeSync(fd);
      let text = buf.toString('utf8');
      // 从中间截断会切在多字节字符上，丢掉第一个残缺行
      if (start > 0) {
        const nl = text.indexOf('\n');
        if (nl >= 0) text = text.slice(nl + 1);
      }
      return { ok: true, text, size: st.size, from: start };
    } catch (e) {
      return { ok: false, text: '', size: 0, from: 0 };
    }
  });

  ipcMain.handle('serial:logClear', () => {
    try {
      dep.ensureDir();
      fs.writeFileSync(serialLogPath(), '');
      serialLogSize = 0;
      return true;
    } catch (e) { return false; }
  });
}

function init(deps) {
  dep = deps;
  register();
}

module.exports = { init, serialStart, serialStop, serialCmd };
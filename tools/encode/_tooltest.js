/* 假宿主无头测试：不碰真实数据，只验证页面协议与逻辑。
   跑法：node _tooltest.js
   依赖 jsdom（全局装过就行）。 */
'use strict';

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const DIR = __dirname;
const SRC = 'D:\\T\\番剧';
const OUT = SRC + '\\_MP4';
const SCRIPT = 'D:\\T\\watcher.py';

const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');
let js = fs.readFileSync(path.join(DIR, 'tool.js'), 'utf8');
js = js.replace(/parent\.postMessage/g, '__SEND');

const dom = new JSDOM(html, {
  runScripts: 'outside-only',
  url: 'file:///E:/x/tools/encode/index.html',
  pretendToBeVisual: true
});
const w = dom.window;

let okCount = 0;
let bad = [];
function ok(cond, msg) {
  if (cond) { okCount++; console.log('  ✓ ' + msg); }
  else { bad.push(msg); console.log('  ✗ ' + msg); }
}

const caps = [];
let lastCfg = {};
const written = [];
const execs = [];

function reply(id, value) {
  w.dispatchEvent(new w.MessageEvent('message', {
    data: { ns: 'nanonote:host', type: 'result', id: id, ok: true, value: value }
  }));
}

function emit(reqId, kind, extra) {
  w.dispatchEvent(new w.MessageEvent('message', {
    data: Object.assign({ ns: 'nanonote:host', type: 'exec:event', reqId: reqId, kind: kind }, extra || {})
  }));
}

function fsStat(p) {
  const s = String(p || '');
  if (s === SRC) return { ok: true, dir: true, size: 0, mtime: 0 };
  if (s === SCRIPT) return { ok: true, dir: false, size: 100, mtime: 0 };
  if (s === OUT) return { ok: true, dir: true, size: 0, mtime: 0 };
  if (/job\.json$/.test(s)) return { ok: true, dir: false, size: 200, mtime: 0 };
  if (/preview\.py$/.test(s)) return { ok: true, dir: false, size: 9000, mtime: 0 };
  return { ok: false, error: 'not-found' };
}

function fsList(dir) {
  if (dir === SRC) {
    return {
      ok: true,
      items: [
        { name: '第1季', path: SRC + '\\第1季', dir: true, size: 0, mtime: 0 },
        { name: '第01话.mkv', path: SRC + '\\第01话.mkv', dir: false, size: 600e6, mtime: 0 }
      ]
    };
  }
  if (dir === SRC + '\\第1季') {
    return {
      ok: true,
      items: [{ name: '第01话.mkv', path: SRC + '\\第1季\\第01话.mkv', dir: false, size: 600e6, mtime: 0 }]
    };
  }
  if (dir === OUT) return { ok: true, items: [] };
  return { ok: true, items: [] };
}

function fsRead(p) {
  const s = String(p || '');
  if (s.endsWith('_watcher.lock')) return { ok: true, text: lockPid };
  if (s.endsWith('_state.json')) return { ok: true, text: JSON.stringify({ done: [], failed: {} }) };
  if (s.endsWith('watcher.log')) return { ok: true, text: logText };
  if (/pv\.jpg$/.test(s)) return { ok: true, size: 12, text: 'ffd8ffe000104a46494600' };
  return { ok: false, error: 'not-found' };
}

let lockPid = '';
let logText = '';

const SCAN_JSON = {
  ok: true, total: 2,
  items: [
    {
      file: SRC + '\\第1季\\第01话.mkv', rel: '第1季\\第01话.mkv', name: '第01话.mkv',
      kind: 'external', subs: [], dur: 1494.0,
      lang: 'tc', langText: '繁体中文', warn: '字幕是繁体，不是简体', level: 'warn',
      note: '繁体 12 字 / 简体 0 字', ass: 'D:\\T\\第01话.sc.ass', trad: 12, simp: 0
    },
    {
      file: SRC + '\\第1季\\第02话.mkv', rel: '第1季\\第02话.mkv', name: '第02话.mkv',
      kind: 'none', subs: [], dur: 1400.0,
      lang: 'none', langText: '无', warn: '没有字幕轨，文件名标了简体', level: 'info',
      note: '大概率是硬字幕（已经烧在画面里），点这一集看预览确认', ass: '', trad: 0, simp: 0
    }
  ],
  counts: { sc: 0, tc: 1, none: 1, other: 0 },
  warns: [{ name: '第01话.mkv', warn: '字幕是繁体，不是简体' }]
};

function previewJson(t, cueIdx) {
  const cues = [{ t: 3.0, text: '們這樣說話' }, { t: 120.0, text: '第二句对白' }];
  return {
    ok: true, file: SRC + '\\第1季\\第01话.mkv', name: '第01话.mkv',
    time: t, timeText: 'x', kind: 'external', ass: 'D:\\T\\第01话.sc.ass', fonts: '',
    subs: [], lang: 'tc', langText: '繁体中文', trad: 12, simp: 0, hint: '',
    png: 'E:\\x\\data\\encode\\pv_1.jpg', error: '', cueCount: cues.length, dur: 1494.0,
    cues: cues, subFrom: '外挂字幕 第01话.sc.ass',
    notice: '字幕不是简体（繁体 12 / 简体 0 字），压出来就是这个样子'
  };
}

function startExec(m) {
  execs.push(m);
  if (m.persist) { lockPid = '12345'; return; }   // 守护进程起来后会自己写 _watcher.lock
  const args = m.args || [];
  const isList = args.indexOf('--list') >= 0;
  const isTask = /tasklist/i.test(m.cmd || '');
  const isKill = /taskkill/i.test(m.cmd || '');
  const isPreview = args.some((a) => /preview\.py$/i.test(a));
  const isScan = isPreview && args.indexOf('--scan') >= 0;
  const tIdx = args.indexOf('--time');

  setTimeout(() => {
    if (isTask) {
      emit(m.reqId, 'out', { chunk: 'pythonw.exe ' + lockPid + ' Console 1 10,000 K\n' });
      emit(m.reqId, 'exit', { code: 0, ms: 120 });
      return;
    }
    if (isKill) {
      emit(m.reqId, 'exit', { code: 0, ms: 100 });
      return;
    }
    if ((m.args || []).some((a) => /print\("OK\|"/.test(a))) {
      emit(m.reqId, 'out', { chunk: 'OK|D:\\T\\python.exe\n' });
      emit(m.reqId, 'exit', { code: 0, ms: 900 });
      return;
    }
    if (isScan) {
      emit(m.reqId, 'out', { chunk: 'probe...\n@@SCAN@@' + JSON.stringify(SCAN_JSON) + '\n' });
      emit(m.reqId, 'exit', { code: 0, ms: 3000 });
      return;
    }
    if (isPreview) {
      const t = tIdx >= 0 ? Number(args[tIdx + 1]) : 3.8;
      if (t === -1) {
        emit(m.reqId, 'out', { chunk: bigPreview(previewJson(3.8)) });
        emit(m.reqId, 'exit', { code: 0, ms: 900 });
        return;
      }
      emit(m.reqId, 'out', { chunk: bigPreview(previewJson(t)) });
      emit(m.reqId, 'exit', { code: 0, ms: 900 });
      return;
    }
    if (isList) {
      emit(m.reqId, 'out', { chunk: '首次扫描完成, 等待 20s 复扫 ...\n' });
      emit(m.reqId, 'out', { chunk: '[t] 入队 (24.9min): ' + SRC + '\\第1季\\第01话.mkv\r\n' });
      emit(m.reqId, 'out', { chunk: SRC + '\\第1季\\第01话.mkv\r\n共 1 个待处理\r\n' });
      emit(m.reqId, 'exit', { code: 0, ms: 25000 });
      return;
    }
    emit(m.reqId, 'exit', { code: 0, ms: 300 });
  }, 30);
}

/* 真实输出里会夹着 ffmpeg 的杂音，顺手测一下「只认最后一条 marker」 */
function bigPreview(obj) {
  return 'ffmpeg version ...\n' + 'x'.repeat(200) + '\n@@PREVIEW@@' + JSON.stringify(obj) + '\n';
}

w.__SEND = function (m) {
  const type = m.type;
  const msg = m;
  if (type === 'register') {
    caps.push(msg.caps || {});
    reply(msg.id, true);
    return;
  }
  if (type === 'config') {
    Object.assign(lastCfg, msg.cfg || {});
    reply(msg.id, true);
    return;
  }
  if (type === 'toast' || type === 'label' || type === 'badge' || type === 'ticker') {
    reply(msg.id, true);
    return;
  }
  if (type === 'fs:stat') { reply(msg.id, fsStat(msg.path)); return; }
  if (type === 'fs:list') { reply(msg.id, fsList(msg.dir)); return; }
  if (type === 'fs:read') { reply(msg.id, fsRead(msg.path)); return; }
  if (type === 'fs:write') {
    written.push({ path: msg.path, text: msg.text });
    if (/_watcher\.lock$/.test(String(msg.path || ''))) lockPid = String(msg.text || '').trim();
    reply(msg.id, { ok: true, path: msg.path, size: String(msg.text || '').length });
    return;
  }
  if (type === 'exec') { reply(msg.id, { ok: true, reqId: msg.reqId, pid: 4242 }); startExec(msg); return; }
  if (type === 'exec:kill') { reply(msg.id, { ok: true }); return; }
  if (type === 'dialog:open') { reply(msg.id, { ok: false, canceled: true }); return; }
  if (type === 'open:path') { reply(msg.id, true); return; }
  reply(msg.id, true);
};

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function hello(cfg) {
  w.dispatchEvent(new w.MessageEvent('message', {
    data: { ns: 'nanonote:host', type: 'hello', inst: 'b1', cfg: cfg || {}, toolCfg: {}, silent: false }
  }));
}

function click(id) {
  const el = w.document.getElementById(id);
  el.dispatchEvent(new w.Event('click'));
}

function jobWritten() {
  const j = written.filter((x) => /job\.json$/.test(x.path)).pop();
  return j ? JSON.parse(j.text) : null;
}

(async function main() {
  w.eval(js);

  console.log('\n[1] hello → 表单回填 + register');
  hello({ src: SRC, out: '', name: '某番剧', script: SCRIPT, cq: 22, threads: 6, nvdec: false });
  await sleep(30);
  ok(caps.length === 1, '发了 register');
  ok(caps[0] && caps[0].label === '压制', 'label = 压制');
  ok(caps[0] && caps[0].ctx && caps[0].ctx[0].id === 'src', '有右键菜单项 src');
  ok(w.document.getElementById('src').value === SRC, '源目录回填');
  ok(w.document.getElementById('script').value === SCRIPT, '脚本路径回填');
  ok(w.document.getElementById('cq').value === '22', 'CQ 回填');
  ok(w.document.getElementById('nvdec').checked === false, 'NVDEC 勾选状态回填');

  console.log('\n[2] 干跑清单');
  click('btnList');
  await sleep(400);
  const job = jobWritten();
  ok(!!job, '写入了 job.json');
  if (job) {
    ok(job.out === OUT, 'out 留空时自动补 _MP4（' + job.out + '）');
    ok(job.size[0] === 1280 && job.size[1] === 720, 'size = [1280,720]');
    ok(job.cq === 22, 'CQ 用表单值');
    ok(job.cpu_threads === 6 && job.cpu_affinity === 6, '线程同时写 cpu_threads / cpu_affinity');
    ok(job.use_nvdec === false, 'use_nvdec 跟随勾选');
    ok(job.maxrate === '3500k' && job.bufsize === '7000k', '码率参数保持验证值');
    ok(job.dur_tolerance === 3.0 && job.stable_secs === 20, '容差 / 稳定期保持默认');
  }
  const rows = w.document.querySelectorAll('#items .row');
  ok(rows.length === 1, '清单解析出 1 条（实际 ' + rows.length + '）');
  if (rows.length) {
    ok(/第01话\.mkv/.test(rows[0].querySelector('.title').textContent), '清单标题是 mkv 文件名');
    ok(/24\.9 min/.test(rows[0].querySelector('.st').textContent), '清单里带时长 24.9 min');
    ok(new RegExp('_MP4').test(rows[0].querySelector('.sub').textContent), '清单里显示输出路径');
  }
  ok(/共 1 个待处理/.test(w.document.getElementById('log').textContent), '干跑输出进了日志区');
  ok(/\/\s*[1-9]\d*\s*集/.test(w.document.getElementById('cnt').textContent), '集数统计 = x / N 集（' + w.document.getElementById('cnt').textContent + '）');

  console.log('\n[3] 启动守护');
  lockPid = '';                 // 假装没在跑；守护进程起来后自己会写 lock
  click('btnStart');
  await sleep(4600);
  const dex = execs.filter((m) => (m.args || []).indexOf('--config') >= 0 && (m.args || []).indexOf('--list') < 0).pop();
  ok(!!dex, '拉起了 python');
  if (dex) {
    ok(dex.persist === true, 'persist = true（关掉 NanoNote 也继续压）');
    ok(/pythonw\.exe$/i.test(dex.cmd) || /python\.exe$/i.test(dex.cmd), '用 pythonw/python：' + dex.cmd);
    ok(dex.shell === false, 'shell = false（带空格的路径不会被拆）');
    ok((dex.args || []).indexOf('--config') > 0, 'args 里带 --config');
    ok(/job\.json$/.test((dex.args || [])[(dex.args || []).indexOf('--config') + 1] || ''), '配置指向 job.json');
  }
  ok(/守护中/.test(w.document.getElementById('pill').textContent), '状态变「守护中」：' + w.document.getElementById('pill').textContent);

  console.log('\n[4] 日志跟随 + 进度');
  logText = [
    '[t] 开始: ' + SRC + '\\第1季\\第01话.mkv',
    '[t]   编码: NVDEC硬解+scale_cuda显卡缩放 + h264_nvenc, 1280x720, 6 线程',
    '[t]     进度 12.5/24.9 min (50%)'
  ].join('\n');
  await sleep(2300);
  const lg = w.document.getElementById('log').textContent;
  ok(/进度 12\.5\/24\.9 min/.test(lg), '日志区读到 watcher.log 尾部');
  ok(w.document.getElementById('prog').style.width === '50%', '进度条 50%（实际 ' + w.document.getElementById('prog').style.width + '）');

  console.log('\n[5] 停止');
  click('btnStop');
  await sleep(900);
  ok(execs.some((m) => /taskkill/i.test(m.cmd || '')), '用 taskkill 收进程');
  ok(w.document.getElementById('btnStop').disabled === true, '停止后按钮禁用');

  console.log('\n[6] 字幕体检');
  click('btnScan');
  await sleep(700);
  const scanEx = execs.filter((m) => (m.args || []).indexOf('--scan') >= 0).pop();
  ok(!!scanEx, '拉起了 preview.py --scan');
  if (scanEx) {
    ok(scanEx.shell === false, '体检也是 shell=false');
    const ci = (scanEx.args || []).indexOf('--config');
    ok(ci > 0 && /job\.json$/.test(scanEx.args[ci + 1] || ''), '体检读同一份 job.json');
  }
  const wb = w.document.getElementById('warnbar');
  ok(wb.hidden === false, '体检后出现警告条');
  ok(/繁体/.test(wb.textContent), '警告条里点了繁体字幕：' + wb.textContent.slice(0, 60));
  ok(/没有软字幕/.test(wb.textContent), '警告条里提示了没有软字幕的集数');
  const r1 = w.document.querySelectorAll('#items .row')[0];
  const lb = r1 && r1.querySelector('.lb');
  ok(!!lb && /繁体中文/.test(lb.textContent), '清单行出现语言徽标：' + (lb ? lb.textContent : '无'));
  ok(!!lb && /\btc\b/.test(lb.className), '徽标语种样式 tc（橙）');
  ok(/字幕已体检/.test(w.document.getElementById('listhead').textContent), '清单头标注已体检');

  console.log('\n[7] 点开预览');
  r1.dispatchEvent(new w.Event('click', { bubbles: true }));
  await sleep(700);
  ok(w.document.getElementById('modal').hidden === false, '模态打开');
  const pvEx = execs.filter((m) => (m.args || []).indexOf('--file') >= 0).pop();
  ok(!!pvEx, '拉起了 preview.py --file');
  if (pvEx) {
    const fi = (pvEx.args || []).indexOf('--file');
    ok(/\.mkv$/i.test(pvEx.args[fi + 1] || ''), '--file 传的是 mkv 全路径');
    ok(pvEx.args.indexOf('--time') < 0, '首次不给 --time（交给脚本自动落到第一句对白）');
    const oi = (pvEx.args || []).indexOf('--out');
    ok(/pv\.jpg$/.test(pvEx.args[oi + 1] || ''), '预览图写到 data\\encode\\pv.jpg');
  }
  const img = w.document.getElementById('mimg');
  ok(/^data:image\/jpeg;base64,/.test(String(img.src || '')), '图片走 fs:read(hex) → data URL');
  ok(/繁体中文/.test(w.document.getElementById('mmsg').textContent), '非简体时弹黄条警告：' + w.document.getElementById('mmsg').textContent.slice(0, 40));
  ok(w.document.getElementById('mmsg').className.indexOf('warn') > 0, '警告条用 warn 样式');
  ok(w.document.getElementById('mtime').value === '00:00:03', '时间框回填 00:00:03（自动落点）');
  ok(/1 \/ 2 句/.test(w.document.getElementById('mwhere').textContent), '标出第 1/2 句');
  ok(/全片 00:24:54/.test(w.document.getElementById('mfoot').textContent), '页脚带全片时长');

  console.log('\n[8] 跳时间 / 下一句 / 关闭');
  w.document.getElementById('mtime').value = '10:30';
  click('mgo');
  await sleep(700);
  const pv2 = execs.filter((m) => (m.args || []).indexOf('--time') >= 0 && (m.args || []).indexOf('--file') >= 0).pop();
  ok(pv2 && pv2.args[pv2.args.indexOf('--time') + 1] === '630', '10:30 → --time 630');

  click('mnext');
  await sleep(700);
  const pv3 = execs.filter((m) => (m.args || []).indexOf('--time') >= 0 && (m.args || []).indexOf('--file') >= 0).pop();
  ok(pv3 && pv3.args[pv3.args.indexOf('--time') + 1] === '3.5', '下一句 → 循环回第一处对白 3.5s');

  click('mclose');
  ok(w.document.getElementById('modal').hidden === true, '关闭后模态隐藏');

  console.log('\n----------------------------------------');
  if (bad.length) {
    console.log('失败 ' + bad.length + ' 项 / 通过 ' + okCount + ' 项');
    bad.forEach((b) => console.log('  - ' + b));
    process.exit(1);
  }
  console.log('全部通过（' + okCount + ' 项）');
  w.close();
  process.exit(0);
})();



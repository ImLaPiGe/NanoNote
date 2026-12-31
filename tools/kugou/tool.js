'use strict';

/* ============================================================
 * 酷狗概念版控制台（NanoNote 工具页）
 *
 * 形态：常驻型 —— 轮询本地内核 HTTP 服务 + 兜底拉起内核进程
 * 依赖：core\KugouCore.exe（自带 HTTP 服务，监听 127.0.0.1）
 * 协议：iframe 里没有 fetch/fs/process，一律 postMessage 请宿主代劳
 * ============================================================ */

/* ---------------- 常量和状态 ---------------- */

const DEF = {
  port: 8765,          // 默认端口；被占时 startCore 会自动换一个
  exePath: '',
  pollMs: 1000,
  lightFx: true,
  autoStart: true,
  ticker: true,
  lan: true
};
const CFG = Object.assign({}, DEF);

let INST = '';
let busy = false;              // 单飞：上一轮 status 没回来就不发下一轮
let autoTried = false;         // 自动拉起内核只试一次，避免死循环
let needFull = false;          // 切歌后补一次时长

let playing = false;
let baseEst = 0;               // 进度锚点（酷狗上报的推算值）
let baseAt = 0;                // 锚点对应的 performance.now()
let durMs = 0;

let lastTitle = '';
let coverKey = '';              // 当前封面对应的歌名+歌手，避免每次轮询重复拉图
let coverSeq = 0;               // 切歌时作废旧请求，防止上一首封面晚到覆盖新歌
let volLoaded = false;          // 音量只在连上后拉一次，后续由滑块自己维护
let volBusy = false;
let lineCache = [];            // [{ time_ms, text }]
let curLineIdx = -2;
let lyricEmpty = '—';          // 没歌词时歌词区中央显示什么
let lastBadge = null;
let lastTicker = '';

let pollTimer = 0;
let coreRunning = false;
let lastSavedPort = 0;     // 已写进 toolCfg 的端口，避免每次连上都写盘
const CORE_REQ = 'kugou-core';  // 进程活着时再次 exec 会报"已被占用"，正好当运行标志
let nnActive = true;           // 当前便签栏是否可见（宿主切换时改）
let pollMsCache = 0;           // 记住轮询间隔，恢复时用
// 静默后台实例（config.json silent:true）只负责轮询内核、顶栏按钮和底部歌曲信息，
// 界面永远看不见：不要写 DOM、拉封面/歌词，也不要跑 rAF 进度/歌词绘制循环。
let headless = false;

/* ---------------- 通信层 ---------------- */

const pending = new Map();
let seq = 0;

function call(type, data) {
  return new Promise((resolve) => {
    const id = 'c' + (++seq);
    pending.set(id, resolve);
    parent.postMessage(Object.assign({ ns: 'nanonote:tool', type, id, inst: INST }, data), '*');
  });
}

function notify(type, data) {
  parent.postMessage(Object.assign({ ns: 'nanonote:tool', type, inst: INST }, data), '*');
}

function toast(text) {
  notify('toast', { text: String(text).slice(0, 80) });
}

/* ---------------- 小工具 ---------------- */

const $ = (id) => document.getElementById(id);

function fmt(ms) {
  if (ms == null || ms < 0) return '--:--';
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? h + ':' + String(m).padStart(2, '0') + ':' + ss : m + ':' + ss;
}

function dirOf(path) {
  return String(path).replace(/[\\/][^\\/]*$/, '');
}

// 从自身 URL 反推插件目录（file:///E:/.../kugou/index.html）
function pluginDir() {
  try {
    let p = decodeURIComponent(location.pathname || '');
    p = p.replace(/\/[^/]*$/, '').replace(/^\/+/, '');
    if (/^[A-Za-z]:/.test(p)) p = p.replace(/\//g, '\\');
    return p;
  } catch (e) {
    return '';
  }
}

function coreExe() {
  const custom = String(CFG.exePath || '').trim().replace(/^["']|["']$/g, '');
  if (custom) return custom;
  const dir = pluginDir();
  return dir ? dir + '\\core\\KugouCore.exe' : 'KugouCore.exe';
}

/* ---------------- HTTP（走宿主，iframe 自己 fetch 会被 file:// 挡掉） ---------------- */

/* 实际在用的端口。内核可能因默认端口被占而换到别的端口，
 * 所有请求都以这里为准，不能每次重算配置值。 */
let livePort = 0;
function curPort() { return livePort || (Number(CFG.port) || 8765); }

async function httpGet(path, timeout) {
  const url = 'http://127.0.0.1:' + curPort() + path;
  const r = await call('http', { url, method: 'GET', timeout: timeout || 5000 });

  if (!r) throw new Error('宿主无回执');

  // 网络层失败：ok=false 且带 error
  if (r.ok === false && r.error) {
    const map = {
      timeout: '请求超时',
      'net-fail': '连不上内核（服务没启动或端口不对）',
      'bad-url': '地址不合法',
      'bad-protocol': '协议不支持'
    };
    throw new Error(map[r.error] || r.error);
  }

  // HTTP 层失败（如 /seek 返回 400）：ok 也按 status 算
  if (r.ok === false) {
    let msg = 'HTTP ' + r.status;
    try {
      const j = JSON.parse(r.text);
      if (j && j.error) msg = j.error;
    } catch (e) { /* 非 JSON 就用状态码 */ }
    throw new Error(msg);
  }

  let data = null;
  try {
    data = JSON.parse(r.text);
  } catch (e) {
    throw new Error('返回不是 JSON');
  }
  if (data && data.ok === false) throw new Error(data.error || '内核返回失败');
  return data;
}

/* ---------------- 界面刷新 ---------------- */

function setConn(ok, lat, msg) {
  if (headless) return;
  const b = $('conn');
  b.textContent = ok ? '已连接' : (msg === 'connecting' ? '连接中…' : '未连接');
  b.className = 'badge' + (ok ? ' on' : '');
  $('lat').textContent = ok ? lat + ' ms' : '-- ms';
  // 能连上就说明端口上有内核在跑（可能是上次留下的常驻内核，exec:list 里看不到它）
  $('coreState').textContent = (coreRunning || ok) ? '内核运行中' : '内核未启动';
  // 恢复连接后别把旧报错留在页面上（错误条空着会自动隐藏）
  if (ok) $('err').textContent = '';
  else if (msg && msg !== 'connecting') $('err').textContent = '连接失败：' + msg;
}

function setBadge(on) {
  if (lastBadge === on) return;
  lastBadge = on;
  notify('badge', { on: !!on });
}

function pushTicker() {
  if (!CFG.ticker) return;
  const text = (lastTitle || '（无歌曲）') + (playing ? ' · 播放中' : ' · 已暂停');
  const cut = text.slice(0, 88);
  if (cut === lastTicker) return;   // 每秒轮询内容没变就别反复通知宿主改 DOM
  lastTicker = cut;
  notify('ticker', { text: cut });
}

// 律动灯光总闸：关掉后 body 加 fx-off，CSS 里所有动画/光层失效（性能兜底）
function applyFx() {
  if (headless) return;
  document.body.classList.toggle('fx-off', CFG.lightFx === false);
}

function appendLog(text) {
  if (!text || headless) return;
  const box = $('log');
  box.textContent += text;
  const lines = box.textContent.split('\n');
  if (lines.length > 300) box.textContent = lines.slice(-300).join('\n');
  box.scrollTop = box.scrollHeight;
}

function applyStatus(s) {
  const title = s.title || '（无歌曲）';
  playing = !!s.playing;
  baseEst = s.estimated_position_ms > 0 ? s.estimated_position_ms
          : (s.position_ms > 0 ? s.position_ms : 0);
  baseAt = performance.now();
  if (s.duration_ms) durMs = s.duration_ms;
  setBadge(playing);

  let songChanged = false;
  if (title !== lastTitle) {
    lastTitle = title;
    durMs = s.duration_ms || 0;
    songChanged = true;
  }
  if (headless) return;

  $('title').textContent = title;
  $('artist').textContent = [s.artist, s.album].filter(Boolean).join(' · ') || '—';

  // 切歌/首次拿到歌名时拉一次封面；同首歌轮询不重复请求
  const ck = (s.title || '') + '\u0000' + (s.artist || '');
  if (ck !== coverKey) {
    coverKey = ck;
    loadCover(s.title || '', s.artist || '');
  }

  // 韵动灯光的总开关：播放时呼吸/跳动/流光，暂停时全部静下来
  document.body.classList.toggle('playing', playing);

  const badge = $('state');
  badge.textContent = s.state || 'unknown';
  badge.className = 'badge' + (playing ? ' on' : (s.state === 'buffering' ? ' wait' : ''));

  $('k-code').textContent = s.state_code == null ? '--' : s.state_code;
  $('k-pos').textContent = fmt(s.position_ms);
  $('k-est').textContent = fmt(s.estimated_position_ms);
  $('k-age').textContent = s.updated_age_ms == null ? '--'
    : (s.updated_age_ms / 1000).toFixed(1) + ' s';
  $('k-dur').textContent = durMs ? fmt(durMs) : '未知（点「查时长」）';
  $('dur').textContent = durMs ? fmt(durMs) : '--:--';

  if (songChanged) {
    // 切歌：时长要重取（普通 /status 不带），歌词也要重拉
    needFull = true;
    loadLyrics();
  }
}

/* ---------------- 音量（cmd media_session volume，0~max 由模拟器决定） ---------------- */

function applyVolume(d) {
  if (!d || d.volume == null) return;
  const inp = $('vol');
  const max = d.max == null ? 30 : Number(d.max);
  const min = d.min == null ? 0 : Number(d.min);
  inp.min = String(min);
  inp.max = String(max);
  inp.value = String(d.volume);
  $('volv').textContent = d.volume + '/' + max;
}

async function fetchVolume() {
  if (volBusy) return;
  volBusy = true;
  try {
    applyVolume(await httpGet('/volume', 6000));
    volLoaded = true;
  } catch (e) {
    volLoaded = false;   // 下次轮询再试；部分旧引擎没有 volume 子命令
  } finally {
    volBusy = false;
  }
}

/* ---------------- 封面（内核 /cover 返回图片，经宿主 base64 传回） ---------------- */

async function loadCover(title, artist) {
  const seq = ++coverSeq;
  const art = $('art');
  const img = $('cover');
  img.hidden = true;
  img.removeAttribute('src');
  art.classList.remove('has-cover');
  if (!title) return;

  try {
    const url = 'http://127.0.0.1:' + curPort() + '/cover?title=' + encodeURIComponent(title)
      + '&artist=' + encodeURIComponent(artist || '');
    const r = await call('http', { url, method: 'GET', encoding: 'base64', timeout: 10000 });
    if (seq !== coverSeq) return;
    if (!r || r.ok !== true || !r.base64) return;   // 搜不到封面就保留频谱占位
    const ct = String((r.headers && r.headers['content-type']) || 'image/jpeg').split(';')[0];
    img.onload = () => {
      if (seq !== coverSeq) return;
      img.hidden = false;
      art.classList.add('has-cover');
    };
    img.onerror = () => {
      if (seq !== coverSeq) return;
      img.hidden = true;
      art.classList.remove('has-cover');
    };
    img.src = 'data:' + ct + ';base64,' + r.base64;
  } catch (e) { /* 封面失败不影响播放控制 */ }
}

/* ---------------- 歌词（本地按进度定位，不额外请求） ---------------- */

async function loadLyrics() {
  try {
    const d = await httpGet('/lyrics', 8000);
    const lines = Array.isArray(d.lines) ? d.lines.filter((x) => x && x.text) : [];
    $('k-lyr').textContent = lines.length ? lines.length + ' 行' : '无歌词';
    if (!lines.length) {
      // 接口通了但一行都没有：按"无歌词"处理，不报错
      lineCache = [];
      curLineIdx = -3;
      lyricEmpty = '暂无歌词';
      return;
    }
    lineCache = lines;
    lyricEmpty = '—';
    curLineIdx = -2;
  } catch (e) {
    lineCache = [];
    curLineIdx = -3;
    const msg = e.message || '';
    // 内核把"这首歌没歌词"也按 400 返回，别当故障写进日志
    const noLyric = /暂无歌词|无歌词|没有歌词|未找到歌词/.test(msg);
    lyricEmpty = noLyric ? '暂无歌词' : '歌词加载失败';
    $('k-lyr').textContent = lyricEmpty;
    if (!noLyric) appendLog('[歌词] ' + msg + '\n');
  }
}

function estimateMs() {
  return baseEst + (playing ? performance.now() - baseAt : 0);
}

function lineIndexAt(ms) {
  const a = lineCache;
  if (!a.length) return -1;
  let lo = 0, hi = a.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((a[mid].time_ms || 0) <= ms) { ans = mid; lo = mid + 1; }
    else { hi = mid - 1; }
  }
  return ans;
}

// 节流阈值：进度/歌词只在时间前进 200ms 以上时重绘。
// 之前每帧都写 textContent + style.width，60fps 下每秒 120 次样式失效，
// 叠加灯光动画会明显掉帧，这里改成"按需重绘"，rAF 仅作轻量调度。
const PAINT_STEP_MS = 200;
let lastPaintMs = -1e9;

let paintRaf = 0;
function paint() {
  paintRaf = 0;
  const est = estimateMs();
  if (Math.abs(est - lastPaintMs) >= PAINT_STEP_MS) {
    lastPaintMs = est;
    renderAt(est);
  }
  paintRaf = requestAnimationFrame(paint);
}

/* 切到别的便签栏后，iframe 只是被 display:none 隐藏，
 * document.hidden 依然是 false，rAF 会每帧空转、跟当前页抢渲染。
 * 所以由宿主在切换时显式通知暂停 / 恢复。 */
function setPaintActive(on) {
  if (headless) return;
  if (on) { if (!paintRaf) paintRaf = requestAnimationFrame(paint); }
  else if (paintRaf) { cancelAnimationFrame(paintRaf); paintRaf = 0; }
}
function renderAt(est) {
  const shown = durMs > 0 && est > durMs ? durMs : est;
  $('pos').textContent = fmt(shown < 0 ? 0 : shown);
  $('prog').style.width = durMs > 0 ? Math.min(100, (shown / durMs) * 100).toFixed(2) + '%' : '0%';

  if (!lineCache.length) {
    if (curLineIdx !== -3) {
      curLineIdx = -3;
      $('lp2').textContent = '';
      $('lprev').textContent = '';
      $('lnext').textContent = '';
      $('ln2').textContent = '';
      $('lcur').textContent = lyricEmpty;
      $('lcur').className = 'lcur none';
    }
    return;
  }

  const idx = lineIndexAt(est);
  if (idx !== curLineIdx) {
    curLineIdx = idx;
    const cur = idx >= 0 ? lineCache[idx].text : '';
    const prev = idx > 0 ? lineCache[idx - 1].text : '';
    const prev2 = idx > 1 ? lineCache[idx - 2].text : '';
    const next = (idx >= 0 && idx + 1 < lineCache.length) ? lineCache[idx + 1].text : '';
    const next2 = (idx >= 0 && idx + 2 < lineCache.length) ? lineCache[idx + 2].text : '';
    $('lp2').textContent = prev2;
    $('lprev').textContent = prev;
    // 每次换行都让当前句重新淡入，配合灯光有"跟着唱"的节奏感
    const curEl = $('lcur');
    curEl.className = 'lcur';
    curEl.textContent = cur || '—';
    if (cur) {
      void curEl.offsetWidth;          // 强制重排，动画才会重播
      curEl.className = 'lcur swap';
    } else {
      curEl.className = 'lcur none';
    }
    $('lnext').textContent = next;
    $('ln2').textContent = next2;
  }
}

/* ---------------- 轮询 ---------------- */

async function fetchFull() {
  try {
    const s = await httpGet('/status?full=1', 10000);
    if (s.duration_ms) {
      durMs = s.duration_ms;
      $('k-dur').textContent = fmt(durMs);
      $('dur').textContent = fmt(durMs);
    }
  } catch (e) {
    appendLog('[时长] ' + e.message + '\n');
  }
}

async function poll(fast) {
  if (busy) return;
  busy = true;
  const t0 = performance.now();
  try {
    // 本地回环，正常 10ms 就回。fast = 首轮，超时压到 600ms：
    // 端口猜错时别让用户对着「连接中」等两秒。
    const s = await httpGet('/status', fast ? 600 : 2000);
    const lat = Math.round(performance.now() - t0);
    if (!headless) $('err').textContent = '';
    setConn(true, lat);
    // livePort 为空说明这次用的是 CFG.port —— 记下来，下次直接连
    if (!livePort) livePort = Number(CFG.port) || 8765;
    rememberPort(livePort);
    applyStatus(s);
    if (!headless) {
      if (!volLoaded) fetchVolume();
      if (needFull) { needFull = false; fetchFull(); }
    }
    pushTicker();
    autoTried = false;
  } catch (e) {
    // 首轮失败只是「这个端口没人」，界面先显示连接中，别弹红字
    volLoaded = false;
    setConn(false, 0, fast ? 'connecting' : e.message);
    if (CFG.autoStart && !coreRunning && !autoTried) {
      autoTried = true;
      /* 起内核之前先扫一遍：可能已经有一个跑在别的端口上（上次崩溃留下的
       * 死监听把配置端口占死了，在原端口起必然绑不上）。 */
      const found = await discoverPort();
      if (found && found !== curPort()) {
        livePort = found;
        autoTried = false;
        poll();
        return;
      }
      startCore();
    }
  } finally {
    busy = false;
  }
}

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  const ms = Math.max(300, Number(CFG.pollMs) || 1000);
  pollMsCache = ms;
  // 工具页在后台（切到别的栏）时不必每秒请求内核
  if (typeof nnPageActive === 'function' && !nnPageActive()) { pollTimer = 0; return; }
  pollTimer = setInterval(poll, ms);
}

/* 宿主切换标签时调用：active=false 停掉轮询与绘制，true 恢复 */
function nnPageActive() { return nnActive; }
window.nnSetActive = function (on) {
  // 静默后台实例常驻轮询（顶栏/底部信息要用），但不参与界面绘制
  if (headless) return;
  nnActive = !!on;
  setPaintActive(nnActive);
  if (nnActive) {
    if (!pollTimer && pollMsCache) pollTimer = setInterval(poll, pollMsCache);
    if (pollTimer) poll();
  } else if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = 0;
  }
};

/* ---------------- 播放控制 ---------------- */

const ACT_LABEL = { previous: '上一首', toggle: '播放/暂停', next: '下一首', stop: '停止' };

async function act(name) {
  try {
    $('err').textContent = '';
    await httpGet('/' + name, 10000);
    await poll();
  } catch (e) {
    $('err').textContent = (ACT_LABEL[name] || name) + ' 失败：' + e.message;
  }
}

/* ---------------- 内核进程（宿主 exec 托管） ---------------- */

/* 选一个可用端口。三种情况分开处理：
 *   · 端口上有内核在正常响应  → 直接复用，不重复起进程
 *   · 连接被拒（net-fail）    → 端口空闲，就用它
 *   · 连得上但没响应（timeout）→ 残留监听，跳过，往后找
 * 判定走宿主 http 代理，超时很短，不会拖慢启动。 */
/* 端口探测：本地回环，正常内核 10ms 内就回。
 * 350ms 足够区分「活着」和「死监听」，再长就是白等 —— 扫 20 个端口时
 * 每个多等 500ms，加起来就是十几秒的「连接很慢」。 */
function isCoreReply(r) {
  // 认内核只认 service 字段：/status 成功和 400/500 失败回包都带 "service":"kugou-core"
  if (!r || typeof r.text !== 'string' || !r.text) return false;
  try {
    const j = JSON.parse(r.text);
    return !!(j && j.service === 'kugou-core');
  } catch (e) { return false; }
}

async function portState(port) {
  const r = await call('http', {
    url: 'http://127.0.0.1:' + port + '/status', method: 'GET', timeout: 350
  });
  if (r && typeof r.status === 'number' && r.status > 0) {
    // 光「有 HTTP 回话」不算数：8777 上的 datasheet 切片台对 /status 回 404 HTML，
    // 之前被当成内核，lastPort 还被写成 8777，连接就死活起不来了
    return isCoreReply(r) ? 'alive' : 'stuck';
  }
  if (r && r.error === 'net-fail') return 'free';
  return 'stuck';                       // timeout / 其它：占着不回话
}

/* 扫一遍端口区间，返回第一个「真的有内核在回话」的端口；找不到返回 0。
 * **并行探**：串行扫最坏要 20 × 350ms，而且死监听端口每个都卡满超时。
 * 并行总耗时 = 最慢的那一个，一次就够。 */
async function discoverPort() {
  const want = Number(CFG.port) || 8765;
  const ports = [];
  for (let p = want; p <= want + 20; p++) ports.push(p);
  const sts = await Promise.all(ports.map((p) => portState(p)));
  for (let i = 0; i < ports.length; i++) {
    if (sts[i] === 'alive') return ports[i];
  }
  return 0;
}

/* 上次连通的端口存本地，下次启动先照着连 —— 不必等扫描结果 */
function rememberPort(p) {
  try { localStorage.setItem('kugou:lastPort', String(p)); } catch (e) {}
  // localStorage 在 file:// 下不一定稳，再存一份到宿主侧 toolCfg（只在变化时写）
  if (p && p !== lastSavedPort) {
    lastSavedPort = p;
    try { notify('config', { cfg: { lastPort: p } }); } catch (e) {}
  }
}
function cachedPort() {
  try { return Number(localStorage.getItem('kugou:lastPort')) || 0; } catch (e) { return 0; }
}

async function pickPort(want) {
  const st0 = await portState(want);
  if (st0 === 'alive') return want;     // 已有内核，直接用
  if (st0 === 'free') return want;
  /* stuck：端口被占着但不回话，最常见的就是上次的 KugouCore 没退干净
   * （内核被强杀 / 应用直接关掉）。先确认占用者是不是自家内核：
   * 是就毙掉，端口还用原来那个 —— 否则每重启一次端口就往后挪一个。 */
  if (await killStaleOnPort(want)) {
    await new Promise((r) => setTimeout(r, 400));
    const again = await portState(want);
    if (again !== 'stuck') return want;
  }
  for (let p = want + 1; p <= want + 20; p++) {
    const st = await portState(p);
    if (st === 'alive') return p;
    if (st === 'free') return p;
  }
  return want;
}

/* 找出占着 port 的监听进程，是 KugouCore 就 taskkill 掉。
 * 返回 true 表示确实杀了一个自家残留进程。 */
async function killStaleOnPort(port) {
  const tag = Date.now().toString(36);
  const ns = await call('exec', {
    reqId: 'ns' + tag,
    cmd: 'netstat',
    args: ['-ano', '-p', 'TCP'],
    shell: false,
    encoding: 'utf8'
  });
  if (!ns || ns.code !== 0) return false;
  const re = new RegExp(':' + port + '\\s+\\S+\\s+LISTENING\\s+(\\d+)', 'i');
  const m = re.exec(String(ns.text || ''));
  if (!m) return false;
  const pid = m[1];
  if (!pid || pid === '0') return false;

  const tl = await call('exec', {
    reqId: 'tl' + tag,
    cmd: 'tasklist',
    args: ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'],
    shell: false,
    encoding: 'utf8'
  });
  const name = String((tl && tl.text) || '').toLowerCase();
  if (name.indexOf('kugoucore') < 0) return false;   // 不是自家进程，别乱杀

  await call('exec', {
    reqId: 'tk' + tag,
    cmd: 'taskkill',
    args: ['/PID', pid, '/F'],
    shell: false,
    encoding: 'utf8'
  });
  return true;
}

async function startCore() {
  if (coreRunning) { toast('内核已在运行'); return; }
  // 先看看是不是已经有一个在跑（上次退出时故意留下的常驻内核）——
  // 找到就直接接上，别再 spawn 一个去撞端口
  const alive = await discoverPort();
  if (alive) {
    coreRunning = true;
    livePort = alive;
    toast('内核已在运行（端口 ' + alive + '）');
    setTimeout(poll, 300);
    return;
  }
  const exe = coreExe();

  const st = await call('fs:stat', { path: exe });
  if (!st || !st.ok) {
    $('err').textContent = '找不到内核文件：' + exe + '（设置 → 工具 → 酷狗 可改路径）';
    return;
  }

  // 端口被占（常见于上次内核被强杀后监听没释放）时换一个，
  // 否则新内核绑不上端口，页面会一直「连不上」。
  const want = Number(CFG.port) || 8765;
  let port = await pickPort(want);
  // 端口可能被「幽灵监听」（占用 PID 实际已不存在，连它 net-fail、bind 又失败）骗成空闲：
  // 起完等半秒探一下，真监听到了才算数，否则换下一个端口重来
  for (let attempt = 0; attempt < 4; attempt++) {
    const args = ['server', '--port', String(port)];
    if (CFG.lan !== false) args.push('--lan');
    const r = await call('exec', {
      reqId: CORE_REQ,
      cmd: exe,
      args: args,
      cwd: dirOf(exe),
      shell: false,
      encoding: 'utf8',
      // 常驻内核：关掉 NanoNote 也继续放歌，下次启动靠端口发现接回来
      persist: true
    });

    if (r && r.ok) {
      await new Promise((res) => setTimeout(res, 700));
      const probe = await portState(port);
      if (probe === 'alive') {
        coreRunning = true;
        livePort = port;
        $('err').textContent = '';
        toast('内核已启动，端口 ' + port + (port === want ? '' : '（' + want + ' 被占用，已自动换端口）'));
        setTimeout(poll, 700);
        return;
      }
      // 没监听上（端口被幽灵占着，内核秒退）：清掉这次 exec，往后找空闲端口再试
      try { await call('exec:kill', { reqId: CORE_REQ }); } catch (e) {}
      coreRunning = false;
      let next = 0;
      for (let p = port + 1; p <= want + 20; p++) {
        const s = await portState(p);
        if (s === 'alive') {
          coreRunning = true;
          livePort = p;
          toast('内核已在运行（端口 ' + p + '）');
          setTimeout(poll, 300);
          return;
        }
        if (s === 'free') { next = p; break; }
      }
      if (!next) break;
      port = next;
      continue;
    }

    const msg = (r && r.error) || '启动失败';
    if (/占用/.test(msg)) {
      // 上次启动的进程还活着（比如刷新过工具栏），直接复用 —— 端口必须记住，
      // 否则 curPort() 还指着配置里那个，接着超时。
      coreRunning = true;
      livePort = port;
      toast('内核已在运行（端口 ' + port + '）');
      setTimeout(poll, 300);
      return;
    }
    $('err').textContent = '内核启动失败：' + msg;
    return;
  }
  $('err').textContent = '内核启动失败：内核端口 ' + want + '~' + (want + 20) + ' 都没能监听';
}

async function stopCore() {
  await call('exec:kill', { reqId: CORE_REQ });
  coreRunning = false;
  setConn(false, 0);
  $('coreState').textContent = '正在停止内核…';
  appendLog('\n[已请求停止内核]\n');
}

function onExecEvent(m) {
  if (m.reqId !== CORE_REQ) return;
  if (m.kind === 'out' || m.kind === 'err') {
    const chunk = m.chunk || '';
    // 内核启动后每处理一个请求才打日志，全部转进去会刷屏，只保留非空行
    if (chunk.trim()) appendLog(chunk);
  } else if (m.kind === 'exit') {
    coreRunning = false;
    appendLog('\n[内核退出 code=' + m.code + ']\n');
    setConn(false, 0);
  } else if (m.kind === 'error') {
    coreRunning = false;
    appendLog('\n[内核错误] ' + m.message + '\n');
    setConn(false, 0);
    // 出错时把日志展开，不然收着看不到
    const box = $('logbox');
    if (box) box.open = true;
  }
}

/* ---------------- 能力声明 ---------------- */

const CAPS = {
  label: '♪ 酷狗',
  badge: false,
  ticker: true,

  // 不注册快捷键：宿主没有全局热键位，commands 只是给菜单项挂加速键，
  // 既然不用快捷键，四个动作就全部改由 menu 注册
  menu: [
    { id: 'previous', label: '酷狗 上一首' },
    { id: 'toggle', label: '酷狗 播放/暂停' },
    { id: 'next', label: '酷狗 下一首' },
    { id: 'stop', label: '酷狗 停止' }
  ],

  // 顶栏一级按钮（排在宿主设置键左边），不经二级菜单，点一下就生效。
  // 图标一律用 SVG path（以 M 开头，24 视口）：⏮/⏭ 这类 U+23xx 字形在 Windows
  // 字体里常常缺字，会被兜底成方块套三角，和宿主的线描图标完全不同款。
  topbar: [
    { id: 'previous', title: '酷狗 上一首', icon: 'M7.5 6.5v11M18 6.8L9.8 12 18 17.2z' },
    { id: 'toggle', title: '酷狗 播放/暂停', icon: 'M9 6.8L18 12 9 17.2z' },
    { id: 'next', title: '酷狗 下一首', icon: 'M16.5 6.5v11M6 6.8L14.2 12 6 17.2z' }
  ],

  settings: [
    { key: 'port', label: '内核端口', type: 'number', def: 8765 },
    { key: 'exePath', label: '内核路径', type: 'text', def: '',
      hint: '留空用插件目录 core\\KugouCore.exe' },
    { key: 'pollMs', label: '轮询间隔 (ms)', type: 'number', def: 1000, hint: '最小 300' },
    { key: 'lightFx', label: '律动灯光动画', type: 'check', def: true,
      hint: '关掉可减轻卡顿，只保留静态配色' },
    { key: 'autoStart', label: '连不上自动启动内核', type: 'check', def: true },
    { key: 'ticker', label: '底部信息条显示歌曲', type: 'check', def: true },
    { key: 'lan', label: '手机遥控（局域网）', type: 'check', def: true,
      hint: '允许同一 Wi-Fi 下的手机/电脑通过 /remote 看歌词并切歌；关闭后只监听本机' }
  ]
};

/* ---------------- 生命周期 ---------------- */

async function onHello(m) {
  INST = m.inst || '';
  headless = !!m.silent;
  Object.assign(CFG, DEF, m.toolCfg || {});
  applyFx();
  notify('register', { caps: CAPS });
  appendLog('插件目录：' + (pluginDir() || '(未知)') + '\n内核路径：' + coreExe() + '\n');

  // 刷新工具栏会重建页面但进程还在，先接回来
  try {
    const list = await call('exec:list');
    if (Array.isArray(list) && list.some((x) => x && x.reqId === CORE_REQ)) {
      coreRunning = true;
      appendLog('[已接回运行中的内核]\n');
    }
  } catch (e) { /* 没接回也不影响 */ }

  /* 端口：先用上次连通的（缓存），没有就按配置。不等扫描 —— 首屏立刻发请求。
   * 扫描放到后面并行做，找到了再切过去。 */
  const cached = Number(m.toolCfg && m.toolCfg.lastPort) || cachedPort();
  if (cached) { livePort = cached; lastSavedPort = cached; }
  setConn(false, 0, 'connecting');

  startPolling();
  poll(true);   // 首轮用短超时，猜错端口也不会卡两秒
  // 界面绘制循环等 hello 确定是否静默实例、是否当前可见后再启动
  if (!headless) setPaintActive(nnActive);

  discoverPort().then((found) => {
    if (!found) return;
    if (found === curPort()) { rememberPort(found); return; }
    livePort = found;
    rememberPort(found);
    appendLog('[内核在端口 ' + found + ']\n');
    // busy 时 poll 会直接 return，等这一轮结束再补
    if (busy) setTimeout(() => poll(), 60);
    else poll();
  }).catch(() => {});
}

window.addEventListener('message', (e) => {
  const m = e.data;
  if (!m || m.ns !== 'nanonote:host') return;

  switch (m.type) {
    case 'hello':
      onHello(m);
      break;

    case 'result': {
      const r = pending.get(m.id);
      if (r) { pending.delete(m.id); r(m.value); }
      break;
    }

    case 'exec:event':
      onExecEvent(m);
      break;

    case 'ctx:invoke':
      // menu（工具命令二级菜单）/ topbar（顶栏按钮）都走这里，按 id 分发
      if (Object.prototype.hasOwnProperty.call(ACT_LABEL, m.id)) act(m.id);
      break;

    case 'toolcfg': {
      const prevLan = CFG.lan !== false;
      Object.assign(CFG, m.cfg || {});
      if ((CFG.lan !== false) !== prevLan && coreRunning) toast('手机遥控监听已改，停止再启动内核后生效');
      applyFx();
      startPolling();
      poll();
      break;
    }
  }
});

/* ---------------- 事件绑定 ---------------- */

document.querySelectorAll('button[data-act]').forEach((b) => {
  b.addEventListener('click', () => {
    b.disabled = true;
    act(b.dataset.act).finally(() => { b.disabled = false; });
  });
});

$('vol').addEventListener('input', () => {
  const inp = $('vol');
  $('volv').textContent = inp.value + '/' + inp.max;
});

$('vol').addEventListener('change', async () => {
  const inp = $('vol');
  if (volBusy) return;
  volBusy = true;
  try {
    $('err').textContent = '';
    applyVolume(await httpGet('/volume?set=' + encodeURIComponent(inp.value), 8000));
  } catch (e) {
    $('err').textContent = '音量设置失败：' + e.message;
  } finally {
    volBusy = false;
  }
});

$('btn-full').addEventListener('click', async () => {
  const b = $('btn-full');
  b.disabled = true;
  $('err').textContent = '';
  await fetchFull();
  b.disabled = false;
});

$('btn-remote').addEventListener('click', async () => {
  try {
    const info = await httpGet('/remote-info', 4000);
    if (!info || info.lan !== true) {
      toast('内核未开启局域网访问，请先点“停止内核”再“启动内核”');
      return;
    }
    const urls = Array.isArray(info.urls) ? info.urls : [];
    if (!urls.length) {
      toast('没找到局域网地址，请确认电脑已连接 Wi-Fi 或有线网络');
      return;
    }
    const url = urls[0];
    await call('clipboard', { text: url });
    toast('手机遥控地址已复制：' + url);
  } catch (e) {
    toast('获取遥控地址失败：' + (e.message || ''));
  }
});

$('btn-start').addEventListener('click', startCore);
$('btn-stop').addEventListener('click', stopCore);
$('btn-reload').addEventListener('click', () => { autoTried = false; poll(); });
$('btn-clear').addEventListener('click', (e) => {
  // 按钮在 summary 里，不拦一下会顺手把日志折叠/展开
  e.preventDefault();
  e.stopPropagation();
  $('log').textContent = '';
});

// 刷新工具栏只清定时器，不停内核：内核是常驻服务，下次用 exec:list 接回来
window.addEventListener('beforeunload', () => {
  try {
    if (pollTimer) clearInterval(pollTimer);
    lastBadge = null;
    notify('badge', { on: false });
  } catch (e) { /* 卸载阶段发不出去就算了 */ }
});

// 绘制循环不在这里启动：等宿主 hello 确定是否静默实例、以及当前是否可见后再启动，
// 静默后台实例不跑 rAF。

/* ---------- 交互策略：滚轮怎么切便签栏 ----------
 * 工具页是独立 iframe，宿主收不到这里的 wheel 事件，需要工具页主动上报。
 */
window.addEventListener('wheel', function (e) {
  if (e.ctrlKey || !e.deltaY) return;
  if (window.__nnWheelLocked && window.__nnWheelLocked()) return;   // 宿主锁了滚轮切页：交还给页面
  if (NN_WHEEL_MODE === 'off') return;              // 整页不接管，工具自己滚
  if (NN_WHEEL_MODE === 'except') {                 // 只把指定小框留给工具
    for (var i = 0; i < NN_WHEEL_KEEP.length; i++) {
      var box = document.querySelector(NN_WHEEL_KEEP[i]);
      if (box && box.contains(e.target)) return;
    }
  }
  // 其余位置：滚轮一律切便签栏，页面本身不滚
  e.preventDefault();
  notify('wheel', { dy: e.deltaY, mode: e.deltaMode || 0 });
}, { passive: false });

/* 酷狗：整页都能滑着切栏；只有日志小框（可滚动的 pre）留给它自己，
 * 那里是用来翻调试记录的，被切栏打断很难受。 */
var NN_WHEEL_MODE = 'except';
var NN_WHEEL_KEEP = ['#log'];

/* 宿主的「滚轮切页」锁：锁上就把滚轮完整还给页面 */
(function () {
  var locked = false;
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.ns !== 'nanonote:host') return;
    if (d.type === 'wheelLock') locked = !!d.on;
    else if (d.type === 'result' && d.id === 'nn-wheel-lock') locked = !!d.value;
  });
  window.__nnWheelLocked = function () { return locked; };
  try { parent.postMessage({ ns: 'nanonote:tool', type: 'wheelLock', id: 'nn-wheel-lock' }, '*'); } catch (err) {}
})();
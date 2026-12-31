---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: d1d8419e85eb2e47a955ccaa2092ec7b_542d1f7bf0b811f189f7525400f8a581
    ReservedCode1: EHzLXFyZCyVUQ3H17C1EJo2DK/NTFhHRWGGmpzgcZNf8XxTuo+CR2SMos76UAr9aJ7iahl4jl7/bp3WZDLXTrKbEBoc1rA3k8Xnl2XEB9E8phhEu5mQHpGX7tY6RwbNK2rVsrQLDOTAfPx2nNGjK2HlXRWIK26jempbFqcT3qwL3DVXQ3BjPHw/EHeA=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: d1d8419e85eb2e47a955ccaa2092ec7b_542d1f7bf0b811f189f7525400f8a581
    ReservedCode2: EHzLXFyZCyVUQ3H17C1EJo2DK/NTFhHRWGGmpzgcZNf8XxTuo+CR2SMos76UAr9aJ7iahl4jl7/bp3WZDLXTrKbEBoc1rA3k8Xnl2XEB9E8phhEu5mQHpGX7tY6RwbNK2rVsrQLDOTAfPx2nNGjK2HlXRWIK26jempbFqcT3qwL3DVXQ3BjPHw/EHeA=
---

# 酷狗（NanoNote 工具）

控制安卓设备（应用宝模拟器 / USB 调试手机）里的酷狗概念版（`com.kugou.android.lite`）：看歌名、进度、当前歌词，
点按钮上一首 / 播放暂停 / 下一首 / 停止。

形态：**常驻型**（宿主 `exec` 托管内核进程 + `http` 轮询本地服务 + `caps` 提供徽标/快捷键/顶栏按钮）。

## 目录

```
tools/kugou/
  config.json          工具清单（id / name / entry / width / height）
  index.html           页面结构
  tool.css             配色调自 04-常见形态.md，跟宿主一体
  tool.js              通信层 + 轮询 + 歌词定位 + 内核拉起
  core/KugouCore.exe   C# 原生内核，自带 HTTP 服务（约 31 KB，.NET Framework）
```

## 用起来

1. 启动应用宝模拟器或连接开启 USB 调试的手机，并装好酷狗概念版
2. 应用里右键顶栏 → 刷新工具栏 → 右键顶栏 → 新建工具 → 选「酷狗」
3. 首次进来点「启动内核」；之后每次自动连（可在设置里开自动启动）

## 通信要点（对照 `_docs`）

| 事情 | 做法 |
|---|---|
| 注册 | 收到 `hello` 后 `register`，`inst` 用 `hello.inst` |
| 调本地服务 | `call('http', {url, timeout})` —— iframe 自己 fetch 会被 `file://` 挡 |
| 拉内核进程 | `call('exec', {reqId, cmd, args, cwd, shell:false, encoding})` |
| 内核输出 | 监听 `exec:event`，`kind` 为 `out`/`err`/`exit`/`error` |
| 停止内核 | `call('exec:kill', {reqId})`（宿主 `taskkill /T /F`） |
| 刷新后接回 | `hello` 里 `exec:list`，命中固定 `reqId: 'kugou-core'` 就认为内核在跑 |
| 徽标 / 信息条 | `notify('badge')` / `notify('ticker')`，ticker 每轮重发（2.6 s 会淡出） |
| 切歌菜单 | `caps.menu`：上一首、播放/暂停、下一首、停止，四项都在顶栏右键 →「工具命令」二级菜单里 |
| 顶栏按钮 | `caps.topbar`：上一首、播放、下一首三个线描图标（SVG path，`M` 开头 24 视口），排在宿主设置键左边，一级直出、不经二级菜单 |
| 快捷键 | 不注册。宿主没给工具留全局热键位，`caps.commands` 只是给菜单项挂加速键，本插件不用 |
| 设置项 | `caps.settings`：端口、内核路径、轮询间隔、自动启动、信息条、手机遥控（局域网） |

> 图标不要用 `⏮` `⏭` 这类 U+23xx 字符：Windows 字体缺字时会被兜底成"方块套三角"，跟宿主的线描图标完全不同款，还会和 `▶` 混在一起显得不统一。`caps.topbar` 的 `icon` 以 `M` + 坐标开头即按 SVG path 渲染（`viewBox` 固定 24，样式取 `.tool svg`，`fill:none` 走描边）。

## 内核接口（KugouCore.exe）

`GET /health`、`/status`、`/status?full=1`（带 `duration_ms`）、`/play`、`/pause`、
`/toggle`、`/play-pause`、`/stop`、`/next`、`/previous`、`/rewind`、`/forward`（或 `/fast-forward`）、
`/volume`（GET 查询；`?set=N` 设置；`?adj=raise|lower` 增减）、
`/lyrics`（`lines[].time_ms/text`）、`/current-line`、
`/cover`（当前歌曲封面图片；可带 `title`/`artist` 参数，结果缓存在 `core/封面缓存/`）、
`/remote`（内置手机遥控页面）、`/remote-info`（返回当前监听模式与局域网遥控地址）。

## 手机遥控（局域网）

- 插件设置里「手机遥控（局域网）」默认开启，启动内核时附加 `--lan`，监听 `0.0.0.0`；关闭后只监听 `127.0.0.1`。
- 在酷狗工具页点「手机遥控」按钮，会自动复制 `http://电脑局域网IP:端口/remote` 到剪贴板；同一 Wi-Fi 下的手机/平板/其他电脑用浏览器打开即可看封面、歌词、进度，并控制上一首/播放暂停/下一首/停止/音量。
- 页面内嵌在 `core/remote.html`，编译时作为资源打进 `KugouCore.exe`（`build.ps1` 已带 `/resource:`），部署只需要一个 exe。
- 局域网内任何能访问该端口的设备都能控制播放，请只在可信网络开启；手机打不开时检查 Windows 防火墙是否放行 KugouCore.exe 的入站连接（专用网络）。
- 蓝牙耳机/车机的标准 AVRCP 协议只传歌名、歌手和播放/暂停/切歌控制，不能传逐句歌词；需要歌词屏显时用上面的网页遥控（或让其他设备打开该网页）。

## 界面约定（2026-12 改版）

- 结构自上而下：顶栏（连接徽标 / 延迟 / 启动·停止·重连）→ 当前播放卡（歌名歌手 + 状态徽标 + 单行进度条 + 控制键）→ 歌词卡（远·近·当前·近·远 五行）→ 六格详情（固定 3 列 × 2 行）→ 错误条 → 内核日志。
- 内核日志默认收起（`<details>`），点标题栏展开；日志里点「清日志」不会顺带折叠（JS 已 `stopPropagation`），内核报错时自动展开。
- 错误条 `#err` 没有内容时整条不占位（`#err:empty` 隐藏），避免留白。
- **无歌词不是故障**：`/lyrics` 对没歌词的歌返回 400 + `暂无歌词`，界面在歌词区中央显示「暂无歌词」，不写日志、不显示错误；只有真异常才写 `[歌词]` 日志。
- 改版后的样式变量仍集中在 `tool.css` 的 `:root`，换肤只动那里。

## 律动灯光（2026-12 紧凑化）

统一开关是 `body.playing`：`tool.js` 的 `applyStatus()` 里由 `/status` 的 `playing` 字段切换，暂停即全套灯光静下来（保留极淡静态底光），不发绿光抖屏。

- 背景光层 `.glow`：三层柔光（绿 + 绿 + 暖棕）固定在底层，播放时各自 `drift1/2/3` 缓慢漂移呼吸。
- 主灯：播放卡 `.now-card::after` 一条 3px 横扫光带（`sweep` 3.4s）。
- 卡片：`.card` 背景降到 80% 白，让背景光透上来；播放时淡绿描边 + 内发光。
- 频谱挂件 `.viz`：播放卡左侧 5 根竖条 `beat` 跳动，各条 duration/delay 不同，避免整齐划一。
- 进度条：`.track > i` 播放时跑 `flow` 流光，轨道加外发光。
- 标识点：连接 / 播放徽标 `::before` 播放时 `pulse` 呼吸。
- 歌词：换行时当前句 `lyricIn` 淡入；五行歌词用 `justify-content:space-evenly` 铺满歌词卡，防止中间挤、上下空。
## 性能优化（2026-12 卡顿修复）

反馈"有点卡"后按渲染开销做了几处收敛，观感基本不变但掉帧明显减少：

- **绘制循环节流**：`paint()` 原先每帧都写 `#pos` 文本和 `#prog` 宽度，60fps 下每秒 120 次样式失效。现在拆成 `paint()`（只调度）+ `renderAt(est)`（真正改 DOM），只有歌词进度前进 ≥ `PAINT_STEP_MS`（200ms）才重绘。
- **去掉高斯模糊**：背景光层 `.glow i` 原有 `filter:blur(44px)`，三层大半径模糊每帧重算极贵。改用 `radial-gradient` 自带的多段柔化过渡，视觉边缘仍柔和，省掉滤镜开销。
- **动画只走 transform**：主灯光带 `sweep` 和进度条流光 `flow` 原来动 `background-position`（会触发渐变重绘），现在各由一条伪元素做 `translate3d` 位移，走合成层。
- **顶栏去模糊**：`.bar` 的 `backdrop-filter:blur(6px)` 去掉，背景提到 96% 白。顶栏本来就是浅色，模糊看不出来但很费。
- **新增设置项「律动灯光动画」**（`caps.settings` 里的 `lightFx`，默认开）：关掉后 `body` 加 `.fx-off`，背景光层、光带、频谱跳动、徽标呼吸、歌词淡入全部停用，只留静态配色。低配机或追求极致流畅时用。

### 卡顿时怎么排查

1. 先看设置里把「轮询间隔」调到 2000ms，若明显顺了 → 主因在 `/status` 轮询或内核响应，不在前端动画。
2. 关掉「律动灯光动画」，若顺了 → 主因在合成/重绘，可保留轻量模式使用。
3. 都不用还卡 → 用内核 CLI 摸延迟（`status` 约 60ms、`next/previous` 约 550ms），确认是模拟器侧慢。

- 紧凑值：`.body` padding 10 / gap 9，`.card` padding 12×13，`.song` 18.5px，`.track` 高 6px，控制键高 30px，`.lyric` min-height 92px，详情格 gap 6px，日志区 96px。

## 已知限制

- **不支持精确 seek**：`/seek` 返回 400。进度条是"上报值 + 本地时间差"推算出来的，不是精确播放位置。
- 酷狗切歌过渡期会上报 `position=0` 或 `-1`，进度条会短暂归零，属正常。
- 时长要靠 `/status?full=1`（会联网查酷狗，约 180 ms），所以只在切歌时补一次，平时用缓存。
- 需要模拟器活着 + 酷狗在播；不然 `/status` 会返回错误，界面显示"连接失败"。
- **adb 串号是自动发现的**：应用宝电脑版每次启动会挑一个空闲端口做 adb 调试口（常见 `127.0.0.1:5555`，被占就换如 `127.0.0.1:15118`）。内核启动时 / 断线重连时会先看 `adb devices` 里在线的 `127.0.0.1:*` 设备，没有就扫 Androws 进程监听的端口逐个 `adb connect`；没有模拟器时会回退到在线的 USB 手机；需要固定手机或模拟器串号时设环境变量 `KUGOU_SERIAL`（手机端建议用新版 platform-tools 的 adb，必要时用 `KUGOU_ADB` 指定）。
- 端口默认 8765，被占就在设置里改（内核启动参数会跟着变）。端口探测**只认回包里 `"service":"kugou-core"` 的 HTTP 响应**（`/status` 成功和 400/500 错误都带），别的本地服务（比如 8777 上的 datasheet 切片台）回了 404 也不算内核，会被当作「被占用」跳过；没真监听上会自动换下一个端口重试。
- 手机遥控需要内核以 `--lan` 启动；若之前启动的内核没带这个参数，点一次「停止内核」再「启动内核」。远程页面本身不做鉴权，只建议在家庭/可信局域网使用。
- **监听句柄不继承**：内核起 adb.exe 时 adb 的常驻进程曾继承 8765 的监听套接字，内核退出后留下「幽灵监听」（netstat 能看到端口、连不上、新内核也绑不上，只能 `adb kill-server` 清）。现在 `HttpServer.Start()` 起来后立刻 `SetHandleInformation(HANDLE_FLAG_INHERIT, 0)`，从根上杜绝。

## 改法提示

- 换皮肤：只动 `tool.css` 的 `:root` 变量。
- 加功能：先在 `tool.js` 里加一个 `act('xxx')`，`/xxx` 走内核；要新接口得改 `src/KugouCore.cs` 重编译。
- 重编译：内核源码已随仓库放在 `core/src/KugouCore.cs`（MIT 开源），在仓库根目录执行 `powershell -File tools\kugou\core\build.ps1` 即可用 .NET Framework 自带的 `csc.exe` 生成 `core/KugouCore.exe`（exe 不入库，clone 后先编一次）。
*（内容由AI生成，仅供参考）*

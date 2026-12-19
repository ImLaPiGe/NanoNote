# 压制工坊（encode）

把「番剧 mkv → 720p H.264 MP4（烧硬字幕）+ 守护进程盯着后续新文件」这套活
包成 NanoNote 里的一个工具页。

**编码逻辑一行没改**：真正干活的是外面那份已经跑通的
`auto_encode_watcher.py`（默认 `C:\Users\Administrator\Desktop\WORKDSH\`），
这个页面只负责：生成配置 → 干跑清单 → 起停守护 → 读日志 → 验收。

```
tools/encode/
├── config.json     ← 清单（id / name / entry）
├── index.html      ← 页面骨架
├── tool.css        ← 样式
├── tool.js         ← 全部逻辑（协议层 / 表单 / 起停 / 日志跟随）
├── verify.py       ← 验收：全量比对 + ffprobe 规格抽检
├── preview.py      ← 字幕体检 / 预览出图（只读，不压片）
├── _tooltest.js    ← 假宿主无头自测（不碰真实数据）
└── README.md
```

装法照旧：目录放 `<NanoNote>\tools\`，**+ → 全局刷新**，再**右键顶栏 → 新建工具 → 选「压制工坊」**。

## 怎么用

1. **源目录**：点「浏览」选放 mkv 的目录（会递归扫，`.qkdownloading` 自动跳过）。
2. **输出目录**：留空就自动用 `源目录\_MP4`，和原来的约定一致。
3. **剧名**：只影响日志显示，随便填。
4. **压制脚本**：默认指向 WORKDSH 那份。脚本换位置了就改这里，别在本插件里重写一份。
5. 点**干跑清单**：先把配置写进 `<NanoNote>\data\encode\job.json`，跑一遍 `--list`，
   列表里会列出每集的时长、输出路径、是否已有成品。**这一步不压片，纯粹核对**。
   （脚本要等 `stable_secs` 20 秒确认文件下载完，所以干跑大约 25 秒。）
6. 点**启动守护**：用 `pythonw` 以 `persist` 方式拉起，**关掉 NanoNote 也继续压**。
   之后新下载完的 mkv 会自动入队。状态栏会显示 PID、已完成集数、进度条。
7. 点**停止**：`taskkill /T /F` 连 ffmpeg 子进程一起收。
8. 点**验收**：跑 `verify.py`，逐集比对数量、h264 / 1280×720 / yuv420p / 单条 AAC /
   无多余轨 / 时长误差 ≤1 秒，不合格的会列出来。

顶栏右键菜单里还有一项「**设为压制源目录**」：任何「正文是目录路径」的便签都能一键设成源目录。

## 字幕体检 + 预览（压之前先看一眼）

压片前最容易出事的是字幕：没字幕、字幕是繁体、特典 SP 按标题猜配配错了——这些
**只看日志看不出来**，得看画面。所以给了两块：

**① 字幕体检（`preview.py --scan`）**
点工具栏「字幕体检」，逐集摸一遍：有没有字幕轨、外挂 `.ass` 找到没有、是简体还是繁体。
结果两处落地：清单每行右侧一个语言徽标（绿=简体 / 橙=繁体 / 灰=无软字幕 / 红=其它），
列表上方一条汇总警告条（`⚠ n 集需要留意` + 前 6 条），日志里也有一份完整清单。

**② 点清单任意一行 → 预览模态**
`preview.py --file` 在指定时刻抽一帧，**把字幕按真压的方式烧进画面**再给你看：

- 首次打开**不带时间**，脚本自动落到「第一句对白 + 0.8 秒」，所以一点开就有字幕可看
- 「下一句对白」按 ASS 里的 `Dialogue` 时间往后跳，一句一句过
- 时间框手填 `hh:mm:ss` / `mm:ss` / 秒数都能跳
- 没有软字幕时弹黄条「这一集没有软字幕 / 外挂字幕，不会被烧字幕」；
  文件名带 `[CHS]` 的会补一句「多半是硬字幕，画面里本来就有字」
- 字幕不是简体时弹黄条警告并给出判据：「繁体 812 字 / 简体 0 字」

关键点：**字幕解析直接 import watcher 模块**，复用同一个 `find_external_ass` /
`pick_embedded_sub` / `dump_fonts`——预览里看到的那条字幕，就是真压时会烧上去的那条。
字体附件也会先抽出来丢给 `fontsdir`，字形不会因为缺字体而变形。

语言判定是**数简繁字形**（40 组高信号字对，如 `这/這`、`为/為`），再叠假名 / 谚文比例，
文件名 `[CHS]/[GB]/[sc]`、`[CHT]/[BIG5]/[tc]` 只当兜底。硬字幕（容器里根本没有字幕轨）
没文本可判，只能靠文件名标签提示 + 你自己看预览。

## 进度的来源

守护进程是 `persist` 起来的，**收不到它的 stdout**（这是 `exec` 的既定行为）。
所以页面不靠管道，直接 2 秒读一次 `输出目录\_logs\watcher.log` 的尾部：

- 每集 20 秒一行 `进度 x/y min (n%)` → 进度条
- `完成 (xxx MB, 用时 x.x min)` → 集数 +1
- `_state.json` 的 `done` / `failed` → 权威计数

页面关掉再打开会自己接上：读 `_watcher.lock` 里的 PID，`tasklist` 确认还活着就显示「守护中」。

## 参数

只开放三个，其余全部固定成验证过的值：

| 项 | 默认 | 说明 |
|---|---|---|
| CQ | 20 | 画质/体积的旋钮，越小越清晰越大 |
| 线程 | 8 | `cpu_threads` / `cpu_affinity` 同时设 |
| NVDEC 硬解 | 开 | HEVC 10bit 能硬解；H.264 10bit 源脚本会自动降软解 |

固定的：1280×720、`h264_nvenc` preset p6、`maxrate 3500k`、AAC 224k（5.1 是 384k）、
`-map_chapters -1`、`dur_tolerance 3.0`。**没有分辨率和编码器选项**——720p/H.264 是这套
流程验证过的组合，要改就在脚本的配置里改，别在页面上加旋钮。

## 几个坑（改的时候别踩回去）

1. **`.bat` 必须 CRLF**。用 LF 存的中文 bat 在 cmd 里会解析成一堆乱码。
   本插件不生成 bat，走 `exec` + args 数组，绕开了这个问题。
2. **跑脚本一律 `shell:false` + args 数组**，路径里有空格（比如 `D:\ 第1季 【全12集+OVA】`）
   也不会被拆碎。
3. **Python 要带 `-u` + `PYTHONIOENCODING=utf-8`**，否则干跑的实时输出要么不来要么乱码。
4. **`reqId` 每次唯一**，否则 `exec` 直接回「reqId 已被占用」。
5. **别在 `beforeunload` 里杀守护进程**：它是 `persist` 的，本来就该活过页面销毁。
   只杀前台（干跑 / 验收）的 `fgReq`。
6. **宿主的回执是 `{ok, value}`**，失败文案在 `value` 里，不是 `error` 字段。
7. **预览图别用 `file://` 路径塞给 `<img>`**：iframe 里没这个权限。走 `fs:read` +
   `encoding:'hex'` 读回来转 data URL（单次上限 8MB，所以 `preview.py` 出图已经压到 1280 宽 `-q:v 4`）。
8. **抽帧用 `-ss T -copyts` 再挂 `subtitles` 滤镜**：不 `-copyts` 的话滤镜看到的时间戳是从 0 开始的，
   抽出来的帧上没有这一时刻的字幕（踩过）。测试用的 ASS 记得写 `PlayResX/PlayResY`，
   缺了会被当成 384×288 放大成巨字，看着像"布局坏了"其实是素材问题。

## 自测

```bash
cd tools/encode
node --check tool.js                                  # 语法
NODE_PATH=C:\Users\Administrator\node_modules node _tooltest.js   # 假宿主跑页面逻辑（55 项）
python verify.py --src "D:\ 第1季 【全12集+OVA】" --out "D:\ 第1季 【全12集+OVA】\_MP4"
python preview.py --config "E:\Copy_LAPIGE\NanoNote\data\encode\job.json" --scan
python preview.py --config "...job.json" --file "D:\xxx\01.mkv" --time 750 --out pv.jpg
```

`preview.py` 两种模式都只打印一行 `@@SCAN@@{...}` / `@@PREVIEW@@{...}` 的 JSON，
页面就靠这两行解析；出错打 `@@ERROR@@{...}`。它同样**只读**：不碰源文件、不压片。

`_tooltest.js` 需要一个 jsdom（本机在 `C:\Users\Administrator\node_modules`，所以要带 `NODE_PATH`）。
`verify.py` 只读不写，随时能跑。页面里的干跑/启动依赖外面的 watcher 脚本存在。

# B站下载（bili）

NanoNote 的 B 站下载工具页：粘贴链接 → 解析 → 勾选下载 → 可选自动写一条便签。

## 装上就能用

\`\`\`
tools/bili/
├── config.json     ← 清单（id / name / entry）
├── index.html      ← 页面骨架
├── tool.css        ← 样式
├── tool.js         ← 全部逻辑（协议层 / 界面 / 写便签 / 状态持久化）
├── bili_core.py    ← 后端内核（解析 + 下载）
└── _tooltest.js    ← 无头自测（假宿主，不碰真实数据）
\`\`\`

已经在 \`<NanoNote>\tools\` 下就位。NanoNote 开着的话：**+ → 新建工具 → 全局刷新**，
然后 **右键顶栏 → 新建工具 → 选「B站下载」**。

## 能干什么

### ① 粘贴链接

支持（每行一个，逗号空格也能分开）：

| 类型 | 链接样子 |
|---|---|
| 单视频 | \`bilibili.com/video/BV1xx…\`、\`BV1xx…\`、\`av123456\`、带 \`?p=3\` 的分 P |
| 合集 | \`space.bilibili.com/UID/channel/collectiondetail?sid=…\` |
| 系列 | \`space.bilibili.com/UID/channel/seriesdetail?sid=…\` |
| 收藏夹 | \`space.bilibili.com/UID/favlist?fid=…\` |
| UP 主投稿 | \`space.bilibili.com/UID\` |
| 短链 | \`b23.tv/xxxx\`（自动跟随跳转） |

点「解析」列出所有条目（标题 / UP主 / 时长 / 分P），默认全选。

### ② 下载选项

| 项 | 说明 |
|---|---|
| 保存目录 | 默认 \`<NanoNote>\downloads\bili\`。点「浏览」用系统对话框选 |
| 清晰度 | 最高可用 / 8K / 4K / 1080P60 / 1080P / 720P60 / 720P / 480P / 360P |
| 编码 | 自动 / H.264 / H.265 / AV1。某编码在该分辨率不存在时自动回退 |
| 并发 | 1–8。B 站对高并发敏感，建议 2–3 |
| Cookies | \`cookies.txt\` 路径。**1080P60 / 4K / 大会员内容必须带**，用浏览器扩展 *Get cookies.txt LOCALLY* 导出 |
| 写便签栏 | 便签落到哪一栏（工具栏自己那栏放不了便签，所以默认挑第一个普通栏） |

下载中每条都有进度条、速度、剩余时间；「停止」直接杀下载进程。

### ③ 写便签

下完自动在 NanoNote 里写一条纯文本便签（不写标签）：

\`\`\`
【B站】字幕君交流场所
UP主：碧诗
时长：34:15
链接：https://www.bilibili.com/video/BV1xx411c7mD
文件：E:\Copy_LAPIGE\NanoNote\downloads\bili\字幕君交流场所 [BV1xx411c7mD].mp4
\`\`\`

不想要就取消「下完写便签」。

### ④ 关掉再开，状态还在

工具页的状态写在 **\`<NanoNote>\data\bili\state.json\`**，记着：

- 解析出来的全部条目（标题 / UP主 / 时长 / 分P / 链接）
- 每条的勾选状态
- 每条的下���状态：已完成（带落盘路径和大小）、失败（带原因）、上次没下完
- 输入框里贴的链接、最近 200 行日志

重开后列表照旧；**上次没下完的会标成「上次没下完，点『下载所选』接着下」**——
yt-dlp 那边开着 \`continuedl\`，同一个目录同一个命名模板就能续传，不用从头下。

点「清空列表」会把状态文件一起清掉（不然重开又回来了）。

### ⑤ 滚轮切栏

工具页是独立 iframe，滚轮事件到不了宿主文档，所以工具页自己把滚轮**上报**回宿主：

- 列表 / 日志区还能往下滚 → 页面自己滚，不抢；
- 已经滚到顶或底 → 把滚轮交回宿主，滚轮照常切便签栏。

顶栏那把锁（滚轮切页总开关）打开时，滚轮一律留给页面。

### ⑥ 便签右键菜单

任何正文含 B 站链接的便签，右键会多一项 **「用 B 站下载器下载」**，
点了就把链接塞进工具页并自动解析。

## 依赖

| 东西 | 要求 | 缺了会怎样 |
|---|---|---|
| Python 3.8+ | 必需 | 页面日志里会提示找不到解释器 |
| yt-dlp | 必需 | 装：\`python -m pip install -U yt-dlp\` |
| ffmpeg | 建议 | 没有就只下音画合一的单文件（清晰度上限 480P 附近），有的话能合并出高画质 mp4 |

工具页会自动找解释器：先试裸名 \`python\`，再 \`where python\`，最后扫
anaconda3 / miniconda3 / Programs\\Python 等常见位置。找到的是绝对路径时，
宿主只放行白名单目录里的可执行文件，所以会把该目录追加进
\`<NanoNote>\data\exec_allow.txt\`（用不上的会自动撤掉）。

## 自测

\`\`\`bash
cd tools/bili
node _tooltest.js     # 假宿主跑一遍页面逻辑：register / caps / 解析 / 持久化 / 滚轮
python bili_core.py probe
\`\`\`

出问题先看两处：页面里的**日志**区，和 \`<NanoNote>\data\bili\trace.txt\`（工具页写的诊断日志）。

## 已知限制

- B 站有风控：并发别调太高，失败多为 412 / 需登录，带 cookies 会稳很多。
- 没装 ffmpeg 时只能拿单文件，清晰度上不去 —— 装个 ffmpeg 放进 PATH 即可。
- yt-dlp 版本太旧会解析失败，必要时 \`python -m pip install -U yt-dlp\`。
- 收藏夹要能访问才列得出来（私密收藏夹需要 cookies）。
- 视频仅供个人备份，请遵守 B 站用户协议与版权规定。

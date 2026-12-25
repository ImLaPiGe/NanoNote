# NanoNote

**一个能挂工具、也能被 Agent 直接操控的桌面便签面板。** 不是又一个云笔记，而是留在桌面角落的一张“便签纸 + 随身工具台”：多栏便签、全屏编辑、勾选待办只是基本功；酷狗控制、串口监视、Python 运行器、Keil 助手这些常用小工具都能作为一个页签挂在同一个窗口里，还能通过本地 HTTP 接口被脚本或 AI Agent 按元素操作。

## 界面

<table>
  <tr>
    <td align="center"><a href="docs/screenshots/main.png"><img src="docs/screenshots/main.png" width="300" alt="便签主界面"></a><br>便签主界面</td>
    <td align="center"><a href="docs/screenshots/editor.png"><img src="docs/screenshots/editor.png" width="300" alt="全屏编辑"></a><br>全屏编辑</td>
  </tr>
  <tr>
    <td align="center"><a href="docs/screenshots/kugou.png"><img src="docs/screenshots/kugou.png" width="300" alt="酷狗工具页签"></a><br>酷狗工具页签</td>
    <td align="center"><a href="docs/screenshots/tools.png"><img src="docs/screenshots/tools.png" width="300" alt="工具设置页"></a><br>工具设置页</td>
  </tr>
</table>

## 它能做什么

- **多栏便签**：顶栏标签页分组、滚轮/快捷键切栏、勾选完成、拖拽排序、多选、拖出成真实文件到资源管理器 / 微信 / 编辑器
- **全屏代码/文本编辑器**：支持语法高亮、折行开关、CRLF/LF 切换、Ctrl+Z 放弃改动
- **右键菜单**：新建、编辑、复制、归档、删除、字体调大调小、用 `winc` 打开等
- **全局唤醒键**：不在最前时一键呼出到最顶，再按一次收进托盘
- **可挂载工具页签**：`tools/` 下每个目录（`config.json + index.html`）或单文件 HTML 就是一个工具，改完自动热载

### 已带工具

已带工具（`tools/`）：

| 工具 | 说明 |
|---|---|
| `kugou` | 控制应用宝模拟器里的酷狗概念版：播放/切歌/进度/音量/歌词同步/歌曲封面，内核源码在 `tools/kugou/core/src`（MIT，独立仓库 [KugouCore](https://github.com/ImLaPiGe/KugouCore)） |
| `serial` | 串口监视与收发，内核 `tools/serial/serial_core.exe`，带 128MB 环形日志 |
| `python-runner` | 挂一条命令跑 Python 脚本并看流式输出 |
| `keil` | Keil 相关快捷助手 |
| `locks` | 锁视图（显示进程/文件占用等） |
| `notify` | 本机通知收件箱，外部可通过 `POST /api/notify` 推送 |
| `encode` / `bili` | 压制工坊 / B 站下载 |
| `note` | 便签相关工具 |

更多工具开发说明见 [`tools/_docs/`](tools/_docs/)。

## Agent / 自动化接口

NanoNote 在 `127.0.0.1` 上开了一个本地接口（默认端口 `7719`，被占用时依次后移到 `7731`），这是它和普通便签最大的区别：

- **数据接口**（`/api/notes`、`/api/boards`、`/api/meta` …）：直接读写便签、分栏、归档；详见 [`API.md`](API.md)
- **元素级界面接口**（`/api/el/state|map|find|tree|wait|click|input|key|call|eval|do|errors`）：不用鼠标坐标，按选择器读状态、点击、输入、等待断言；契约见 [`AGENT.md`](AGENT.md)，命令行封装是根目录的 `el.py`
- 写 Agent 时建议：**内容改动走 `/api/notes`，界面状态和导航走 `/api/el`**；操作完用返回的 `state` 或 `GET /api/el/errors?clear=1` 确认结果

## 快速开始

### 方式一：直接下载 Release

从 Releases 下载 `NanoNote-vX.Y.Z-win-x64.zip`，解压后运行 `NanoNote.exe`。数据默认保存在 exe 同级的 `data/` 目录（便携），可用环境变量 `NN_DATA_DIR` 指定其它目录。

> 运行需要 Windows 10/11 x64。酷狗插件另外需要安装「应用宝电脑版」并装好「酷狗概念版」；这些第三方软件不随本项目分发。

### 方式二：从源码运行

仓库里不包含 Electron 运行时（`NanoNote.exe`、`*.dll`、`locales/` 等被 `.gitignore` 排除）。需要本机已有 Node.js 和 Electron：

```powershell
# 在仓库根目录
npm install -g electron
electron resources/app
```

首次运行会在根目录生成 `data/`（示例数据可参考 `docs/` 或自行新建便签）。

编译酷狗控制内核（`KugouCore.exe` 未入库，需要 .NET Framework 4.x 的 `csc.exe`，Win10/11 自带）：

```powershell
powershell -File tools\kugou\core\build.ps1
```

## 目录结构

```
NanoNote/
├─ resources/app/          渲染层与 Electron 主进程源码
│  ├─ main.js              主进程入口：存储、窗口、托盘、通知、HTTP API、设置
│  ├─ main/                拆出去的主进程模块（icons / serial / tools-scan / drag / tool-io）
│  ├─ api/                 渲染层接口层（el.js 元素接口、page.js 数据接口、search.js）
│  ├─ editor/ events/ interact/ render/ settings/ tabs/ …  界面逻辑
│  ├─ tools/               宿主自带工具（keil / locks / notify）
│  └─ styles.css           界面样式
├─ tools/                  可挂载工具目录（每个子目录一个工具，改完热载）
│  ├─ kugou/               酷狗概念版控制（core/src/KugouCore.cs 开源，build.ps1 编译）
│  ├─ serial/              串口工具（serial_core.exe）
│  ├─ icon-prep/ icon-wash/ 图标与色晕离线生成脚本
│  └─ _docs/               工具开发与接口文档
├─ docs/screenshots/       README 截图
├─ el.py                   /api/el 的命令行封装
├─ AGENT.md / API.md       Agent 契约 / 数据接口参考
└─ LICENSE                 MIT
```

## 工具是怎么挂上去的

在 `tools/` 下新建一个目录，放一个 `config.json` 和入口 HTML 即可被「设置 → 工具」扫到：

```
tools/hello/
├─ config.json     { "id": "hello", "name": "问候", "entry": "index.html", "icon": "🙂" }
└─ index.html      任意 HTML/JS，没有 Node 权限
```

工具页运行在无 Node 权限的 iframe 里，需要文件读写、HTTP、子进程、通知等能力时通过宿主注入的桥接对象调用（见 `tools/_docs/插件开发.md`）。因为只是本地文件，改完保存会自动热载，不需要重启。

## 设计取舍与已知限制

- **Windows only**：托盘、全局快捷键、串口内核、`taskkill` 等都基于 Windows 实现。
- **本地优先、单机数据**：数据是一个 `data/notes.json`（带 `notes.prev.json` 与滚动备份），不做账号和云同步；需要同步请自行把 `data/` 放进网盘或使用网盘同步目录。
- **酷狗工具依赖外部环境**：依赖应用宝电脑版模拟器内的酷狗概念版，版本更新或 adb 端口变化都可能导致需要重连；内核会自动发现 adb 串号并换端口重试。
- **本地 HTTP 接口默认只挡浏览器跨站请求**：如果担心同机其它进程调用，可在 `data/api_token.txt` 写入令牌开启 `X-NN-Token` 校验（见 `API.md`）。
- 这是个人自用工具整理开源，优先解决自己的使用场景，不追求通用笔记软件的功能覆盖面。

## 开源协议

[MIT](LICENSE)；酷狗控制内核 `tools/kugou/core/src/KugouCore.cs` 同样以 MIT 发布。项目使用 Electron / Chromium，其许可证随运行时一起分发（`LICENSES.chromium.html`）。
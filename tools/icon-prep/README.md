# icon-prep — 图标预处理

**一句话：跑一次，`data/icons/` 和 `data/wash/` 全部生成好，App 只读图、不算图。**

```bash
cd E:\Copy_LAPIGE\NanoNote\tools\icon-prep
python prep.py            # 全量：扫描便签 → 取图标 → 算色晕 → 落盘
python prep.py --check    # 只看缺什么，不写盘
python prep.py --missing  # 只补缺的
python prep.py --force    # 全部重算
```

依赖：`numpy`、`Pillow`、`pywin32`（解析快捷方式用）。

---

## 一、为什么要有这个程序

现在的链路是**懒加载**：App 打开时逐行判断，遇到没缓存的图标就现场抽，
抽完再起一个 Python 进程算色晕条。问题是：

| 环节 | 现状 | 代价 |
|---|---|---|
| 取图标 | PowerShell 里 `Add-Type` 编译 C#，再 P/Invoke | **1~3 秒/张** |
| 算色晕 | 起 `python icon_wash.py` 子进程 | 70 ms/张 |
| 取不到时 | 回退 `app.getFileIcon`，只有 32px | 图标**糊成一片** |

实测 `data/icons/` 里就有两个 56×56 的降级图 —— 就是回退路径留下的。

改成本程序预处理后：

| 环节 | 现在 | 代价 |
|---|---|---|
| 取图标 | Python 直接 ctypes 调 `SHDefExtractIcon` | **2~13 毫秒/张** |
| 算色晕 | 同进程函数调用，不落子进程 | 70 ms/张 |
| 全量 8 个便签 | 含进程启动 | **约 0.9 秒** |

快了**两个数量级**，而且 App 启动时零负担。

---

## 二、ico 是怎么取出来的

这是本程序的核心，也是踩坑最多的地方。

### 2.1 主路径：`SHDefExtractIconW`（走 ctypes，不起进程）

```
文件 (exe/dll/ico)
   └─ SHDefExtractIconW(path, index, 0, &hIcon, &iconId, 256, 256)
        └─ HICON
             └─ GetIconInfo → hbmColor + hbmMask
                  └─ GetDIBits(32bpp, top-down) → BGRA 原始位 → PIL.Image
```

要点：

- **一次要 256px**。`SHDefExtractIcon` 对没有大尺寸资源的 exe 会自动重绘一张大的
  （不是简单插值，实测和原生 256 的细节量一致），所以不需要"探测原生尺寸"。
- **索引可以是负数**。`IconLocation` 里写的是 `imageres.dll,-3` 时，负号是
  资源 ID 的一部分，必须原样传给 Windows，不能取绝对值。
- **`GetDIBits` 用 `biHeight = -h`**（top-down），省掉一次上下翻转。

### 2.2 坑一：老式图标的 alpha 全是 0

`write.exe`、`hh.exe`、`winhlp32.exe` 这类 16 色 / 256 色时代的图标，
**颜色位图里没有 alpha 通道**，镂空信息存在 AND mask 位图里。
直接 `GetDIBits` 出来是一张**全透明图** —— 表现是"这个图标不见了"。

处理方式：alpha 全 0 时读 `hbmMask`，按 1bpp 解位，**mask 位为 1 = 透明**：

```
alpha = 255 where mask_bit == 0
alpha =   0 where mask_bit == 1
```

实测修复后：

| 文件 | 非透明像素占比 | 效果 |
|---|---|---|
| `write.exe` | 85.9% | 写字板图标正常显示 |
| `hh.exe` | 39.5% | 帮助图标正常显示 |
| `notepad.exe` | 56.3% | 本来就有 alpha，不走这条路 |

修复后肉眼验收：四个图标（写字板 / 帮助 / 记事本 / 千问）全部正确。

### 2.3 坑二：`.lnk` 不能直接抽

直接对 `.lnk` 调 `SHDefExtractIcon`，拿到的是**通用快捷方式箭头图标**，
不是目标程序的图标。必须先解析出目标。

解析走 `WScript.Shell` COM（`win32com.client`），比手啃 `.lnk` 二进制稳，
它处理了相对路径、环境变量、MSI advertised shortcut 各种情况。

图标查找优先级（和资源管理器一致）：

```
① IconLocation 指定的图标文件 + 索引     ← 最准，程序作者自己定的
② 目标程序自己的图标
③ .lnk 本身（退化，最后手段）
```

实测 7 个快捷方式，全部在 ① 或 ② 命中：

| 快捷方式 | 命中 | 耗时 |
|---|---|---|
| APISR-fast | IconLocation → `…_256x256.ico,0` | 12.8 ms |
| CodeArts Agent | target → `codearts-agent.exe` | 4.1 ms |
| Marvis | target → `MarvisLauncher.exe` | 3.2 ms |
| WorkBuddy AI | IconLocation → `WorkBuddyAI.exe,0` | 1.9 ms |
| 千问 | target → `qianwen.exe` | 2.6 ms |
| 商汤小浣熊 | IconLocation → `商汤小浣熊.exe,0` | 3.0 ms |
| 豆包 | IconLocation → `icon.ico,0` | 3.8 ms |

### 2.4 坑三：没有图标资源的文件

`.pyw`、`.txt` 这类文件没有内嵌图标资源，`SHDefExtractIcon` 返回
`0x00000001`（失败）。这时退回 `SHGetFileInfo` —— 取的是**文件类型的关联图标**，
和资源管理器显示的那个一致。只有 32px，会放大到 256，但总比没有图标好。

### 2.5 抽出来的图和 App 原来的一致吗

**一致。** 用 ctypes 抽的结果和 `data/icons/` 里 App 存下来的图逐像素对比：

| 快捷方式 | 平均差 | 最大差 | 判定 |
|---|---|---|---|
| APISR-fast | 0.00 | 1 | 相同 |
| CodeArts Agent | 0.00 | 1 | 相同 |
| Marvis | 0.00 | 3 | 相同 |
| WorkBuddy AI | 0.00 | 1 | 相同 |
| 商汤小浣熊 | 0.00 | 1 | 相同 |
| 豆包 | 0.00 | 0 | 相同 |
| 千问 | 7.99 | 192 | 仅全透明区域的 RGB 垃圾值不同，视觉无差 |

---

## 三、缓存 key 必须和 App 逐字节相同

App 存图标用的文件名是：

```js
crypto.createHash('sha1').update([path, st.size, st.mtimeMs].join('|')).digest('hex')
```

Python 这边必须算出一模一样的字符串，否则 App 找不到我们生成的图。
**唯一的坑在 `st.mtimeMs`**：它是 JS 的 double，Python 的 `st.st_mtime`（float 秒）
直接 `×1000` 会丢精度 —— 实测 9 个真实文件里就有 **2 个算错**。

正确写法（用纳秒拆开）：

```python
mtime_ms = (st.st_mtime_ns // 10**9) * 1000 + (st.st_mtime_ns % 10**9) / 1e6
joined = '%s|%d|%r' % (path, st.st_size, mtime_ms)
key = hashlib.sha1(joined.encode('utf-8')).hexdigest()
```

`%r` 很关键：Node 的 `String(double)` 和 Python 的 `repr(float)` 在常规时间戳
范围内都是 17 位有效数字的短表示，这层已经用 9 个文件验证过全部匹配。

之所以能对齐，是因为 `data/icons/` 里现成的文件名就是这个 hash —— 用它反证。

---

## 四、扫哪些便签

只扫 **`boards`（活跃看板）**，跳过 `archive` / `trash` / `boardArchive`。

理由：归档里的便签根本不显示，给它们生成图标纯属浪费。实测归档里躺着
6 条路径已经失效的快捷方式（文件早删了），全被这条规则挡掉。

判定规则和 App 的 `detectType` / `extOf` 保持一致：

- 必须单行（含换行不认）
- 必须有扩展名，且扩展名含字母（排除 `1.5` 这种小数）
- 含空格的只有像路径时才认
- 图片类（PNG/JPG/GIF/WEBP/SVG/ICO…）跳过，它们走缩略图不走图标

实测：8 条全部命中已有缓存，失败 0。

---

## 五、输出格式

```
data/icons/<hash>.png    256×256 RGBA 图标
data/icons/<hash>.json   {"accent":"", "at":<ms>}
data/icons/index.json    path→key 索引（见下）
data/wash/<hash>.png     2000×44 RGBA 色晕条
data/wash/<hash>.json    {"accent":"#rrggbb","at":<ms>,"v":2,"w":2000,"h":44}
```

`<hash>` 与 App 的缓存 key 完全相同，两边天然对齐，不需要索引文件也能工作。

色晕条由 `tools/icon-wash/icon_wash.py` 的算法生成（逐像素读图标左右边缘色，
向两侧铺满）。本程序直接 import 它的 `process_one()`，不起子进程。
实测生成的色晕条与现有成品**逐像素完全相同**（平均差 0.00）。

### index.json —— 让 App 不用每次算 hash

```json
{
  "v": 1,
  "at": 1796522199085,
  "items": [
    {"path": "C:\\...\\千问.lnk", "key": "<sha1>",
     "size": 820, "mtime": 1796468147147.1362}
  ]
}
```

`size` 和 `mtime` 是**生成时的快照**。App 拿它和当前文件比对：

- 一致 → 直接用 `key`，不算 sha1
- 不一致（快捷方式被改过）→ 索引作废，退回现算

写入用「先写 .tmp 再 `os.replace`」的原子替换，App 不会读到半个文件。
`--check` 模式不写这个文件。

---

## 六、App 侧怎么配合（重要）

App 已经从"现场抽取"改成"**只读缓存 + 后台自动补算**"（`main.js`）。
现在的链路是：

```
渲染层 ensureIco(row, path)
   └─ IPC icon:file
        └─ 主进程：查索引 → 读 PNG → base64
             └─ 没有就返回空，界面退回主色椭圆渐变

后台（每分钟 + 每次存盘后 3 秒）
   └─ findMissingIcons()   纯 Node 文件操作，稳态 ~0.6ms
        └─ 只有真缺了才 execFile python prep.py --missing
             └─ 完成后 send('icons:updated') → 界面清 icoCache 重绘
```

**主进程里没有任何 PowerShell、Win32 调用。** 唯一的外部进程是补算时的
`python prep.py --missing`，而且只在确实缺图时才启动。

### 为什么要有自动补算

早期版本改成"只读缓存"后就断了：新拖入一个快捷方式，盘上没有对应 PNG，
那一行就**永远没有图标**，除非有人手动跑 prep.py。
这就是"新快捷方式不加载 ico"的根因。现在由后台定时器补上。

### 触发时机

| 触发 | 说明 |
|---|---|
| App 启动后 8 秒 | 第一次检查（让窗口先画出来，不抢 CPU） |
| 每 60 秒 | 常规巡检 |
| 便签存盘后 3 秒 | 拖入文件后尽快出图标，不用等一分钟 |

三处都走同一个 `tickIcons()`，内部有 `prepRunning` 互斥，不会并发起多个 python。

### 为什么不会拖慢程序

关键在**两段式预检**，每分钟并不是无脑起进程：

| 阶段 | 做什么 | 稳态耗时 |
|---|---|---|
| ① `findMissingIcons()` | 读 notes.json + 比对索引，纯文件操作 | **~0.6 ms** |
| ② `runPrep()` | 只在①发现缺失时才启动 python | 0（不触发） |

实测：补齐之后连续 5 次预检共 3ms。也就是说稳态下这个功能**几乎不耗 CPU**。

另有黑名单机制：某个路径补算失败后，记录其 size+mtime 指纹，
文件不变就不再重试（避免每分钟对着一个坏文件起 python）。
文件一旦被修改，指纹失配，自动重新尝试。

### 性能对照

| 版本 | 取图标 | 算色晕 | 首次全量 |
|---|---|---|---|
| 改造前 | PowerShell 1~3 秒/张 | python 子进程 70ms/张 | 十几秒 |
| 只读缓存（有缺陷） | 读盘 + base64 0.12ms/张 | 已在盘上 | 2.2ms |
| 现在（+自动补算） | 同上 | 同上 | 同上，且新便签自动覆盖 |

主进程里还有两层缓存：

- `ICON_CACHE`（内存）：同一个路径反复重绘不再读盘，实测 **0.0007ms/次**
- `index.json`（磁盘）：省掉每次的 `statSync + sha1`（0.016ms/次）

渲染层的 `ensureIco` 也改了：图标回来时不再 `querySelectorAll('.row')`
全列表扫一遍，而是"谁等谁登记"，回来只刷那几行。
同一路径并发请求会合并成一次 IPC。

---

## 七、文件

| 文件 | 作用 |
|---|---|
| `prep.py` | 主程序：扫便签 → 取图标 → 算色晕 → 落盘 → 写索引 |
| `winico.py` | 图标抽取（ctypes + mask 修复 + 类型图标回退） |
| `shortcut.py` | `.lnk` 解析（WScript.Shell COM） |

---

## 八、排错

**某个便签没图标** → 先等 1 分钟（后台会自动补）。还不行就跑
`python prep.py --check` 看它是什么状态。`MISS` = 文件不存在（路径失效），
`FAIL` = 抽不出来。如果 prep 说 `OK` 但界面没图标，看
`data/icon-prep.log` 有没有补算失败的记录。

**新拖入的快捷方式一直没图标** → 检查三件事：
1. `data/icon-prep.log` 有没有 `失败：` 记录
2. `python` 是否在 PATH 里（`where python`）
3. 便签是不是写在**活跃看板**上（归档/回收站里的不生成）

**图标糊成一片** → 检查 `data/icons/<hash>.png` 的尺寸。如果是 56×56 或更小，
说明走的是类型图标回退（文件本身没有图标资源），这是正常退化。

**改了快捷方式后图标没变** → 文件 size/mtime 变了，索引项失配，
下一次巡检会自动重算。想立刻生效就跑 `python prep.py`。

**色晕条没生成** → 色晕依赖图标本身。图标生成失败时不会算色晕。
看 `--check` 输出里的"色晕失败"原因。

**中文路径打不出来** → 程序已经把 stdout 强制成 UTF-8。
如果还是乱码，重定向到文件后用 UTF-8 打开。

**算出来的 key 和 App 对不上** → 检查是不是用了 `st.st_mtime * 1000`。
必须用纳秒拆分法，见第三节。

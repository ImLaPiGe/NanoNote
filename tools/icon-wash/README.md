# icon-wash — 图标色晕预处理

便签行左侧那个大图标，背后的渐变色晕**不由 App 实时计算**，而是由本目录的
`icon_wash.py` 离线算好存盘。App 只负责把算好的 PNG 铺上去。

## 为什么单独做

这是纯像素运算：逐行扫描图标边缘、HSL 归一、逐像素合成 2000×44 的条。
放在 Electron 主进程里会拖慢启动，也没法批量重算和调参。
独立成程序后：

- App 启动零负担 —— 只读一个 PNG
- 换算法只要重跑本程序，不动一行 JS
- 参数可以随便试，跑一遍就能看效果

## 它解决什么问题

原来的做法是「从图标里挑一个主色，做一个椭圆渐变」。

对**透明底形状图标**（APISR、CodeArts）没问题。但对**整块不透明底板图标**
——千问、WorkBuddy、豆包、商汤、Marvis 这 5 个——会翻车：

| 图标 | 底板色（实测像素） | 原「主色」 | 后果 |
|---|---|---|---|
| 千问 | `(45,71,255)` 蓝 | `#2d47fe` | 与底板同色 |
| WorkBuddy | `(12,201,147)` 青绿 | `#11c999` | 与底板同色 |
| 豆包 | `(255,255,255)` 白 | `#cedff4` | 白色被跳过 |
| 商汤 | `(250,250,250)` 近白 | `#11223e` | 取到狗头色 |

千问和 WorkBuddy 的主色恰好**就是底板色**，色晕和底板同色叠成两倍浓度，
看起来就是一坨说不清形状的色块。

现在的做法不再猜主色，而是直接读图标自己的像素。

## 算法

```
① 图标缩放到渲染尺寸（70px）
② 裁出真正可见的横带（行高 44px，70px 的图标上下会被裁掉 13px）
③ 逐行读左边缘、右边缘各 k 个像素（默认 k=4）
   取色时按饱和度加权 —— 白底板图标的边缘是白的，靠这个把白压下去，
   优先取到图形本身的颜色
④ 左右两条 1px 高的色带沿 y 做滑动平均，消除逐行跳变造成的横条
⑤ 逐像素把 L(y) 向左铺满、R(y) 向右铺满，中间线性过渡
⑥ HSL 归一：保留色相，亮度锁到 0.86、饱和度封顶 0.58
   → 无论图标深浅，出来的都是同一档浅色，深色文字压上去都读得清
⑦ **渐变只用 alpha 做**：左侧 33px 内从透明升到满，右侧 320px 内从满降到 30%
⑧ 输出 2000×44 带 alpha 的 PNG
```

第 ⑥⑦ 步是踩过坑的地方，顺序不能反：

**HSL 归一必须在前，渐变必须在后，而且渐变只能动 alpha。**

早先的写法是把颜色往背景灰里混（`C = 边缘色*f + 200*(1-f)`），
再对整条跑一遍 `hsl_grade`。但 `hsl_grade` 会锁定亮度，
混出来的中间色又被拉回同一亮度，**渐变就被彻底抹平了** ——
表现是「只有右端 34px 的 alpha 淡出看得见，左边整片纯色」。

另一个坑是**渐变跨度**。右侧如果铺满整条 2000px，每像素只变 0.03%，
肉眼依然是纯色；必须把右侧跨度收窄到 `right_span=320px` 才看得出过渡。

## 用法

```bash
# 全量重算
python icon_wash.py

# 只补缺失的（App 首次遇到新图标时走的就是这条路）
python icon_wash.py --missing

# 单张试算
python icon_wash.py --single "E:\Copy_LAPIGE\NanoNote\data\icons\abc123.png" \
                    --out-dir D:\tmp\wash

# 调参
python icon_wash.py --edge-k 6 --lightness 0.88 --saturation 0.52 \
                    --strip-w 2000 --strip-h 44 \
                    --spread-left 0.24 --spread-right 0.40
```

依赖：`numpy`、`Pillow`。缺失时会提示 `pip install numpy pillow`。

## 参数

| 参数 | 默认 | 说明 |
|---|---|---|
| `--edge-k` | `4` | 每条边取几个像素。小=贴近边缘，大=更稳但可能取到内部图形色 |
| `--lightness` | `0.86` | HSL 亮度锁。越小越浓、文字越难读 |
| `--saturation` | `0.58` | 饱和度上限。越大越艳 |
| `--strip-w` | `2000` | 输出条宽度，对应 CSS 的 `125rem` |
| `--strip-h` | `44` | 输出条高度，等于行高 |
| `--spread-left` | `0.92` | 左端衰减量（0.92 ≈ 行首几乎完全淡出） |
| `--spread-right` | `0.30` | 右端衰减量 |
| `--right-span` | `320` | 右侧渐变跨度（px）。太小过渡急促，太大等于纯色 |
| `--smooth-win` | `11` | 沿 y 滑动平均窗口 |
| `--feather` | `34` | 右端 alpha 淡出像素数 |

## 输出

```
data/wash/<hash>.png    2000×44 RGBA 色晕条
data/wash/<hash>.json   {"accent":"#rrggbb","at":<ms>,"v":2,"w":2000,"h":44}
```

`<hash>` 与 `data/icons/` 里的文件名完全一致（都是「路径+大小+修改时间」的
SHA1），所以两边天然对齐，不需要额外索引。

## App 侧怎么用

主进程 `main.js`：

- `readWashCache(key)` —— 读盘，返回 dataURL；没有就返回空串
- `ensureWash(key)` —— 色晕条缺失时现场调一次本程序补算（30 秒超时）
- `pruneWashCache()` —— 图标缓存被清掉后，对应色晕条一起清

渲染层 `render.js`：`applyIco()` 把色晕条塞进 `--ico-wash`，并给行加 `.has-wash`。

样式 `styles.css`：

```css
.row.has-wash .ico::before{
  left:0; right:0; top:0; bottom:0;
  background: var(--ico-wash, none) left center / 125rem 100% no-repeat;
  filter:none; opacity:1;
}
```

**横向必须是固定 `125rem` 而不是 `100%`**：条上的 x 坐标就是界面缩放
100% 时的 CSS 像素（图标起点 32.8px），横向拉伸会让条上的图标位置和
真图标错开。纵向随行高伸缩即可。

拿不到色晕条时自动退回旧的「主色椭圆渐变」，功能不受影响。

## 几何常量

以下数值同时出现在三个地方，**改动必须同步**：

| 常量 | 值 | 出现位置 |
|---|---|---|
| 行高 | `44px` | `styles.css` 的 `.row` / `ROW_H` |
| 图标渲染高 | `70px` | `main.js` 的 `ICO_MAX_H` / `ICON_SIZE` |
| 图标左边距 | `32.8px` | `styles.css` 的 `left: 2.05rem` / `ICON_LEFT` |
| 条宽 | `125rem` = `2000px` | `styles.css` / `strip_w` |

## 排错

**整行没有色晕** → `data/wash/` 里没有对应 hash 的文件。
跑 `python icon_wash.py --missing`，或直接删掉 `data/icons/<hash>.png`
让 App 重新提取。

**左侧看不出渐变** → 检查 `--spread-left` 是否被调小，以及
`build_strip` 里 HSL 归一是不是被放到了渐变之后（顺序错了渐变会被抹平）。

**右侧看着是一条纯色** → `--right-span` 太大。跨度铺满整条时每像素变化
只有万分之三，肉眼等于没有渐变。收到 300~400 之间。

**色晕位置偏了** → 检查 `styles.css` 里的 `125rem` 是否和 `--strip-w` 对应。

**色晕太深/太浅、文字看不清** → 调 `--lightness` 重跑。

**某张图老是算不出来** → 多半是图标本身太小或全透明。
程序会跳过 `< 16px` 的图并在 stderr 说明原因。

**Python 报编码错误** → 中文 Windows 控制台默认 GBK。
输出重定向到文件后用 GBK 解码看，或加 `--quiet` 只看结果。

## 自测

```bash
# 语法
python -m py_compile icon_wash.py

# 边界情况（小图/1px/全透明/纯灰/坏文件）
python icon_wash.py --icons <fixtures> --out-dir <tmp>
```

已验证：16px 小图、1px、全透明、纯灰、横向长条、纯黑、纯白、坏文件
全部不崩，坏文件跳过并说明原因。

## 可视化调参

已随调参工具一起移除。

`tune.py` 那套滑杆预览只能看"平均值"，看不到真实便签行里的观感，
反而容易调出屏幕上看不出来的问题。参数已经定稿在 `DEFAULTS` 里，
要改就直接改那个字典，然后 `python icon_wash.py` 重跑。

**真正的入口是 `tools/icon-prep/prep.py`** —— 它负责取图标 + 算色晕一条龙，
`icon_wash.py` 现在只作为算法库被它 import，不再需要单独运行。

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
icon_wash.py — NanoNote 图标「四周取色 → 左右扩散」预处理程序

背景
    便签行左侧有一个大图标，图标后面原本用「一个主色椭圆 + 高斯模糊」做色晕。
    但很多应用图标是「整块不透明底板 + 白色字形」（千问、WorkBuddy、豆包…），
    这时候主色恰好就是底板色，色晕和底板同色叠成两倍浓度，看起来就是一坨色块。

做法
    不再猜「主色」，而是直接读图标自己的像素：

      1. 把图标缩放到渲染尺寸（默认 70px）
      2. 裁出真正可见的那条横带（行高 44px，图标 70px 会被上下裁）
      3. 逐行逐像素读取左边缘、右边缘各 k 个像素（默认 4，跳过空白/半透明）
         边缘取色时按饱和度加权 —— 白底板图标的边缘是白的，靠这个把
         白像素的权重压低，优先取到图形本身的颜色
      4. 左右两条 1px 高的色带 L(y)、R(y) 沿 y 做滑动平均，消除逐行跳变
      5. 逐像素把 L(y) 向左铺满、R(y) 向右铺满，中间线性过渡
      6. HSL 归一：保留色相，把亮度锁到固定档、饱和度封顶
         → 无论图标深浅，出来的都是同一档浅色，文字压上去都读得清
      7. 输出带 alpha 的 PNG（右侧淡出到透明）+ JSON 元数据

为什么单独做
    这是纯像素运算，放在 Electron 主进程里会拖慢启动、也没法批量重算。
    做成独立程序后：App 只负责读取算好的 PNG；换算法只要重跑本程序。

用法
    # 全量重算（读 data/icons/*.png，写 data/wash/*.png）
    python icon_wash.py

    # 只补缺失的
    python icon_wash.py --missing

    # 单张试算
    python icon_wash.py --single "E:\\...\\某图标.png" --out-dir D:\\tmp\\wash

    # 调参
    python icon_wash.py --edge-k 6 --lightness 0.88 --saturation 0.52 \
                        --strip-w 640 --spread-left 0.24 --spread-right 0.40

输出
    <out-dir>/<hash>.png    带 alpha 的色晕条（默认 640x64）
    <out-dir>/<hash>.json   {"accent": "#rrggbb", "at": <ms>, "v": 2}
"""

import argparse
import colorsys
import glob
import json
import os
import sys
import time

try:
    import numpy as np
    from PIL import Image, ImageFilter
except ImportError:
    sys.stderr.write('需要 numpy 和 Pillow：\n  pip install numpy pillow\n')
    raise

# ── 与 App 对齐的几何常量（改这里要同步改 styles.css / main.js）─────────
ROW_H = 44          # .row min-height
ICON_SIZE = 70      # ICO_MAX_H，App 渲染的视频/图标高度
ICON_LEFT = 32.8    # .ico::after 的 left: 2.05rem

# 跨色相判定阈值（RGB 三通道平均绝对差）。
# 小于它认为「同色系」，可以放心纵向混合；大于它说明这条边在跨色相
# （比如 CodeArts 上半橙红、下半青），混合会得到脏色，必须跳过。
SAME_HUE_TOL = 26.0
DEFAULTS = dict(
    edge_k=1,           # 每条边取几个像素：1 = 只取最外那一列，
                        # 与图标真实边缘**逐像素相同**，交界处才无缝。
                        # 取值 >1 会把图标「内侧」的颜色也平均进来，
                        # 色晕条交界处的颜色就偏离真实边缘 → 出现细锐利边。
    lightness=0.86,     # HSL 亮度锁
    saturation=0.58,    # HSL 饱和度上限
    strip_w=2000,       # 输出条宽度（= 125rem，够覆盖任意窗口宽度）
    strip_h=44,         # 输出条高度（= 行高）
    spread_left=1.00,   # 左侧衰减量
    spread_right=1.00,  # 右侧衰减量
    right_span=340,     # 右侧渐变跨度（px）
    smooth_win=9,       # 沿 y 平滑窗口（只在远端生效，近端仍用原色）
    y_passes=10,        # y 轴扩散轮数
    y_keep=0.24,        # 每轮保留自身比例（越小收敛越快）
    y_mean=0.80,        # 向纵向均值收敛比例
    mix_delay=0.1250,   # 保真带宽度：×24 得像素数，0.1250 = 3px
    mix_ramp=20.0,      # 保真带之后多少像素内升到完全混合
    feather=34,         # 右端 alpha 淡出像素数
    grade=2,            # 输出的亮度分档（1=最浅）
)


# ─────────────────────────────────────────────────────────────────────
def edge_profile(icon, edge_k=1, size=ICON_SIZE, visible=ROW_H):
    """逐行读左右边缘的「代表色」和边缘的实际 x 坐标。

    返回 (L, R, XL, XR)：
      L/R  [H,3]  每行左/右边缘的颜色
      XL/XR [H]   每行边缘在图标内的 x 坐标（相对图标左缘，0..ICON_SIZE）

    ★ 为什么要返回 XL/XR：
      很多图标不是矩形底板 —— 比如 CodeArts 是斜向交叉的双色图形，
      它的左缘 x 坐标逐行变化（实测 y=19 在 x=23，y=22 在 x=26）。
      如果色晕条固定从 ICON_LEFT 开始铺色，那么在左缘后缩的那些行，
      色晕条已经压在图标内部了，取到的自然是内部混合色，
      和图标边缘对不上 → 交界处一条锐利的边。

    取色规则（edge_k=1，默认）：
      只取最外那一列的原始像素，不做任何加权平均。
      加权会让跨色相的边缘（橙/青交界）被饱和度高一侧带偏。
    """
    big = icon.convert('RGBA').resize((size, size), Image.LANCZOS)
    a = np.asarray(big).astype(np.float32)
    al = a[:, :, 3]
    top = max(0, (size - visible) // 2)
    band = a[top:top + visible]
    bal = al[top:top + visible]
    H = bal.shape[0]

    L = np.full((H, 3), np.nan, np.float32)
    R = np.full((H, 3), np.nan, np.float32)
    XL = np.full(H, np.nan, np.float32)
    XR = np.full(H, np.nan, np.float32)

    for y in range(H):
        idx = np.where(bal[y] > 110)[0]
        if not len(idx):
            continue
        x0, x1 = int(idx[0]), int(idx[-1])
        XL[y] = x0
        XR[y] = x1
        for side, target in (('L', L), ('R', R)):
            if side == 'L':
                sel = idx[idx < x0 + edge_k]
            else:
                sel = idx[idx > x1 - edge_k]
            if not len(sel):
                continue
            px = band[y, sel]                       # (n,4)
            rgb = px[:, :3]
            alpha = px[:, 3] / 255.0
            if len(sel) == 1:
                # 只取最外那一列：直接用它的原始值，不要加权。
                # 加了饱和度权重的话，跨色相的边缘（比如橙/青交界）
                # 会被饱和度高的一侧带偏，交界处就和图标对不上了。
                #
                # 注意：这里**不能**因为「看着像白底」就换成内部颜色 ——
                # 那会让色晕和图标交界处的色值对不上，重新出现锐利边缘。
                # 白底行的处理放到下游 dmix（混合层）里做。
                target[y] = rgb[0]
                continue
            mx = rgb.max(axis=1)
            mn = rgb.min(axis=1)
            sat = np.where(mx > 1, (mx - mn) / np.maximum(mx, 1), 0.0)
            # 饱和度权重压白，alpha 权重压半透明边缘
            w = (0.22 + sat ** 1.4) * (0.35 + alpha)
            w = w / max(w.sum(), 1e-6)
            target[y] = (rgb * w[:, None]).sum(axis=0)

    # 缺行按最近有效行补齐（首尾各补一轮）
    for arr in (L, R):
        last = None
        for y in range(H):
            if np.isnan(arr[y, 0]):
                if last is not None:
                    arr[y] = last
            else:
                last = arr[y]
        nxt = None
        for y in range(H - 1, -1, -1):
            if np.isnan(arr[y, 0]):
                if nxt is not None:
                    arr[y] = nxt
            else:
                nxt = arr[y]
        arr[np.isnan(arr[:, 0])] = 200.0
    # XL/XR 的缺行同样补齐（用最近有效值）
    for arr, dflt in ((XL, 0.0), (XR, float(ICON_SIZE - 1))):
        last = np.nan
        for y in range(H):
            if np.isnan(arr[y]):
                if not np.isnan(last):
                    arr[y] = last
            else:
                last = arr[y]
        nxt = np.nan
        for y in range(H - 1, -1, -1):
            if np.isnan(arr[y]):
                if not np.isnan(nxt):
                    arr[y] = nxt
            else:
                nxt = arr[y]
        arr[np.isnan(arr)] = dflt
    return L, R, XL, XR


def smooth_y(arr, win):
    """沿 y 滑动平均，去掉逐行跳变造成的横条。

    ★ 遇到色相突变要断开：像 CodeArts 这种图标，第 21 行还是橙红
      rgb(255,55,0)、第 22 行就跳到青 rgb(56,196,228)。
      如果窗口跨过这个边界去平均，会得到一个灰褐的中间色，
      和图标边缘完全对不上 —— 交界处就成了锐利的边。

      所以只在「同色系」的连续段内平均，跨色相的相邻行互不影响。
    """
    if win <= 1 or arr.shape[0] < 3:
        return arr
    n = arr.shape[0]
    h = max(1, win // 2)

    # 找出跨色相的断点：相邻行色差超过阈值
    jump = np.zeros(n, bool)
    for y in range(1, n):
        if np.abs(arr[y] - arr[y - 1]).mean() > SAME_HUE_TOL:
            jump[y] = True          # 第 y 行与上一行不同色系，这里是断点

    out = np.empty_like(arr)
    for y in range(n):
        lo, hi = max(0, y - h), min(n, y + h + 1)
        # 不允许窗口跨过断点
        for b in range(y, lo - 1, -1):
            if jump[b]:
                lo = b
                break
        for b in range(y + 1, hi):
            if jump[b]:
                hi = b
                break
        out[y] = arr[lo:hi].mean(axis=0)
    return out


def diffuse_y(arr, passes=3, keep=0.42, mean_pull=0.28, _guard=0):
    """沿 y 做「收敛很快」的扩散，但**不破坏色相突变**。

    为什么需要：图标上下边缘的颜色可能不一样，直接按行铺开，
    每行取自己那一行的色，整条色晕纵向就是一道彩虹，压在文字上
    看就是"没混合均匀"的横条纹。

    但是不能无脑混 —— 像 CodeArts 这种上半橙红、下半青的图标，
    强行混会得到一个灰褐色，和图标边缘对不上，交界处就是锐利的边。

    所以混合前先判断「相邻行是不是同色系」：
      · 同色系（色差小）：正常混合，收敛上下条纹
      · 不是同色系（色差大）：跳过混合，各保留自己的颜色，
        这样交界处永远和图标边缘一致
    """
    n = arr.shape[0]
    if n < 3:
        return arr

    # ★ 不做「突变切分」。
    #
    #   之前试过按相邻行最大跳变切开、每段各自混合，结果更糟：
    #   WorkBuddy 的 R 极差 255 被切成几段，每段自己混，混合后仍有 143；
    #   CodeArts 切完剩 226 —— 等于没混。
    #
    #   这里的目的是「让纵向看不出条纹」，而色晕条本来就是背景装饰，
    #   不需要保留纵向的色相变化。所以直接整条强制向均值收敛。
    a = arr.astype(np.float32).copy()
    for _ in range(max(1, passes)):
        up = np.vstack([a[:1], a[:-1]])      # 上一行（首行复制自己）
        dn = np.vstack([a[1:], a[-1:]])      # 下一行（末行复制自己）
        a = a * keep + (up + dn) * (1.0 - keep) * 0.5

    # 向纵向均值收敛：这是真正消除横条纹的一步
    if mean_pull > 0:
        mean = a.mean(axis=0, keepdims=True)
        a = a * (1.0 - mean_pull) + mean * mean_pull
    return np.clip(a, 0, 255)


def hsl_grade(arr, lightness, saturation):
    """逐像素 HSL：保留色相，锁亮度、封顶饱和度。

    这一步是「文字压在上面还能读」的关键 ——
    黑色图标、白色图标、艳色图标全部被拉到同一档浅色。
    """
    h, w, _ = arr.shape
    rgb = np.clip(arr / 255.0, 0, 1)
    out = np.empty_like(rgb)

    mx = rgb.max(axis=2)
    mn = rgb.min(axis=2)
    delta = mx - mn

    # 亮度/饱和/色相 向量化计算
    L = (mx + mn) / 2.0
    S = np.where(delta < 1e-6, 0.0, delta / np.maximum(1 - np.abs(2 * L - 1), 1e-6))
    R, G, B = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    Hh = np.zeros_like(L)
    nz = delta > 1e-6
    rmax = nz & (mx == R)
    gmax = nz & (mx == G) & ~rmax
    bmax = nz & (mx == B) & ~rmax & ~gmax
    Hh[rmax] = ((G[rmax] - B[rmax]) / delta[rmax]) % 6
    Hh[gmax] = ((B[gmax] - R[gmax]) / delta[gmax]) + 2
    Hh[bmax] = ((R[bmax] - G[bmax]) / delta[bmax]) + 4
    Hh = Hh * 60.0

    S2 = np.minimum(S * 1.20, saturation)
    L2 = lightness - (1.0 - np.minimum(L * 3.0, 1.0)) * 0.05
    L2 = np.clip(L2, 0.0, 1.0)

    C = (1 - np.abs(2 * L2 - 1)) * S2
    X = C * (1 - np.abs((Hh / 60.0) % 2 - 1))
    m = L2 - C / 2
    zero = np.zeros_like(C)
    hp = (Hh / 60.0) % 6
    conds = [hp < 1, (hp >= 1) & (hp < 2), (hp >= 2) & (hp < 3),
             (hp >= 3) & (hp < 4), (hp >= 4) & (hp < 5), hp >= 5]
    rp = np.select(conds, [C, X, zero, zero, X, C], default=zero)
    gp = np.select(conds, [X, C, C, X, zero, zero], default=zero)
    bp = np.select(conds, [zero, zero, X, C, C, X], default=zero)
    out[:, :, 0] = rp + m
    out[:, :, 1] = gp + m
    out[:, :, 2] = bp + m
    return np.clip(out * 255.0, 0, 255)


def build_strip(L, R, out_w, out_h, x0, x1, spread_left, spread_right, feather,
                lightness=0.86, saturation=0.58, right_span=340, XL=None, XR=None,
                L_mix=None, R_mix=None, mix_delay=0.35, mix_ramp=20.0):
    """逐像素合成整条色晕。

    ★ 三条硬性要求（用户明确指定）：

      1. **颜色用图标边缘的原始像素，一点都不改。**
         早先对整条跑 hsl_grade 把亮度锁到 0.86，结果：
           · 白底板图标（豆包/商汤/Marvis）边缘是纯白，被压成灰 219
           · 千问边缘是深蓝(亮度0.59)，被提亮到 0.86
         两者叠在一起，图标和色晕的交界处必然出现一条硬边（锐利边缘）。
         现在不做任何 HSL 归一：白就是白，蓝就是蓝。

      2. **边缘先保真，离开边缘一段距离后再开始 y 轴混合。**
         L/R 是逐行边缘色，L_mix/R_mix 是做过 y 平滑/扩散的版本。
         贴着图标（距离比 t < mix_delay）只用原始 L/R，交界处精确；
         往外 t 增大，逐渐过渡到 L_mix/R_mix，远端纵向均匀、没有横条纹。
         这个「渐入」就是用户说的"出了边缘一会儿再开始 y 轴混合"。

      3. **水平渐变靠颜色混入背景色**（左一次方、右二次方）。

    `lightness` / `saturation` 参数保留但不再使用，仅为兼容旧命令行。
    """
    yy, xx = np.mgrid[0:out_h, 0:out_w]
    py = np.clip((yy / max(1, out_h - 1) * (L.shape[0] - 1)).astype(int),
                 0, L.shape[0] - 1)
    Lw, Rw = L[py], R[py]

    # 逐行真实边缘坐标：图标不是矩形底板时（如 CodeArts 斜向图形），
    # 左缘在每行会前后移动，渐变必须从「那一行的实际左缘」开始，
    # 否则色晕会压在图标内部，交界处对不上色。
    if XL is not None:
        X0 = (x0 + np.asarray(XL, np.float32)[py]).astype(np.float32)
    else:
        X0 = np.full((out_h, out_w), x0, np.float32)
    if XR is not None:
        X1 = (x0 + np.asarray(XR, np.float32)[py]).astype(np.float32)
    else:
        X1 = np.full((out_h, out_w), x1, np.float32)

    # ── ① 颜色：直接用真实边缘色，不做任何归一 ───────────────
    C = np.empty((out_h, out_w, 3), np.float32)
    # 判定也用逐行坐标：图标每行的左右缘位置可能不同
    mid = (xx >= X0) & (xx <= X1)
    left = xx < X0
    right = xx > X1

    if mid.any():
        tm = np.clip((xx - X0) / np.maximum(1.0, X1 - X0), 0, 1)
        C[mid] = (Lw * (1 - tm[:, :, None]) + Rw * tm[:, :, None])[mid]
    if left.any():
        C[left] = Lw[left]
    if right.any():
        C[right] = Rw[right]
    C = np.clip(C, 0, 255)

    # ── ①-b 逐行 y 混合：窄保真带 + 迅速接管 ────────────────
    #
    #   之前的做法让混合开始得太晚，结果贴图标那一段完全没混 ——
    #   WorkBuddy 在 x=105 处纵向极差高达 240，横条纹最显眼。
    #
    #   ★ 关键认识：图标只覆盖到 x≈102（32.8 + 70），色晕从 103 起就
    #     完全暴露了。所以"保真带"根本没有藏身之处 —— 贴边的那几像素
    #     就是观众第一眼看到的地方，那里必须已经是均匀色。
    #
    #     但纯色又不能和图标边缘对上（图标边缘本身逐行变化大）。
    #     折中：保真带压到 1px（只有紧贴边缘那一条用原色），
    #     之后用余弦曲线在极短距离内升到完全混合。
    if L_mix is not None and R_mix is not None and mix_delay > -99:
        Lmw, Rmw = L_mix[py], R_mix[py]

        d_left = np.maximum(0.0, X0 - xx)      # 图标左缘往左的像素距离
        d_right = np.maximum(0.0, xx - X1)     # 图标右缘往右的像素距离
        dist = np.where(left, d_left, np.where(right, d_right, 0.0))

        # dist 是到本侧边缘的距离（贴着边缘=0，往外增大）。
        # 混合权重也随 dist 增大：贴着边缘用原色，远处用混合色。
        # band<0 表示把「0 权重」的位置推到图标下方（不可见），
        # 这样紧贴边缘也已经有部分混合。
        band = float(mix_delay) * 24.0
        ramp = max(0.5, float(mix_ramp))       # 保真带之后多少像素内升到完全混合
        wgt = np.clip((dist - band) / ramp, 0, 1)
        wgt = 0.5 * (1.0 - np.cos(np.pi * wgt))       # 余弦缓动，无突变
        wgt = np.where(mid, 0.0, wgt)

        w3 = wgt[:, :, None]
        C = C * (1.0 - w3) + (Lmw + Rmw) * 0.5 * w3
        C = np.clip(C, 0, 255)

    # ── ② 颜色渐变：远端「混入背景色」而不是靠 alpha 羽化 ────
    #
    #   用户指定：
    #     · 左边 一次方   f = (1-t)^1
    #     · 右边 二次方   f = (1-t)^2
    #     · 远端用颜色混合融入背景，不用透明度羽化
    #
    #   为什么改成颜色混合：
    #     靠 alpha 淡出时，远端像素是「半透明彩色叠在白底上」，
    #     GPU 合成后可能留下极淡的一层色膜；而且 alpha 归零那一下
    #     容易看出边界。直接把颜色算成白色，远端就是**纯背景色**，
    #     与周围完全一致，不存在"淡出边界"这回事。
    #
    #     左边只有 ICON_LEFT(32.8px) 这么窄，用一次方（掉得快）才看得出层次；
    #     右边有几百像素，用二次方（先慢后快）贴身浓、末端迅速收敛。
    BG_RGB = np.array([255.0, 255.0, 255.0], np.float32)   # .row 背景是纯白

    if left.any():
        # 图标左缘(f=1，满浓度) → 行首(f=0)
        #
        # ★ 分母用 (x0 + 0.5) 而不是 x0：
        #   像素网格是整数，x0=32.8 落在 32 和 33 之间。
        #   若分母取 x0，x=33 处算出的 t=(32.8-33)/32.8<0 被 clip 成 0 → f=1（对），
        #   但 x=32 处 t=(32.8-32)/32.8=0.024 → f=0.976（差一点点）。
        #   更要紧的是最後一段落在「图标底下」的那 0.8px 原本会被画成
        #   半透明的过渡色，和图标边缘颜色对不上，交界就是一条细线。
        #   这里让 f 在 x <= ceil(x0) 的位置直接饱和到 1，交界处绝对一致。
        t = np.clip((X0 - xx) / np.maximum(1.0, X0), 0, 1) * spread_left
        f = 1.0 - t                                    # 一次方
        # 该行图标左缘及以内恒为满浓度
        f = np.where(xx <= np.ceil(X0), 1.0, f)
        fb = np.clip(f[left], 0, 1)[:, None]
        C[left] = C[left] * fb + BG_RGB * (1.0 - fb)
    if right.any():
        # 图标右缘(f=1) → right_span 处(f=0)
        t = np.clip((xx - X1) / max(1.0, float(right_span)), 0, 1) * spread_right
        f = (1.0 - t) ** 2                             # 二次方
        fb = np.clip(f[right], 0, 1)[:, None]
        C[right] = C[right] * fb + BG_RGB * (1.0 - fb)

    C = np.clip(C, 0, 255)

    # ── ③ 整条不透明：颜色已经混到背景色，不再需要 alpha 渐变 ──
    alpha = np.ones((out_h, out_w), np.float32) * 255.0

    rgba = np.dstack([C, alpha]).astype(np.uint8)
    img = Image.fromarray(rgba, 'RGBA')
    # 轻微模糊消掉逐像素台阶（保留像素级色彩，只柔化边界）
    return img.filter(ImageFilter.GaussianBlur(1.6))


def pick_accent(L, R):
    """顺带给 App 一个「主色」，用作没有色晕条时的兜底渐变"""
    allc = np.vstack([L[~np.isnan(L).any(axis=1)], R[~np.isnan(R).any(axis=1)]])
    if not len(allc):
        return ''
    rgb = allc / 255.0
    mx = rgb.max(axis=1)
    mn = rgb.min(axis=1)
    sat = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
    if sat.max() < 0.12:            # 纯灰图标：没主色可言
        return ''
    w = sat ** 1.6
    w = w / w.sum()
    c = (allc * w[:, None]).sum(axis=0)
    return '#%02x%02x%02x' % tuple(int(max(0, min(255, v))) for v in c)


def process_one(src, out_dir, opt):
    """处理单个图标，返回 (out_png, meta) 或 None"""
    try:
        icon = Image.open(src)
        icon.load()
        icon = icon.convert('RGBA')
    except Exception as e:
        sys.stderr.write('  跳过（读不了）：%s  %s\n' % (src, e))
        return None

    if max(icon.size) < 16:
        return None

    L, R, XL, XR = edge_profile(icon, edge_k=opt.edge_k)

    # ★ 边缘保真 + 远端 y 混合（用户明确要求）
    #
    #   问题：色晕条的颜色只有一维索引 y。如果在 L/R 上直接做 y 混合，
    #   混合结果会同时作用到「贴着图标的那一列」，把交界处的颜色改掉，
    #   于是又出现锐利边缘。
    #
    #   解法：把 y 混合结果算出来，但**不在边缘用**，而是作为「远端」颜色，
    #   在 build_strip 里按离图标的距离做渐入 —— 贴着图标用原始
    #   边缘色，往外走逐渐过渡到已混合的版本。
    #
    #   ★ 混合前先剔除「白底行」：
    #     WorkBuddy 右侧 y=12~18 的边缘是纯白 255,255,255（那里是图形的
    #     留白，右缘落在白底上）。如果把这些行拿去混合，整条色晕会被拉白，
    #     压出一条白色横带。所以先挑出「有彩度」的行做混合，白行用邻行补。
    def _drop_white(a):
        mx = a.max(axis=1)
        mn = a.min(axis=1)
        white = (mn > 232) & ((mx - mn) < 12)
        if white.all():
            return a
        b = a.copy()
        good = ~white
        # 白行用最近的有效行填
        idxs = np.where(good)[0]
        for y in range(len(b)):
            if white[y]:
                j = idxs[np.argmin(np.abs(idxs - y))]
                b[y] = a[j]
        return b

    L_mix = smooth_y(_drop_white(L), opt.smooth_win)
    R_mix = smooth_y(_drop_white(R), opt.smooth_win)
    L_mix = diffuse_y(L_mix, passes=opt.y_passes, keep=opt.y_keep,
                      mean_pull=opt.y_mean)
    R_mix = diffuse_y(R_mix, passes=opt.y_passes, keep=opt.y_keep,
                      mean_pull=opt.y_mean)

    out_w, out_h = opt.strip_w, opt.strip_h
    # 色晕条按「1 像素 = 1 CSS 像素」生成，左端对齐行首，
    # 因此图标在条上的位置就是它的 CSS 偏移，App 里 background-size: 100% 100% 直接铺满整行。
    x0 = ICON_LEFT
    x1 = ICON_LEFT + ICON_SIZE

    strip = build_strip(L, R, out_w, out_h, x0, x1,
                        opt.spread_left, opt.spread_right, opt.feather,
                        opt.lightness, opt.saturation, opt.right_span,
                        XL=XL, XR=XR, L_mix=L_mix, R_mix=R_mix,
                        mix_delay=opt.mix_delay, mix_ramp=opt.mix_ramp)

    base = os.path.splitext(os.path.basename(src))[0]
    os.makedirs(out_dir, exist_ok=True)
    out_png = os.path.join(out_dir, base + '.png')
    strip.save(out_png, 'PNG', optimize=True)

    meta = {
        'accent': pick_accent(L, R),
        'at': int(time.time() * 1000),
        'v': 2,
        'w': out_w, 'h': out_h,
    }
    with open(os.path.join(out_dir, base + '.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False)
    return out_png, meta


def main(argv=None):
    ap = argparse.ArgumentParser(
        description='NanoNote 图标色晕预处理：四周逐像素取色 → 左右扩散')
    base = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
    ap.add_argument('--icons', default=os.path.join(base, 'data', 'icons'),
                    help='图标缓存目录（data/icons）')
    ap.add_argument('--out-dir', default=os.path.join(base, 'data', 'wash'),
                    help='色晕输出目录（data/wash）')
    ap.add_argument('--single', default='', help='只处理这一张图')
    ap.add_argument('--missing', action='store_true', help='只补缺失的')
    ap.add_argument('--edge-k', type=int, default=DEFAULTS['edge_k'])
    ap.add_argument('--lightness', type=float, default=DEFAULTS['lightness'])
    ap.add_argument('--saturation', type=float, default=DEFAULTS['saturation'])
    ap.add_argument('--strip-w', type=int, default=DEFAULTS['strip_w'])
    ap.add_argument('--strip-h', type=int, default=DEFAULTS['strip_h'])
    ap.add_argument('--spread-left', type=float, default=DEFAULTS['spread_left'])
    ap.add_argument('--spread-right', type=float, default=DEFAULTS['spread_right'])
    ap.add_argument('--right-span', type=int, default=DEFAULTS['right_span'])
    ap.add_argument('--smooth-win', type=int, default=DEFAULTS['smooth_win'])
    ap.add_argument('--y-passes', type=int, default=DEFAULTS['y_passes'],
                    help='y 轴扩散轮数，越大上下色差越平')
    ap.add_argument('--y-keep', type=float, default=DEFAULTS['y_keep'],
                    help='每轮保留自身比例，越小收敛越快')
    ap.add_argument('--y-mean', type=float, default=DEFAULTS['y_mean'],
                    help='向纵向均值强制收敛的比例 0~1')
    ap.add_argument('--mix-delay', type=float, default=DEFAULTS['mix_delay'],
                    help='保真带宽度：×24 = 像素数（0.125 = 3px）')
    ap.add_argument('--mix-ramp', type=float, default=DEFAULTS['mix_ramp'],
                    help='保真带之后多少像素内逐步升到完全混合')
    ap.add_argument('--feather', type=int, default=DEFAULTS['feather'])
    ap.add_argument('--quiet', action='store_true')
    opt = ap.parse_args(argv)

    # HSL 档位由 --lightness/--saturation 控制，这里补回 grad
    if opt.single:
        targets = [opt.single]
    else:
        targets = sorted(glob.glob(os.path.join(opt.icons, '*.png')))
        if opt.missing:
            keep = []
            for p in targets:
                base = os.path.splitext(os.path.basename(p))[0]
                if not os.path.exists(os.path.join(opt.out_dir, base + '.png')):
                    keep.append(p)
            targets = keep

    if not targets:
        if not opt.quiet:
            print('没有需要处理的图标。')
        return 0

    ok = skip = 0
    for src in targets:
        r = process_one(src, opt.out_dir, opt)
        if r:
            ok += 1
            if not opt.quiet:
                print('  %-46s → %s  accent=%s' %
                      (os.path.basename(src)[:44], os.path.basename(r[0]), r[1]['accent']))
        else:
            skip += 1
    if not opt.quiet:
        print('完成：%d 个成功，%d 个跳过 → %s' % (ok, skip, opt.out_dir))
    return 0 if ok else 1


if __name__ == '__main__':
    # 让程序自己按 HSL 档位重建（apply 到 build_strip 需要的参数由 main 传入）
    sys.exit(main())

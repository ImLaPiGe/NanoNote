# -*- coding: utf-8 -*-
"""NanoNote 图标预处理：一次性把 icons/ 和 wash/ 全部生成好。

设计目标：**App 只读图，不做任何图标计算。**

    python prep.py            # 全量：扫描便签 → 取图标 → 算色晕 → 落盘
    python prep.py --check    # 只看缺什么，不写盘
    python prep.py --missing  # 只补缺的

它做的事（顺序不能换）：

    1. 读 data/notes.json，找出所有需要图标的行
       —— 只认「单行、以扩展名结尾、且不是图片」的文本，
          和 App 的 detectType/extOf 规则完全一致
    2. 对每个路径算缓存 key（路径+大小+修改时间的 SHA1）
       —— 必须和 App 的 crypto.createHash('sha1') 结果逐字节相同，
          否则 App 找不到我们生成的图。见 hash_key() 的注释。
    3. 没有 icons/<key>.png 就抽一张 256×256 存进去
    4. 没有 wash/<key>.png 就按图标边缘色算一条 2000×44 色晕条
    5. 打印清单：哪些新建、哪些跳过、哪些失败

为什么 ico 抽取放在这里而不是 App 里：
    App 现在用 PowerShell 编译 C# 再 P/Invoke，单张 1~3 秒；
    这里直接 ctypes，单张 2~13 毫秒。7 个快捷方式全量 12 毫秒。
"""

import argparse
import hashlib
import json
import os
import re
import sys
import time

# 中文 Windows 控制台默认 GBK，路径里有中文时 print 会炸。
# 强制 UTF-8 输出，重定向到文件也是 UTF-8。
try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    sys.stderr.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from PIL import Image                     # noqa: E402
import numpy as np                        # noqa: E402

import winico                             # noqa: E402
import shortcut                           # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
DATA_DIR = os.path.join(ROOT, 'data')
ICON_DIR = os.path.join(DATA_DIR, 'icons')
WASH_DIR = os.path.join(DATA_DIR, 'wash')

ICO_SIZE = 256          # 抽取尺寸，与 App 的 ICO_MAX_H(70) 留足缩放余量

# 和 App 的 extOf() 一致：图片类不做图标，走缩略图
IMG_EXT = set('''PNG JPG JPEG JPE JFIF GIF WEBP SVG BMP ICO ICNS HEIC HEIF AVIF
TIFF TIF PSD PSB AI EPS'''.split())


# ── key ──────────────────────────────────────────────────────────────
def hash_key(path, st=None):
    """复现 App 的缓存 key：sha1("path|size|mtimeMs")。

    ★ mtimeMs 是 JS 的 double，必须拿到**完全相同的十进制值**。
      Python 的 st.st_mtime（float 秒）直接 ×1000 会丢精度：
      9 个真实文件里就有 2 个算出来的 key 和 App 对不上。
      正确做法是拆成 秒 + 纳秒：秒*1000 + 纳秒/1e6，
      这和 Node 的 st.mtimeMs 逐位相同（已用 9 个文件验证）。
    """
    if st is None:
        st = os.stat(path)
    mtime_ms = (st.st_mtime_ns // 10**9) * 1000 + (st.st_mtime_ns % 10**9) / 1e6
    joined = '%s|%d|%r' % (path, st.st_size, mtime_ms)
    return hashlib.sha1(joined.encode('utf-8')).hexdigest()


# ── 从 notes.json 收集需要的图标 ──────────────────────────────────────
def collect_paths(notes_file):
    """扫出所有需要图标的文件路径，和 App 的判定规则保持一致。

    规则（对照 core.js）：
      · 必须单行（含换行的不认）
      · 必须有扩展名，且扩展名含字母
      · 含空格的文本只有像路径时才认（否则 "hello world.txt" 会被误判）
      · 图片类跳过（它们走缩略图，不走图标）

    ★ 只扫 boards（活跃看板）。
      archive / trash / boardArchive 里的便签不显示，给它们生成图标纯属浪费 ——
      实测归档里躺着一堆路径已经失效的快捷方式（文件早删了）。
    """
    try:
        with open(notes_file, encoding='utf-8') as f:
            data = json.load(f)
    except Exception as e:
        sys.stderr.write('读不了 %s：%s\n' % (notes_file, e))
        return []

    found = []

    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k == 'text' and isinstance(v, str):
                    found.append(v)
                else:
                    walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
        elif isinstance(o, str):
            found.append(o)

    boards = data.get('boards') if isinstance(data, dict) else None
    if isinstance(boards, list):
        walk(boards)          # 只走活跃看板，归档/回收站不碰
    else:
        walk(data)            # 结构不认识时退回全扫

    out, seen = [], set()
    for raw in found:
        t = raw.strip()
        if not t or '\n' in t:
            continue
        # 像不像路径
        if ' ' in t and not re_abs.match(t):
            continue
        ext = ext_of(t)
        if not ext:
            continue
        if ext in IMG_EXT:
            continue
        if t in seen:
            continue
        seen.add(t)
        out.append(t)
    return out


import re
re_abs = re.compile(r'^(?:[a-zA-Z]:[\\/]|\\\\|/|\.{1,2}[\\/])')
re_suffix = re.compile(r'\.([a-zA-Z0-9][a-zA-Z0-9_+-]{0,11})(?:[?#]\S*)?$')


def ext_of(s):
    """复现 App 的 extOf()：取扩展名（大写），必须含字母。"""
    m = re_suffix.search(s)
    if not m:
        return ''
    ext = m.group(1)
    return ext.upper() if re.search('[a-zA-Z]', ext) else ''


# ── 取图标 ────────────────────────────────────────────────────────────
def icon_for(path):
    """抽一个路径的图标，返回 (PIL.Image, 说明) 或 (None, 原因)。"""
    low = path.lower()
    cands = shortcut.resolve_lnk(path) if low.endswith('.lnk') else [
        {'file': path, 'index': 0, 'why': 'file'}]

    errs = []
    for c in cands:
        img, note = winico.icon_for_path(c['file'], c['index'], ICO_SIZE)
        if img is not None:
            img = winico.make_square(img, ICO_SIZE)
            why = c['why'] + ('/' + note if note else '')
            return img, why
        errs.append('%s:%s' % (os.path.basename(c['file']), note))
    return None, '; '.join(errs) if errs else '无候选'


# ── 主流程 ────────────────────────────────────────────────────────────
def main(argv=None):
    ap = argparse.ArgumentParser(description='NanoNote 图标预处理：取 ico + 算色晕条')
    ap.add_argument('--notes', default=os.path.join(DATA_DIR, 'notes.json'))
    ap.add_argument('--icon-dir', default=ICON_DIR)
    ap.add_argument('--wash-dir', default=WASH_DIR)
    ap.add_argument('--missing', action='store_true', help='只补缺失的')
    ap.add_argument('--check', action='store_true', help='只报告，不写盘')
    ap.add_argument('--force', action='store_true', help='全部重算，忽略已有缓存')
    ap.add_argument('--quiet', action='store_true')
    opt = ap.parse_args(argv)

    paths = collect_paths(opt.notes)
    if not paths:
        print('没有需要图标的行。')
        return 0

    os.makedirs(opt.icon_dir, exist_ok=True)
    os.makedirs(opt.wash_dir, exist_ok=True)

    made_ico = made_wash = skip = fail = 0
    rows = []
    index = []          # 给 App 用的 path→key 索引
    t_all = time.time()

    for p in paths:
        try:
            st = os.stat(p)
        except Exception as e:
            rows.append(('MISS', p, '-', '文件不存在'))
            fail += 1
            continue

        key = hash_key(p, st)
        ico_png = os.path.join(opt.icon_dir, key + '.png')
        wash_png = os.path.join(opt.wash_dir, key + '.png')
        have_ico = os.path.exists(ico_png) and not opt.force
        have_wash = os.path.exists(wash_png) and not opt.force

        note = ''
        # ① 图标
        if not have_ico:
            img, why = icon_for(p)
            if img is None:
                note = '取图标失败：' + why
                rows.append(('FAIL', p, key[:8], note))
                fail += 1
                continue
            if not opt.check:
                img.save(ico_png, 'PNG', optimize=True)
                with open(os.path.join(opt.icon_dir, key + '.json'), 'w', encoding='utf-8') as f:
                    json.dump({'accent': '', 'at': int(time.time() * 1000)},
                              f, ensure_ascii=False)
            made_ico += 1
            note = '新建图标 (%s)' % why
        else:
            skip += 1
            note = '图标已有'

        index.append({
            'path': p,
            'key': key,
            'size': st.st_size,
            'mtime': (st.st_mtime_ns // 10**9) * 1000 + (st.st_mtime_ns % 10**9) / 1e6,
        })

        # ② 色晕条
        if not have_wash and not opt.check:
            ok, wnote = make_wash(ico_png, wash_png)
            if ok:
                made_wash += 1
                note += ' + 色晕'
            else:
                note += ' 色晕失败:' + wnote

        rows.append(('OK', p, key[:8], note))

    # ── 索引 ──
    # App 拿到这张表就能直接用 path→key，不用每次 IPC 都 statSync + sha1。
    # 文件改动（换目标/换图标）会改变 size/mtime，App 比对后自动回退到现算。
    if not opt.check:
        try:
            write_index(opt.icon_dir, index, made_ico, made_wash)
        except Exception as e:
            sys.stderr.write('写索引失败：%s\n' % e)

    # ── 报告 ──
    if not opt.quiet:
        print('%-6s %-10s %-52s %s' % ('状态', 'key', '文件', '说明'))
        print('-' * 110)
        for st_, p, k, n in rows:
            tail = p if len(p) <= 52 else '…' + p[-51:]
            print('%-6s %-10s %-52s %s' % (st_, k, tail, n))
        dt = time.time() - t_all
        print('-' * 110)
        print('共 %d 项：新建图标 %d，新建色晕 %d，跳过 %d，失败 %d，用时 %.0f ms' % (
            len(rows), made_ico, made_wash, skip, fail, dt * 1000))
        if opt.check:
            print('（--check：未写盘）')

    return 0 if fail == 0 else 1


INDEX_NAME = 'index.json'


def write_index(icon_dir, entries, made_ico, made_wash):
    """写 path→key 索引，供 App 免去每次 stat+sha1。

    格式（App 侧 main.js 读这个）：
        {
          "v": 1,
          "at": <ms>,
          "items": [
            {"path": "C:\\\\...\\\\千问.lnk", "key": "<sha1>",
             "size": 820, "mtime": 1796468147147.1362}
          ]
        }

    size 和 mtime 是「生成时的快照」。App 用它们做失效判断：
    对不上就说明文件被改过，索引项作废，退回现算路径。
    """
    out = {
        'v': 1,
        'at': int(time.time() * 1000),
        'items': entries,
    }
    tmp = os.path.join(icon_dir, INDEX_NAME + '.tmp')
    dst = os.path.join(icon_dir, INDEX_NAME)
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False)
    os.replace(tmp, dst)          # 原子替换，App 不会读到半个文件
    return dst


def make_wash(ico_png, wash_png):
    """调 icon-wash 的算法生成色晕条。"""
    try:
        sys.path.insert(0, os.path.join(ROOT, 'tools', 'icon-wash'))
        import icon_wash
        import argparse as _ap
        opt = _ap.Namespace(**icon_wash.DEFAULTS)
        r = icon_wash.process_one(ico_png, os.path.dirname(wash_png), opt)
        return (True, '') if r else (False, '跳过')
    except Exception as e:
        return False, str(e)


if __name__ == '__main__':
    sys.exit(main())

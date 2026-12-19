# -*- coding: utf-8 -*-
"""快捷方式（.lnk）解析：找出「应该显示哪个图标」。

Windows 的图标查找顺序（跟资源管理器一致）：

    ① IconLocation 指定的图标文件 + 索引
       最常见的形式是 "C:\\path\\foo.exe,0" 或 "C:\\path\\bar.ico,0"，
       索引可以是负数（资源 ID）。
    ② 目标程序自己的图标
    ③ .lnk 本身（退化成通用快捷方式图标，只在上面全失败时用）

**不能直接对 .lnk 抽图标**：SHDefExtractIcon 对 .lnk 会返回通用的
"快捷方式箭头"图标，而不是目标程序的图标。必须先用 IShellLink 解析出
TargetPath 再抽 —— 这点和 Electron 侧 readShortcutLink 的结论一致。

实现走 WScript.Shell（COM），比手动解析 .lnk 二进制稳：
它处理了相对路径、环境变量、MSI advertised shortcut 等各种情况。
"""

import os
import re

try:
    import win32com.client
    _HAS_COM = True
except ImportError:                                    # pragma: no cover
    _HAS_COM = False


def _split_icon_location(raw):
    """"C:\\a\\b.exe,3" → ("C:\\a\\b.exe", 3)；",0" → (None, 0)。

    路径里可能带逗号（极少见），所以从右往左找第一个「逗号+纯数字」。
    """
    s = (raw or '').strip().strip('"')
    if not s:
        return None, 0
    m = re.search(r',\s*(-?\d+)\s*$', s)
    if m:
        return (s[:m.start()].strip().strip('"') or None), int(m.group(1))
    return s, 0


def resolve_lnk(path):
    """解析一个 .lnk，返回候选图标来源列表（按优先级）。

    返回 [{'file':..., 'index':..., 'why':...}, ...]，已过滤掉不存在的文件。
    拿不到任何候选时返回空列表。
    """
    out = []
    target = ''
    icon_raw = ''

    if _HAS_COM:
        try:
            sh = win32com.client.Dispatch('WScript.Shell')
            sc = sh.CreateShortCut(os.path.abspath(path))
            target = (sc.TargetPath or '').strip()
            icon_raw = (sc.IconLocation or '').strip()
        except Exception:
            pass

    # ① IconLocation（最准确：程序作者自己指定的）
    file, index = _split_icon_location(icon_raw)
    if file:
        if not os.path.isabs(file):
            base = os.path.dirname(os.path.abspath(path))
            cand = os.path.join(base, file)
            file = cand if os.path.exists(cand) else file
        # 环境变量形式（%SystemRoot%\\system32\\x.dll,3）
        if '%' in file:
            file = os.path.expandvars(file)
        if os.path.exists(file):
            out.append({'file': file, 'index': index, 'why': 'IconLocation'})

    # ② 目标程序自己
    if target:
        if '%' in target:
            target = os.path.expandvars(target)
        if os.path.exists(target):
            out.append({'file': target, 'index': 0, 'why': 'target'})

    # ③ .lnk 本身（最后手段）
    if not out:
        out.append({'file': os.path.abspath(path), 'index': 0, 'why': 'lnk'})

    return out


def describe(path):
    """给日志用的一行说明。"""
    cands = resolve_lnk(path)
    if not cands:
        return '(解析失败)'
    c = cands[0]
    return '%s → %s,%d' % (c['why'], os.path.basename(c['file']), c['index'])

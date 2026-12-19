# -*- coding: utf-8 -*-
"""Windows 图标抽取（纯 ctypes，无子进程）。

为什么不用 app.getFileIcon / PowerShell：
    App 现在走 PowerShell + Add-Type 编译 C# 再 P/Invoke SHDefExtractIcon，
    每次都要把 C# 源码编译一遍，实测 1~3 秒；Python 这边直接 ctypes 调
    同一个 API，实测 2~13 毫秒，快两个数量级，而且不需要起进程。

两个必须处理的坑（都实测过）：

  ① 老式图标的 alpha 全是 0
     write.exe / hh.exe / winhlp32.exe 这类 16 色或 256 色时代的图标，
     颜色位图没有 alpha 通道，镂空信息在 AND mask 里。
     直接 GetDIBits 出来是一张全透明图 —— 肉眼看就是"图标丢了"。
     所以 alpha 全 0 时必须读 hbmMask 反推：mask 位为 1 = 透明。

  ② 索引用负数表示资源 ID
     IconLocation 可能是 "imageres.dll,-3"，负号不是笔误，
     传给 SHDefExtractIcon 时必须原样带着，不能取绝对值。

返回值约定：extract() 返回 (PIL.Image 或 None, 备注字符串)。
备注只在有诊断价值时非空（'mask' 表示走了 alpha 修复）。
"""

import ctypes
import ctypes.wintypes as wt
import os

import numpy as np
from PIL import Image

# ── Win32 绑定 ────────────────────────────────────────────────────────
_shell32 = ctypes.WinDLL('shell32', use_last_error=True)
_user32 = ctypes.WinDLL('user32', use_last_error=True)
_gdi32 = ctypes.WinDLL('gdi32', use_last_error=True)

_shell32.SHDefExtractIconW.restype = ctypes.c_long
_shell32.SHDefExtractIconW.argtypes = [
    ctypes.c_wchar_p, ctypes.c_int, ctypes.c_uint,
    ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_uint),
    ctypes.c_uint, ctypes.c_uint,
]

_user32.DestroyIcon.argtypes = [ctypes.c_void_p]
_user32.DestroyIcon.restype = wt.BOOL
_user32.GetIconInfo.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
_user32.GetIconInfo.restype = wt.BOOL
_user32.GetDC.argtypes = [ctypes.c_void_p]
_user32.GetDC.restype = ctypes.c_void_p
_user32.ReleaseDC.argtypes = [ctypes.c_void_p, ctypes.c_void_p]

_gdi32.GetObjectW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p]
_gdi32.GetObjectW.restype = ctypes.c_int
_gdi32.GetDIBits.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint,
                             ctypes.c_uint, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint]
_gdi32.GetDIBits.restype = ctypes.c_int
_gdi32.DeleteObject.argtypes = [ctypes.c_void_p]


class _ICONINFO(ctypes.Structure):
    _fields_ = [('fIcon', wt.BOOL), ('xHotspot', wt.DWORD), ('yHotspot', wt.DWORD),
                ('hbmMask', ctypes.c_void_p), ('hbmColor', ctypes.c_void_p)]


class _BITMAP(ctypes.Structure):
    _fields_ = [('bmType', wt.LONG), ('bmWidth', wt.LONG), ('bmHeight', wt.LONG),
                ('bmWidthBytes', wt.LONG), ('bmPlanes', wt.WORD), ('bmBitsPixel', wt.WORD),
                ('bmBits', ctypes.c_void_p)]


class _BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [('biSize', wt.DWORD), ('biWidth', wt.LONG), ('biHeight', wt.LONG),
                ('biPlanes', wt.WORD), ('biBitsPixel', wt.WORD), ('biCompression', wt.DWORD),
                ('biSizeImage', wt.DWORD), ('biXPelsPerMeter', wt.LONG),
                ('biYPelsPerMeter', wt.LONG), ('biClrUsed', wt.DWORD), ('biClrImportant', wt.DWORD)]


def _dib_bits(hdc, hbm, w, h, bpp):
    """把 HBITMAP 读成原始位数据（top-down，每行 4 字节对齐）。"""
    bi = _BITMAPINFOHEADER()
    bi.biSize = ctypes.sizeof(bi)
    bi.biWidth = w
    bi.biHeight = -h          # 负数 = top-down，省得再翻一次
    bi.biPlanes = 1
    bi.biBitsPixel = bpp
    bi.biCompression = 0
    stride = ((w * bpp + 31) // 32) * 4
    buf = ctypes.create_string_buffer(stride * h)
    n = _gdi32.GetDIBits(hdc, hbm, 0, h, buf, ctypes.byref(bi), 0)
    return buf.raw, n, stride


def _hicon_to_pil(hicon):
    ii = _ICONINFO()
    if not _user32.GetIconInfo(hicon, ctypes.byref(ii)):
        return None, 'GetIconInfo 失败'
    try:
        bm = _BITMAP()
        _gdi32.GetObjectW(ii.hbmColor, ctypes.sizeof(bm), ctypes.byref(bm))
        w, h = bm.bmWidth, bm.bmHeight
        if w <= 0 or h <= 0:
            return None, '位图尺寸无效'

        hdc = _user32.GetDC(None)
        try:
            raw, n, _ = _dib_bits(hdc, ii.hbmColor, w, h, 32)
            if not n:
                return None, 'GetDIBits(颜色) 失败'
            img = Image.frombuffer('RGBA', (w, h), raw, 'raw', 'BGRA', 0, 1).copy()

            # ① 老式图标没有 alpha：用 AND mask 反推镂空
            if np.asarray(img)[:, :, 3].max() == 0:
                mb = _BITMAP()
                _gdi32.GetObjectW(ii.hbmMask, ctypes.sizeof(mb), ctypes.byref(mb))
                mw, mh = mb.bmWidth or w, mb.bmHeight or h
                mraw, mn, mstride = _dib_bits(hdc, ii.hbmMask, mw, mh, 1)
                if mn:
                    arr = np.frombuffer(mraw, dtype=np.uint8).reshape(mh, mstride)
                    bits = np.unpackbits(arr, axis=1)[:, :mw]
                    mask = Image.fromarray((bits * 255).astype(np.uint8), 'L')
                    if mask.size != (w, h):
                        mask = mask.resize((w, h), Image.NEAREST)
                    m = np.asarray(mask)
                    rgba = np.asarray(img).copy()
                    rgba[:, :, 3] = np.where(m > 127, 0, 255).astype(np.uint8)
                    return Image.fromarray(rgba, 'RGBA'), 'mask'
            return img, None
        finally:
            _user32.ReleaseDC(None, hdc)
    finally:
        if ii.hbmColor:
            _gdi32.DeleteObject(ii.hbmColor)
        if ii.hbmMask:
            _gdi32.DeleteObject(ii.hbmMask)


def extract(path, index=0, size=256):
    """从 exe / dll / ico 里抽一张 size×size 的图标。

    返回 (PIL.Image, note) 或 (None, 错误说明)。
    index 可为负（资源 ID），原样传给系统。
    """
    if not path or not os.path.exists(path):
        return None, '文件不存在'
    h = ctypes.c_void_p()
    pid = ctypes.c_uint()
    hr = _shell32.SHDefExtractIconW(path, int(index), 0,
                                    ctypes.byref(h), ctypes.byref(pid), int(size), int(size))
    if hr != 0 or not h.value:
        return None, 'SHDefExtractIcon 0x%08x' % (hr & 0xffffffff)
    try:
        return _hicon_to_pil(h)
    finally:
        _user32.DestroyIcon(h)


def extract_best(path, index=0, sizes=(256, 128, 64, 48, 32)):
    """按从大到小试，返回第一张成功且不是纯透明的图。

    SHDefExtractIcon 对没有大尺寸的 exe 会自动重绘一张大的，
    所以这里不需要"探测原生尺寸"—— 直接要 256 就够了。
    """
    last_err = '无可用尺寸'
    for s in sizes:
        img, note = extract(path, index, s)
        if img is None:
            last_err = note
            continue
        if np.asarray(img)[:, :, 3].max() == 0:
            last_err = '结果全透明'
            continue
        return img, note
    return None, last_err


def make_square(img, size=256, pad_ratio=0.0):
    """把图标摆进正方形画布（居中），供后续统一按 256 处理。

    图标本身几乎都是正方形；不是的话按长边等比缩放居中，留透明边。
    """
    img = img.convert('RGBA')
    if img.size == (size, size):
        return img
    w, h = img.size
    inner = int(size * (1.0 - pad_ratio * 2))
    scale = min(inner / w, inner / h)
    nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
    img = img.resize((nw, nh), Image.LANCZOS)
    canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    canvas.alpha_composite(img, ((size - nw) // 2, (size - nh) // 2))
    return canvas


# ── 回退：SHGetFileInfo ───────────────────────────────────────────────
# SHDefExtractIcon 只认 exe/dll/ico 里的图标资源。
# 对 .pyw / .txt / 未知后缀，它返回 0x00000001（失败），
# 资源管理器这时用的是「该文件类型的关联图标」—— 走 SHGetFileInfo。
# 这条路只能拿到 32px，但总比没有图标好，而且它和资源管理器显示的一致。

_SHGFI_ICON = 0x000000100
_SHGFI_LARGEICON = 0x000000000
_SHGFI_SMALLICON = 0x000000001
_SHGFI_USEFILEATTRIBUTES = 0x000000010
_FILE_ATTRIBUTE_NORMAL = 0x00000080


class _SHFILEINFOW(ctypes.Structure):
    _fields_ = [('hIcon', ctypes.c_void_p), ('iIcon', ctypes.c_int),
                ('dwAttributes', wt.DWORD),
                ('szDisplayName', wt.WCHAR * 260), ('szTypeName', wt.WCHAR * 80)]


_shell32.SHGetFileInfoW.argtypes = [ctypes.c_wchar_p, wt.DWORD, ctypes.c_void_p,
                                    ctypes.c_uint, ctypes.c_uint]
_shell32.SHGetFileInfoW.restype = ctypes.c_size_t


def extract_by_type(path, size=256):
    """按「文件类型关联图标」取图（SHGetFileInfo）。

    对不存在的文件也能用（USEFILEATTRIBUTES 让它只看扩展名），
    但这里只在文件真实存在时调用。
    """
    info = _SHFILEINFOW()
    flags = _SHGFI_ICON | _SHGFI_LARGEICON
    ok = _shell32.SHGetFileInfoW(path, _FILE_ATTRIBUTE_NORMAL,
                                 ctypes.byref(info), ctypes.sizeof(info), flags)
    if not ok or not info.hIcon:
        return None, 'SHGetFileInfo 失败'
    try:
        img, note = _hicon_to_pil(info.hIcon)
        if img is not None and size and max(img.size) < size:
            # 32px 放大到目标尺寸；先用 NEAREST 保形再轻微模糊，比纯 LANCZOS 干净
            img = img.resize((size, size), Image.LANCZOS)
        return img, 'type-icon'
    finally:
        _user32.DestroyIcon(info.hIcon)


def icon_for_path(path, index=0, size=256):
    """取一个文件的图标：先试图标资源，失败退回类型图标。

    返回 (PIL.Image, 说明)。
    """
    img, note = extract_best(path, index, sizes=(size, 128, 64, 48, 32))
    if img is not None:
        return img, note
    img2, note2 = extract_by_type(path, size)
    if img2 is not None:
        return img2, note2
    return None, '%s / %s' % (note, note2)

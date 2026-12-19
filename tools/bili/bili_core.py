# -*- coding: utf-8 -*-
"""B 站下载 · NanoNote 工具页后端（精简内核）

命令行:
    python -u bili_core.py probe
    python -u bili_core.py parse    <请求文件.json>
    python -u bili_core.py download <请求文件.json>

请求文件 JSON:
    {
      "urls":    ["https://www.bilibili.com/video/BV1xx"],
      "items":   [{"id": "t1", "url": "...", "title": "..."}],
      "outdir":  "D:\\下载",
      "quality": "1080p",
      "codec":   "auto",
      "cookies": "C:\\...\\cookies.txt",
      "concurrency": 2
    }

输出: stdout 每行一个 JSON, 形如 {"t": "item", ...}
    t = item / progress / done / failed / error / log / ok
"""
from __future__ import annotations

import json
import os
import re
import shutil
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")

QUALITIES = {
    "best": (None, None),
    "8k": (4320, None),
    "4k": (2160, None),
    "1080p60": (1080, 50),
    "1080p": (1080, None),
    "720p60": (720, 50),
    "720p": (720, None),
    "480p": (480, None),
    "360p": (360, None),
}

CODECS = {
    "auto": "",
    "h264": "[vcodec~='^avc']",
    "h265": "[vcodec~='^(hev|hvc)']",
    "av1": "[vcodec~='^av01']",
}

BV_RE = re.compile(r"^BV[0-9A-Za-z]{10}$")
AV_RE = re.compile(r"^av\d+$", re.I)


def emit(**kw):
    try:
        sys.stdout.write(json.dumps(kw, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    except Exception:
        pass


def log(msg):
    emit(t="log", msg=str(msg))


# ---------------------------------------------------------------- 工具函数

def normalize_url(u):
    """把用户可能随手贴的几种写法统一成可用的 B 站链接。"""
    u = str(u or "").strip().strip("<>").strip()
    if not u:
        return ""
    if BV_RE.match(u):
        return "https://www.bilibili.com/video/" + u
    if AV_RE.match(u):
        return "https://www.bilibili.com/video/" + u
    if u.startswith("//"):
        return "https:" + u
    if not u.startswith("http"):
        return "https://" + u
    return u


def resolve_short(url):
    """b23.tv 短链 -> 真实链接。"""
    try:
        import requests
        r = requests.get(url, headers={"User-Agent": UA}, timeout=15,
                         allow_redirects=True)
        return r.url or url
    except Exception:
        return url


def find_ffmpeg():
    """找 ffmpeg：没有它就只能下音画合一的单文件。"""
    p = shutil.which("ffmpeg")
    if p and os.path.exists(p):
        return p
    cands = []
    home = os.environ.get("USERPROFILE") or os.path.expanduser("~")
    for base in (os.environ.get("LOCALAPPDATA", ""),
                 os.environ.get("ProgramData", ""),
                 home):
        if not base:
            continue
        cands += [
            os.path.join(base, "chocolatey", "bin", "ffmpeg.exe"),
            os.path.join(base, "anaconda3", "Library", "bin", "ffmpeg.exe"),
            os.path.join(base, "anaconda3", "envs", "demucs",
                         "Library", "bin", "ffmpeg.exe"),
        ]
    for c in cands:
        if c and os.path.exists(c):
            return c
    return ""


def build_format(quality, codec, has_ffmpeg):
    """yt-dlp 格式选择链。"""
    q = QUALITIES.get(quality) or QUALITIES["1080p"]
    vf = ""
    if q[0]:
        vf += "[height<=%d]" % q[0]
    if q[1]:
        vf += "[fps>=%d]" % q[1]
    cf = CODECS.get(codec, "")
    chain = []
    if has_ffmpeg:
        if cf:
            chain.append("bv%s%s+ba" % (cf, vf))
            chain.append("bv%s+ba" % cf)
        chain.append("bv%s+ba" % vf)
        chain.append("bv+ba")
        chain.append("b")
    else:
        # 没有 ffmpeg 就没法合并音视频，只取音画合一的单文件
        if cf:
            chain.append("bv*%s%s[ext=mp4]" % (vf, cf))
            chain.append("bv*%s[ext=mp4]" % cf)
        chain.append("bv*%s[ext=mp4]" % vf)
        chain.append("bv*[ext=mp4]")
        chain.append("b[ext=mp4]")
        chain.append("b")
    return "/".join(chain)


def base_opts(cookies):
    o = {
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "skip_download": True,
        "socket_timeout": 20,
        "retries": 3,
        "http_headers": {
            "User-Agent": UA,
            "Referer": "https://www.bilibili.com/",
        },
    }
    if cookies and os.path.exists(cookies):
        o["cookiefile"] = cookies
    return o


# ---------------------------------------------------------------- 解析

def item_of(e, idx, playlist=""):
    url = e.get("webpage_url") or e.get("original_url") or e.get("url") or ""
    if url.startswith("//"):
        url = "https:" + url
    if BV_RE.match(url):
        url = "https://www.bilibili.com/video/" + url
    if not url.startswith("http"):
        url = "https://www.bilibili.com/video/" + url
    vid = str(e.get("id") or "")
    return {
        "id": "v%d" % idx,
        "url": url,
        "title": str(e.get("title") or "").strip(),
        "uploader": str(e.get("uploader") or e.get("channel") or "").strip(),
        "duration": int(e.get("duration") or 0),
        "bvid": vid if BV_RE.match(vid) else "",
        "page": idx,
        "playlist": playlist,
        "webpage": e.get("webpage_url") or url,
    }


def build_items(info, playlist=""):
    items = []
    if not info:
        return items
    kind = info.get("_type")
    if kind in ("playlist", "multi_video"):
        pl = playlist or str(info.get("title") or "")
        for idx, e in enumerate(info.get("entries") or [], 1):
            if not e:
                continue
            if e.get("_type") in ("playlist", "multi_video"):
                items.extend(build_items(e, pl))
                continue
            items.append(item_of(e, idx, pl))
    else:
        items.append(item_of(info, 1, playlist))
    return items


def cmd_parse(req):
    import yt_dlp

    urls = [str(u).strip() for u in (req.get("urls") or []) if str(u).strip()]
    cookies = str(req.get("cookies") or "")
    seen = set()
    opts = base_opts(cookies)
    opts["extract_flat"] = True      # 列表快；单个视频照样给全量信息
    opts["playlistend"] = 300
    ydl = yt_dlp.YoutubeDL(opts)
    for raw in urls:
        target = normalize_url(raw)
        if not target:
            continue
        try:
            if "b23.tv" in target:
                target = resolve_short(target)
            info = ydl.extract_info(target, download=False)
            items = build_items(info)
        except Exception as e:
            emit(t="error", url=raw, msg=str(e))
            continue
        if not items:
            emit(t="error", url=raw, msg="没解析出内容（可能已失效或需要登录）")
            continue
        emit(t="url", url=raw, target=target, count=len(items))
        for it in items:
            if it["url"] in seen:
                continue
            seen.add(it["url"])
            emit(t="item", **it)
    emit(t="ok", cmd="parse")


# ---------------------------------------------------------------- 下载

def make_hook(it):
    st = {"fmt": "", "got": 0, "total": 0, "filename": ""}

    def hook(d):
        status = d.get("status")
        tid = it.get("id")
        if status == "downloading":
            fmt = str((d.get("info_dict") or {}).get("format_id") or "")
            if fmt and fmt != st["fmt"]:
                st["fmt"] = fmt
                st["got"] = 0
                st["total"] = 0
            st["got"] = int(d.get("downloaded_bytes") or 0)
            st["total"] = int(d.get("total_bytes") or
                              d.get("total_bytes_estimate") or 0)
            emit(t="progress", id=tid, title=it.get("title", ""), fmt=fmt,
                 got=st["got"], total=st["total"],
                 pct=(round(st["got"] / st["total"], 4) if st["total"] else None),
                 speed=int(d.get("speed") or 0), eta=int(d.get("eta") or 0))
        elif status == "finished":
            st["filename"] = str(d.get("filename") or st["filename"])
            emit(t="progress", id=tid, title=it.get("title", ""), fmt=st["fmt"],
                 got=st["total"] or st["got"], total=st["total"], pct=1.0,
                 speed=0, eta=0, filename=st["filename"])

    return hook, st


def make_pp_hook(it, st):
    def hook(d):
        status = d.get("status")
        if status == "started":
            emit(t="stage", id=it.get("id"), title=it.get("title", ""),
                 stage=str(d.get("postprocessor") or "处理中"))
        elif status == "finished":
            # 合并 / 改名之后的最终文件路径（这时候才是真正落地的那个）
            info = d.get("info_dict") or {}
            fp = str(d.get("filepath") or info.get("filepath") or "")
            if fp:
                st["filename"] = fp
    return hook


def download_one(it, outdir, fmt, cookies, ff, test=False):
    import yt_dlp

    tid = it.get("id") or it.get("url")
    hook, st = make_hook(it)
    opts = base_opts(cookies)
    opts.update({
        "skip_download": False,
        "format": fmt,
        "outtmpl": os.path.join(outdir, "%(title).80B [%(id)s].%(ext)s"),
        "progress_hooks": [hook],
        "postprocessor_hooks": [make_pp_hook(it, st)],
        "fragment_retries": 3,
        "concurrent_fragment_downloads": 4,
        "continuedl": True,
        "windowsfilenames": False,
    })
    if ff:
        opts["ffmpeg_location"] = ff
        opts["merge_output_format"] = "mp4"
    if test:
        opts["test"] = True   # 只取每个文件开头 10KB，用来自检整条链路
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            ydl.download([it["url"]])
    except Exception as e:
        emit(t="failed", id=tid, title=it.get("title", ""), msg=str(e))
        return
    path = st.get("filename") or ""
    if path and not os.path.exists(path):
        cand = os.path.join(outdir, os.path.basename(path))
        path = cand if os.path.exists(cand) else path
    emit(t="done", id=tid, title=it.get("title", ""), url=it.get("url", ""),
         uploader=it.get("uploader", ""), duration=it.get("duration", 0),
         bvid=it.get("bvid", ""), webpage=it.get("webpage") or it.get("url", ""),
         path=path, size=(os.path.getsize(path) if path and
                          os.path.exists(path) else 0))


def cmd_download(req):
    import yt_dlp

    items = [i for i in (req.get("items") or []) if i.get("url")]
    outdir = str(req.get("outdir") or "").strip()
    quality = str(req.get("quality") or "1080p")
    codec = str(req.get("codec") or "auto")
    cookies = str(req.get("cookies") or "")
    try:
        workers = int(req.get("concurrency") or 2)
    except Exception:
        workers = 2
    workers = max(1, min(8, workers))
    if not items:
        emit(t="ok", cmd="download")
        return
    ff = find_ffmpeg()
    fmt = build_format(quality, codec, bool(ff))
    log("格式链：%s" % fmt)
    log("ffmpeg：%s" % (ff or "没找到 —— 只下音画合一的单文件"))
    try:
        Path(outdir).mkdir(parents=True, exist_ok=True)
    except Exception as e:
        emit(t="error", msg="保存目录建不了：%s" % e)
        return

    def work(it):
        try:
            download_one(it, outdir, fmt, cookies, ff, bool(req.get("test")))
        except Exception as e:
            emit(t="failed", id=it.get("id"), title=it.get("title", ""),
                 msg=str(e))

    with ThreadPoolExecutor(max_workers=workers) as ex:
        list(ex.map(work, items))
    emit(t="ok", cmd="download")


def cmd_probe(_req):
    import yt_dlp
    emit(t="probe", python=sys.executable, version=sys.version.split()[0],
         ytdlp=yt_dlp.version.__version__, ffmpeg=find_ffmpeg(),
         cwd=os.getcwd())


def main():
    argv = sys.argv[1:]
    cmd = argv[0] if argv else "probe"
    req = {}
    if len(argv) > 1 and argv[1]:
        raw = argv[1]
        try:
            if raw.startswith("{"):
                req = json.loads(raw)          # 兜底：直接内联 JSON
            else:
                req = json.loads(Path(raw).read_text(encoding="utf-8-sig"))
        except Exception as e:
            emit(t="error", msg="请求读不了：%s" % e)
            return
    try:
        if cmd == "parse":
            cmd_parse(req)
        elif cmd == "download":
            cmd_download(req)
        else:
            cmd_probe(req)
    except ImportError as e:
        emit(t="error", msg="缺依赖：%s（装一下 yt-dlp：python -m pip install -U yt-dlp）" % e)
    except Exception as e:
        emit(t="error", msg="%s: %s" % (type(e).__name__, e))


if __name__ == "__main__":
    main()

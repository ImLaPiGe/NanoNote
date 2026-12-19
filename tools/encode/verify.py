# -*- coding: utf-8 -*-
"""压制工坊 · 验收（全量比对 + 规格抽检）

只读不动手：把源目录里的 .mkv 和输出目录里的 .mp4 逐个对一遍。

    python verify.py --src "D:\\某番剧" --out "D:\\某番剧\\_MP4"
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path


def find_ffprobe() -> str:
    env = os.environ.get("FFPROBE_BIN")
    if env and os.path.exists(env):
        return env
    cand = r"C:\ProgramData\chocolatey\lib\ffmpeg\tools\ffmpeg\bin\ffprobe.exe"
    if os.path.exists(cand):
        return cand
    return shutil.which("ffprobe") or "ffprobe"


FFPROBE = find_ffprobe()


def probe(path: Path):
    try:
        r = subprocess.run([FFPROBE, "-v", "error", "-print_format", "json",
                            "-show_format", "-show_streams", str(path)],
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
        if r.returncode != 0:
            return None
        return json.loads(r.stdout.decode("utf-8", "replace") or "{}")
    except Exception:
        return None


def vdur(info) -> float:
    """视频流真实时长（mkv 的 format.duration 常被字幕轨/章节撑长）。"""
    if not info:
        return 0.0
    vs = [s for s in info.get("streams", []) if s.get("codec_type") == "video"]
    for s in vs:
        d = s.get("duration")
        if d not in (None, "N/A"):
            try:
                f = float(d)
                if f > 0:
                    return f
            except Exception:
                pass
    for s in vs:
        t = (s.get("tags") or {}).get("DURATION")
        if t:
            h, m, sec = t.split(":")
            return int(h) * 3600 + int(m) * 60 + float(sec)
    try:
        return float(info.get("format", {}).get("duration") or 0)
    except Exception:
        return 0.0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--tol", type=float, default=1.0, help="时长误差上限（秒）")
    a = ap.parse_args()

    src_root, out_root = Path(a.src), Path(a.out)
    if not src_root.is_dir():
        print("源目录不存在: " + str(src_root))
        return 2
    if not out_root.is_dir():
        print("输出目录不存在: " + str(out_root))
        return 2

    srcs = sorted(p for p in src_root.rglob("*.mkv"))
    mp4s = {}
    for p in out_root.rglob("*.mp4"):
        if p.name.endswith(".part.mp4"):
            continue
        mp4s[p.stem] = p

    print("源 mkv %d 个 / 成品 mp4 %d 个" % (len(srcs), len(mp4s)))
    print("")

    missing, bad, total = [], [], 0
    okn = 0
    for s in srcs:
        o = mp4s.get(s.stem)
        if o is None:
            missing.append(s.name)
            print("[缺失] " + s.name)
            continue
        si, oi = probe(s), probe(o)
        if not oi:
            bad.append((s.name, ["ffprobe 读不出来"]))
            print("[坏 ] %s  ffprobe 失败" % s.name[:46])
            continue
        sd, od = vdur(si), vdur(oi)
        v = [x for x in oi.get("streams", []) if x.get("codec_type") == "video"]
        au = [x for x in oi.get("streams", []) if x.get("codec_type") == "audio"]
        other = [x for x in oi.get("streams", []) if x.get("codec_type") not in ("video", "audio")]
        v = v[0] if v else {}
        errs = []
        if v.get("codec_name") != "h264":
            errs.append("codec=%s" % v.get("codec_name"))
        if (v.get("width"), v.get("height")) != (1280, 720):
            errs.append("res=%sx%s" % (v.get("width"), v.get("height")))
        if v.get("pix_fmt") != "yuv420p":
            errs.append("pix=%s" % v.get("pix_fmt"))
        if len(au) != 1:
            errs.append("音频 %d 条" % len(au))
        elif au[0].get("codec_name") != "aac":
            errs.append("acodec=%s" % au[0].get("codec_name"))
        if other:
            errs.append("多余轨:" + ",".join(str(x.get("codec_type")) for x in other))
        dt = abs(od - sd)
        if dt > a.tol:
            errs.append("时长差 %.2fs（源 %.2f / 出 %.2f）" % (dt, sd, od))
        mb = o.stat().st_size / 1e6
        total += o.stat().st_size
        tag = "OK  " if not errs else "BAD "
        print("[%s] %-48s %6.2fmin -> %6.2fmin %6.0fMB  %s"
              % (tag, s.stem[:46], sd / 60, od / 60, mb, "; ".join(errs)))
        if errs:
            bad.append((s.name, errs))
        else:
            okn += 1

    print("")
    print("合格 %d / 源 %d，合计 %.2f GB" % (okn, len(srcs), total / 1e9))
    if missing:
        print("缺失 %d 个：" % len(missing))
        for m in missing:
            print("  " + m)
    if bad:
        print("规格不合格 %d 个：" % len(bad))
        for n, e in bad:
            print("  %s  %s" % (n, "; ".join(e)))
    if missing or bad:
        print("结论：有问题")
        return 1
    print("结论：全部通过")
    return 0


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    sys.exit(main())

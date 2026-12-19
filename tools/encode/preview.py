# -*- coding: utf-8 -*-
"""压制工坊 · 字幕预览 / 体检

只读：不碰源文件、不压片，只做两件事
  1. --scan   把源目录里每个 mkv 的字幕情况摸一遍（有没有、哪种、是不是简体）
  2. --file   在指定时间点出一张「字幕烧进画面后」的预览图

字幕解析顺序直接复用 auto_encode_watcher.py 的实现（同一个 find_external_ass /
pick_embedded_sub），保证「预览用的字幕」和「真压时用的字幕」是同一条。

    python preview.py --config job.json --scan
    python preview.py --config job.json --file "D:\\x\\01.mkv" --time 750 --out pv.jpg
"""
import argparse
import importlib.util
import json
import os
import re
import sys
from pathlib import Path

CJK = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")
KANA = re.compile(r"[\u3040-\u30ff]")
HANGUL = re.compile(r"[\uac00-\ud7af]")

# 只收「简繁字形一定不同」的高频字，避免误判
TRAD = "們這說為個時學會對開關樣讓來裡後國發經過還點電話覺懷應該題問間東車員實現體處總無與職業們這麼"
SIMP = "们这说为个时学会对开关样让来里后国发经过还点电话觉怀应该题问间东车员实现体处总无与职业们这么"

DOWNLOAD_MARKS = (".qkdownloading", ".td", ".tmp", ".part", ".downloading", ".xltd", ".!qb")


# ----------------------------- 复用 watcher -----------------------------
def load_watcher(script_path: str, cfg_path: str):
    spec = importlib.util.spec_from_file_location("enc_watcher", script_path)
    m = importlib.util.module_from_spec(spec)
    old = sys.argv
    sys.argv = ["preview", "--config", cfg_path]
    try:
        spec.loader.exec_module(m)
        m.load_config()
    finally:
        sys.argv = old
    return m


def read_text_guess(path: Path, limit=400000) -> str:
    try:
        raw = path.read_bytes()[:limit]
    except Exception:
        return ""
    for enc in ("utf-8-sig", "utf-16", "gbk", "utf-8"):
        try:
            return raw.decode(enc)
        except Exception:
            continue
    return raw.decode("utf-8", "replace")


def ass_dialogue_text(text: str) -> str:
    """ASS 取 Dialogue 的正文；SRT 之类就整篇当正文（反正只数汉字）。"""
    if "[Events]" in text or "Dialogue:" in text:
        out = []
        for line in text.splitlines():
            if line.startswith("Dialogue:"):
                parts = line.split(",", 9)
                if len(parts) == 10:
                    out.append(parts[9])
        return re.sub(r"\{[^}]*\}", "", "\n".join(out))
    return re.sub(r"<[^>]+>", "", text)


TIME_RE = re.compile(r"(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})")


def _to_sec(h, m, s, frac) -> float:
    f = int(frac) / (1000.0 if len(frac) == 3 else (100.0 if len(frac) == 2 else 10.0))
    return int(h or 0) * 3600 + int(m) * 60 + int(s) + f


def parse_cues(text: str) -> list:
    """把 ass / srt 的对白时段解析成 [(start, end, 纯文本)]，按时间排序。"""
    cues = []
    if not text:
        return cues
    if "[Events]" in text or "Dialogue:" in text:
        for line in text.splitlines():
            if not line.startswith("Dialogue:"):
                continue
            parts = line.split(",", 9)
            if len(parts) < 10:
                continue
            ma, mb = TIME_RE.search(parts[1]), TIME_RE.search(parts[2])
            body = re.sub(r"\{[^}]*\}", "", parts[9]).replace("\\N", " ").strip()
            if ma and mb and body:
                cues.append((_to_sec(*ma.groups()), _to_sec(*mb.groups()), body))
    else:
        for blk in re.split(r"\n\s*\n", text.replace("\r", "")):
            lines = [x.strip() for x in blk.splitlines() if x.strip()]
            if len(lines) < 2:
                continue
            ti = next((i for i, x in enumerate(lines) if "-->" in x), -1)
            if ti < 0 or ti + 1 >= len(lines):
                continue
            a, _, b = lines[ti].partition("-->")
            ma, mb = TIME_RE.search(a), TIME_RE.search(b)
            body = " ".join(lines[ti + 1:]).strip()
            if ma and mb and body:
                cues.append((_to_sec(*ma.groups()), _to_sec(*mb.groups()), body))
    cues.sort(key=lambda c: c[0])
    return cues


def detect_lang(text: str, hint: str = "") -> dict:
    """返回 {lang, trad, simp, kana}；lang ∈ sc / tc / ja / other / unknown"""
    t = ass_dialogue_text(text or "")
    cjk = len(CJK.findall(t))
    kana = len(KANA.findall(t))
    hangul = len(HANGUL.findall(t))
    trad = sum(t.count(c) for c in TRAD)
    simp = sum(t.count(c) for c in SIMP)

    if cjk < 8 and kana < 8:
        lang = "unknown"
    elif kana > cjk * 0.4:
        lang = "ja"
    elif hangul > cjk:
        lang = "other"
    elif trad >= 3 and trad > simp * 2:
        lang = "tc"
    elif simp >= 3 and simp > trad * 2:
        lang = "sc"
    elif trad == 0 and simp == 0:
        lang = "unknown"
    else:
        lang = "mixed"

    if lang == "unknown" and hint:
        lang = hint
    return {"lang": lang, "trad": trad, "simp": simp, "kana": kana, "cjk": cjk}


def name_hint(name: str) -> str:
    n = name.lower()
    if re.search(r"\[(chs|gb|sc|zh-cn|zh_cn|简体|简)\]", n):
        return "sc"
    if re.search(r"\[(cht|big5|tc|繁|zh-tw)\]", n):
        return "tc"
    return ""


LANG_CN = {"sc": "简体中文", "tc": "繁体中文", "ja": "日文", "other": "非中文",
           "mixed": "简繁混杂", "unknown": "无法判定", "none": "无"}


# ----------------------------- 字幕解析 -----------------------------
def resolve_sub(m, src: Path):
    """返回 (ass|None, info, kind)；kind ∈ external / embedded / none"""
    info = m.probe_ok(src)
    if not info:
        return None, None, "unreadable"
    work = m.WORK_ROOT / m.work_key(src)
    try:
        work.mkdir(parents=True, exist_ok=True)
    except Exception:
        pass
    try:
        ext, _pending = m.find_external_ass(src, {})
        if ext:
            return ext, info, "external"
    except Exception:
        pass
    try:
        ass = m.pick_embedded_sub(src, work, info)
        if ass:
            return ass, info, "embedded"
    except Exception:
        pass
    return None, info, "none"


def sub_streams(info) -> list:
    out = []
    for s in (info or {}).get("streams", []):
        if s.get("codec_type") != "subtitle":
            continue
        tags = s.get("tags") or {}
        out.append({
            "index": s.get("index"),
            "codec": s.get("codec_name"),
            "lang": tags.get("language") or "",
            "title": tags.get("title") or "",
        })
    return out


def item_for(m, src: Path, root: Path) -> dict:
    ass, info, kind = resolve_sub(m, src)
    hint = name_hint(src.name)
    d = {
        "file": str(src),
        "rel": str(src.relative_to(root)) if str(src).startswith(str(root)) else src.name,
        "name": src.name,
        "kind": kind,
        "subs": sub_streams(info),
        "dur": round(m.video_duration(info), 2) if info else 0,
        "lang": "none",
        "langText": "无",
        "warn": "",
        "level": "ok",
        "note": "",
    }
    if kind == "unreadable":
        d.update(warn="ffprobe 读不出来", level="warn", note="源文件可能没下完或损坏")
        return d

    if kind in ("external", "embedded"):
        text = read_text_guess(ass) if ass else ""
        det = detect_lang(text, hint)
        d["lang"] = det["lang"]
        d["langText"] = LANG_CN.get(det["lang"], det["lang"])
        d["ass"] = str(ass) if ass else ""
        d["trad"] = det["trad"]
        d["simp"] = det["simp"]
        if det["lang"] == "tc":
            d.update(warn="字幕是繁体，不是简体", level="warn")
            d["note"] = "繁体 %d 字 / 简体 %d 字" % (det["trad"], det["simp"])
        elif det["lang"] == "mixed":
            d.update(warn="字幕简繁混杂", level="warn")
            d["note"] = "繁体 %d 字 / 简体 %d 字" % (det["trad"], det["simp"])
        elif det["lang"] == "ja":
            d.update(warn="字幕是日文", level="warn")
        elif det["lang"] == "other":
            d.update(warn="字幕不是中文", level="warn")
        elif det["lang"] == "unknown":
            d.update(warn="字幕语言判不出来，建议预览确认", level="info")
            d["note"] = hint and ("按文件名猜是" + LANG_CN.get(hint, hint)) or ""
        else:
            d["note"] = "简体 %d 字" % det["simp"]
        return d

    # 没有任何软字幕 / 外挂字幕
    d["kind"] = "none"
    if hint == "sc":
        d.update(warn="没有字幕轨，文件名标了简体", level="info",
                 note="大概率是硬字幕（已经烧在画面里），点这一集看预览确认")
    elif hint == "tc":
        d.update(warn="没有字幕轨，文件名标了繁体", level="warn",
                 note="硬字幕且标注繁体，压出来也是繁体")
    else:
        d.update(warn="找不到任何字幕", level="warn",
                 note="没有内嵌轨、没有外挂 .ass，也不会烧字幕")
    return d


def iter_mkv(root: Path):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [x for x in dirnames if not x.startswith(".") and x not in ("_work", "_MP4")]
        for fn in sorted(filenames):
            if not fn.lower().endswith(".mkv"):
                continue
            if any(fn.lower().endswith(k) for k in DOWNLOAD_MARKS):
                continue
            yield Path(dirpath) / fn


# ----------------------------- 出预览图 -----------------------------
def make_frame(m, src: Path, ass, fontsdir, t: float, out: Path) -> tuple:
    vf = []
    if ass is not None:
        s = "subtitles=filename='%s'" % m.filter_escape(ass)
        if fontsdir is not None:
            s += ":fontsdir='%s'" % m.filter_escape(fontsdir)
        vf.append(s)
    vf.append("scale=1280:-2")
    cmd = [m.FFMPEG, "-hide_banner", "-v", "error", "-y",
           "-ss", "%.3f" % max(0.0, t), "-copyts",
           "-i", str(src), "-vf", ",".join(vf),
           "-frames:v", "1", "-q:v", "4", str(out)]
    p = m.run(cmd, timeout=180)
    err = (p.stderr or b"").decode("utf-8", "replace")
    return (p.returncode == 0 and out.exists() and out.stat().st_size > 2000), err


def cmd_scan(m, root: Path):
    items = []
    for src in iter_mkv(root):
        try:
            items.append(item_for(m, src, root))
        except Exception as e:
            items.append({"file": str(src), "name": src.name, "kind": "error",
                          "warn": "体检异常: %s" % e, "level": "warn", "lang": "unknown"})
    cnt = {"sc": 0, "tc": 0, "none": 0, "other": 0}
    warns = []
    for it in items:
        if it.get("level") == "warn":
            warns.append({"name": it.get("name"), "warn": it.get("warn")})
        lg = it.get("lang")
        if lg == "sc":
            cnt["sc"] += 1
        elif lg in ("tc", "mixed"):
            cnt["tc"] += 1
        elif lg == "none":
            cnt["none"] += 1
        else:
            cnt["other"] += 1
    out = {"ok": True, "total": len(items), "items": items, "counts": cnt, "warns": warns}
    print("@@SCAN@@" + json.dumps(out, ensure_ascii=False))


def cmd_preview(m, cfg, src: Path, t: float, out_png: Path):
    ass, info, kind = resolve_sub(m, src)
    if info is None:
        return {"ok": False, "error": "源文件读不出来"}
    work = m.WORK_ROOT / m.work_key(src)
    fontsdir = None
    try:
        fontsdir = m.dump_fonts(src, work, info)
    except Exception:
        pass

    subtext = read_text_guess(ass) if ass is not None else ""
    cues = parse_cues(subtext) if ass is not None else []
    dur = m.video_duration(info) or 0
    if t is None or t < 0:                       # 不给时间 = 自动落到第一句对白
        t = (cues[0][0] + 0.8) if cues else 60.0
    if dur:
        t = max(0.0, min(t, max(0.0, dur - 1.0)))

    ok, err = make_frame(m, src, ass, fontsdir, t, out_png)
    det = {"lang": "none", "trad": 0, "simp": 0}
    if ass is not None:
        det = detect_lang(subtext, name_hint(src.name))
    hint = name_hint(src.name)
    res = {
        "ok": bool(ok),
        "file": str(src),
        "name": src.name,
        "time": t,
        "timeText": "%02d:%02d:%02d" % (int(t) // 3600, (int(t) % 3600) // 60, int(t) % 60),
        "kind": kind,
        "ass": str(ass) if ass else "",
        "fonts": str(fontsdir) if fontsdir else "",
        "subs": sub_streams(info),
        "lang": det.get("lang", "none"),
        "langText": LANG_CN.get(det.get("lang", "none"), "?"),
        "trad": det.get("trad", 0),
        "simp": det.get("simp", 0),
        "hint": hint,
        "png": str(out_png),
        "error": "" if ok else err[-600:],
        "cueCount": len(cues),
        "dur": round(dur, 2),
        "cues": [{"t": round(c[0], 2), "text": c[2][:60]} for c in cues[:200]],
    }
    if kind == "external":
        res["subFrom"] = "外挂字幕 " + ass.name
    elif kind == "embedded":
        res["subFrom"] = "内嵌字幕轨（已提取）"
    else:
        res["subFrom"] = "没有软字幕 / 外挂字幕"
        if hint == "sc":
            res["notice"] = "文件名标了简体：这种情况多半是硬字幕，画面里本来就有字，预览看到的就是最终效果"
        elif hint == "tc":
            res["notice"] = "文件名标了繁体：硬字幕，压出来还是繁体"
        else:
            res["notice"] = "这一集不会被烧上任何字幕"
    if res["lang"] == "tc" or res["lang"] == "mixed":
        res["notice"] = "字幕不是简体（繁体 %d / 简体 %d 字），压出来就是这个样子" % (res["trad"], res["simp"])
    print("@@PREVIEW@@" + json.dumps(res, ensure_ascii=False))
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--script", default="", help="watcher 脚本路径（必填）")
    ap.add_argument("--scan", action="store_true")
    ap.add_argument("--file", default="")
    ap.add_argument("--time", type=float, default=-1)
    ap.add_argument("--out", default="")
    a = ap.parse_args()

    if not os.path.exists(a.script):
        print("@@ERROR@@" + json.dumps({"ok": False, "error": "找不到 watcher 脚本: " + a.script},
                                       ensure_ascii=False))
        return 2
    m = load_watcher(a.script, a.config)
    root = Path(m.SRC_ROOT)

    if a.scan:
        cmd_scan(m, root)
        return 0
    if not a.file:
        print("@@ERROR@@" + json.dumps({"ok": False, "error": "缺少 --file"}, ensure_ascii=False))
        return 2
    out = Path(a.out) if a.out else (m.WORK_ROOT / "preview.jpg")
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
    except Exception:
        pass
    r = cmd_preview(m, m.CFG, Path(a.file), a.time, out)
    return 0 if r.get("ok") else 1


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    sys.exit(main())

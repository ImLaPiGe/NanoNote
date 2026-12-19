#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""NanoNote el 接口命令行 —— 给 agent 用，不碰鼠标也能调试界面。

每条命令都发到 NanoNote 的本机接口（默认 127.0.0.1:7719，端口被占会自动往后找）。

    python el.py state                          看界面现状（哪个栏、设置开没开、报错数）
    python el.py map                            列出当前界面所有可点元素（不知选择器时先跑这个）
    python el.py map "#settings"                只看某个容器里的可点元素
    python el.py find "#set-tools-list .tool-row"   按选择器查元素
    python el.py tree "#settings" --depth 3     结构树
    python el.py click "#btn-settings"          点按钮
    python el.py click ".set-nav-i[data-pane=tools]"    切到工具分类
    python el.py click ".row" --index 2 --right  在第三条便签上点右键
    python el.py input "#search" 关键词 --enter  填输入框并回车
    python el.py key f --ctrl                   全局快捷键
    python el.py call setSettingsPane tools     调白名单函数
    python el.py eval "boards.length"           任意表达式
    python el.py do '[{"op":"click","sel":"#btn-settings"}]'   批量
    python el.py do - < steps.json              批量（从 stdin 读，避开引号转义地狱）
    python el.py shot D:\\tmp\\nn.png            截图（不给路径返回 base64 长度）
    python el.py shot D:\\tmp\\set.png --sel "#settings"   只截设置面板
    python el.py shot D:\\tmp\\x.png --clip 0,0,400,300      只截一块（CSS 像素）
    python el.py errors --clear                 看渲染层报错

加 --json 输出原始 JSON，方便程序解析。

调用约定（AI 按顺序照做即可，别自己发明）：
1. 动手前先 state，确认在哪个栏、目标是否可见。
2. 不知道选择器就 map（或 map "<容器>"），拿返回里的 path 直接当 sel。
3. click/input 的返回里带 state，用 state 的字段做断言，不要截图估位置。
4. 危险元素（info 里的 danger）默认拒绝，需要 force；force 前先问人。
5. 收尾 errors --clear，items 非空就是报错了，如实上报。
完整规则：GET /api/el 的 data.contract，或 NanoNote\\AGENT.md。
"""

import json
import sys
import urllib.error
import urllib.request

# 与 main.js startApi() 一致：7719 起，被占则 +1 重试，attempt < 12 即上限 7731
PORTS = list(range(7719, 7732))
BASE = None


def _http(method, path, body=None, timeout=20):
    global BASE
    ports = [BASE] if BASE else PORTS
    last = None
    for port in ports:
        url = 'http://127.0.0.1:%d%s' % (port, path)
        data = None
        headers = {'Content-Type': 'application/json'}
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode('utf-8')
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                raw = r.read().decode('utf-8', 'replace')
            BASE = port
            return json.loads(raw)
        except urllib.error.HTTPError as e:
            try:
                raw = e.read().decode('utf-8', 'replace')
                BASE = port
                return json.loads(raw)
            except Exception:
                last = 'HTTP %s' % e.code
        except Exception as e:
            last = str(e)
    raise SystemExit('连不上 NanoNote 接口（试过 %s）：%s\nNanoNote 是不是没开？' % (','.join(map(str, PORTS)), last))


def get(path, **params):
    if params:
        clean = {k: v for k, v in params.items() if v is not None}
        path = path + '?' + urllib.parse.urlencode(clean, encoding='utf-8')
    return _http('GET', path)


def post(path, body):
    return _http('POST', path, body or {})


def brief(o, depth=0):
    """精简打印：字典逐项、列表逐条；短结构压成一行，读起来不费劲。"""
    pad = '  ' * depth
    if isinstance(o, dict):
        for k, v in o.items():
            if k == 'tabs' and isinstance(v, list):
                names = [('*' + str(t.get('name', ''))) if t.get('active') else str(t.get('name', '')) for t in v]
                print('%stabs(%d): %s' % (pad, len(names), ' | '.join(names)))
                continue
            if isinstance(v, (dict, list)):
                line = json.dumps(v, ensure_ascii=False)
                if len(line) <= 150:
                    print('%s%s: %s' % (pad, k, line))
                else:
                    print('%s%s:' % (pad, k))
                    brief(v, depth + 1)
            else:
                print('%s%s: %s' % (pad, k, v))
    elif isinstance(o, list):
        for i, v in enumerate(o):
            if isinstance(v, dict) and 'path' in v:
                mark = 'V' if v.get('visible') else 'x'
                txt = v.get('text') or v.get('value') or v.get('name') or ''
                if not v.get('text') and v.get('name'):
                    txt = '[id]' + txt
                rect = v.get('rect')
                if isinstance(rect, dict):
                    pos = ' @%s,%s %sx%s' % (rect.get('x'), rect.get('y'), rect.get('w'), rect.get('h'))
                elif isinstance(rect, (list, tuple)) and len(rect) >= 4:
                    pos = ' @%s,%s %sx%s' % tuple(rect[:4])
                else:
                    pos = ''
                print('%s[%d] %s %s  "%s"%s' % (pad, i, mark, v.get('path', ''), txt, pos))
            elif isinstance(v, dict):
                print('%s[%d] %s' % (pad, i, json.dumps(v, ensure_ascii=False)[:200]))
            else:
                print('%s- %s' % (pad, v))


def show(res, as_json=False):
    if as_json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        if not res.get('ok'):
            print('失败: %s %s' % (res.get('error'), res.get('detail') or res.get('hint') or ''))
        else:
            data = res.get('data')
            if isinstance(data, dict) and data.get('kind') == 'map':
                tail = ' [超上限已截断，加 --limit]' if data.get('truncated') else ''
                print('%s 可交互 %s 个（列出 %s）%s' % (data['sel'], data['count'], data['shown'], tail))
                brief(data['items'])
                if data.get('hint'):
                    print('提示: %s' % data['hint'])
            elif isinstance(data, dict) and 'items' in data and 'sel' in data:
                print('%s 命中 %s 个（可见 %s）' % (data['sel'], data['count'], data.get('visible')))
                brief(data['items'])
            elif isinstance(data, dict) and 'state' in data:
                brief({k: v for k, v in data.items() if k != 'state'})
                print('—— 当前界面 ——')
                brief(data['state'])
            else:
                brief(data)
    return 0 if res.get('ok') else 1


def main(argv):
    if not argv or argv[0] in ('-h', '--help', 'help'):
        print(__doc__)
        return 0
    cmd = argv[0]
    args = argv[1:]
    as_json = '--json' in args
    args = [a for a in args if a != '--json']

    def flag(name):
        if name in args:
            args.remove(name)
            return True
        return False

    def opt(name, default=None):
        if name in args:
            i = args.index(name)
            v = args[i + 1] if i + 1 < len(args) else default
            del args[i:i + 2]
            return v
        return default

    if cmd == 'state':
        return show(get('/api/el/state'), as_json)

    if cmd == 'info':
        return show(get('/api/el'), as_json)

    if cmd == 'find':
        lim = opt('--limit', '30')
        al = flag('--all')
        sel = opt('--sel') or (args[0] if args else '')
        res = get('/api/el/find', sel=sel, limit=lim, all='1' if al else None)
        return show(res, as_json)

    if cmd == 'tree':
        dep = opt('--depth', '3')
        sel = opt('--sel') or (args[0] if args else '')
        return show(get('/api/el/tree', sel=sel, depth=dep), as_json)

    if cmd == 'map':
        lim = opt('--limit', '200')
        al = flag('--all')
        sel = opt('--sel') or (args[0] if args else '')
        res = get('/api/el/map', sel=sel, limit=lim, all='1' if al else None)
        return show(res, as_json)

    if cmd == 'click':
        sel = args[0] if args else ''
        which = 'left'
        if flag('--right'):
            which = 'right'
        elif flag('--press'):
            which = 'press'
        elif flag('--dbl'):
            which = 'dblclick'
        body = {'sel': sel, 'which': which}
        at = opt('--at')
        if at:
            body['at'] = at
        for k in ('--dx', '--dy'):
            if k in args:
                body[k[2:]] = int(opt(k, '0'))
        if '--index' in args:
            body['index'] = int(opt('--index', '0'))
        if flag('--force'):
            body['force'] = True
        w = opt('--wait')
        if w:
            body['wait'] = int(w)
        return show(post('/api/el/click', body), as_json)

    if cmd == 'input':
        if not args:
            raise SystemExit('用法: input <选择器> <内容> [--enter]')
        body = {'sel': args[0], 'value': args[1] if len(args) > 1 else ''}
        if flag('--enter'):
            body['enter'] = True
        return show(post('/api/el/input', body), as_json)

    if cmd == 'key':
        body = {'key': args[0] if args else ''}
        if flag('--ctrl'):
            body['ctrl'] = True
        if flag('--shift'):
            body['shift'] = True
        if flag('--alt'):
            body['alt'] = True
        sel = opt('--sel')
        if sel:
            body['sel'] = sel
        return show(post('/api/el/key', body), as_json)

    if cmd == 'call':
        if not args:
            raise SystemExit('用法: call <函数名> [参数...]  例: call setSettingsPane tools')
        fn = args[0]
        raw = args[1] if len(args) > 1 else '[]'
        if raw.strip().startswith('['):
            fn_args = json.loads(raw)
        else:
            fn_args = [int(a) if a.isdigit() else a for a in args[1:]]
        return show(post('/api/el/call', {'fn': fn, 'args': fn_args}), as_json)

    if cmd == 'eval':
        return show(post('/api/el/eval', {'code': ' '.join(args)}), as_json)

    if cmd == 'do':
        raw = ' '.join(args).strip()
        if raw in ('', '-'):
            raw = sys.stdin.read().strip()          # 从 stdin 读，避开 shell 引号问题
        elif raw.endswith('.json'):
            with open(raw, 'r', encoding='utf-8') as f:
                raw = f.read().strip()
        if not raw:
            raise SystemExit('用法: do \'[{"op":"state"}]\'  |  do - < steps.json  |  do steps.json')
        try:
            steps = json.loads(raw)
        except Exception as e:
            raise SystemExit('steps 不是合法 JSON: %s  原文开头: %s' % (e, raw[:80]))
        if isinstance(steps, dict):
            steps = steps.get('steps') or []        # 容忍 {"steps":[...]}
        if not isinstance(steps, list) or not steps:
            raise SystemExit('steps 必须是非空数组，每项形如 {"op":"click","sel":"#btn-settings"}')
        return show(post('/api/el/do', {'steps': steps}), as_json)

    if cmd == 'shot':
        sel = opt('--sel') or ''
        clip = opt('--clip') or ''
        path = args[0] if args else ''
        if sel and not clip:                       # --sel：自动换算成 clip，只截这个元素
            f = get('/api/el/find', sel=sel, limit='1', all='1')
            items = ((f.get('data') or {}).get('items') or []) if f.get('ok') else []
            if not items:
                raise SystemExit('找不到元素: %s（先 map 拿准确选择器）' % sel)
            r = items[0].get('rect') or {}
            if not all(isinstance(r.get(k), (int, float)) for k in ('x', 'y', 'w', 'h')):
                raise SystemExit('元素没有可用矩形（可能隐藏）: %r' % (r,))
            clip = '%d,%d,%d,%d' % (round(r['x']), round(r['y']), round(r['w']), round(r['h']))
        res = get('/api/el/shot', save=path or None, clip=clip or None)
        if not as_json and res.get('ok') and not path:
            res['data']['png'] = res['data']['png'][:24] + '...(base64 已省略)'
        return show(res, as_json)

    if cmd == 'errors':
        return show(get('/api/el/errors', clear='1' if flag('--clear') else None), as_json)

    if cmd == 'wait':
        return show(get('/api/el/wait', sel=args[0] if args else '',
                        **{'until': opt('--until', 'visible'), 'text': opt('--text'),
                           'timeout': opt('--timeout', '5000')}), as_json)

    raise SystemExit('不认识的命令: %s（python el.py --help 看用法）' % cmd)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))

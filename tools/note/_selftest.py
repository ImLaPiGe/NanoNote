# -*- coding: utf-8 -*-
# 校验备忘录工具用到的每个本机接口动作（跟工具页走的是同一条通道）
import json, urllib.request, urllib.error

BASE = 'http://127.0.0.1:7719'

def req(method, path, body=None):
    data = json.dumps(body, ensure_ascii=False).encode('utf-8') if body is not None else None
    r = urllib.request.Request(BASE + path, data=data,
                               headers={'Content-Type': 'application/json'}, method=method)
    try:
        with urllib.request.urlopen(r, timeout=15) as resp:
            return json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        return json.loads(e.read().decode('utf-8'))

ok = True
def check(name, cond, extra=''):
    global ok
    print(('PASS ' if cond else 'FAIL ') + name + (' | ' + str(extra) if extra else ''))
    if not cond: ok = False

# 1) GET /api/state —— 工具页的主数据源
st = req('GET', '/api/state')
check('GET /api/state', st.get('ok') and 'boards' in st['data'], 'boards=%d' % len(st['data']['boards']))

# 2) POST /api/notes 新建（工具的 createNote）
board = st['data']['boards'][0]['id']
mk = req('POST', '/api/notes', {'text': 'MEMO_TOOL_TEST_TMP', 'board': board})
nid = (mk.get('data') or {}).get('id')
check('POST /api/notes', mk.get('ok') and nid, nid)

if nid:
    # 3) PATCH 正文 + meta（工具的 saveCurrent / 加标签）
    p = req('PATCH', '/api/notes/' + nid, {'text': 'MEMO_TOOL_TEST_TMP2',
                                          'meta': {'tags': ['工具测试'], 'updatedAt': 1}})
    check('PATCH /api/notes/:id', p.get('ok'), p.get('error'))

    g = req('GET', '/api/notes/' + nid)
    meta = (g.get('data') or {}).get('note', {}).get('meta', {})
    check('  meta.tags 写入', '工具测试' in (meta.get('tags') or []), meta)
    check('  meta.updatedAt 写入', meta.get('updatedAt') == 1, meta)

    # 4) PATCH 删 meta 键（传 null）
    p2 = req('PATCH', '/api/notes/' + nid, {'meta': {'tags': None}})
    g2 = req('GET', '/api/notes/' + nid)
    meta2 = (g2.get('data') or {}).get('note', {}).get('meta', {})
    check('PATCH meta 删键', 'tags' not in meta2, meta2)

    # 5) 归档
    a = req('DELETE', '/api/notes/' + nid + '?mode=archive')
    check('DELETE ?mode=archive', a.get('ok'), a.get('error'))

    # 6) 恢复（id 应保持不变，工具页才跟得住这条便签）
    rs = req('POST', '/api/notes/' + nid + '/restore')
    rid = (rs.get('data') or {}).get('id')
    check('POST /api/notes/:id/restore', rs.get('ok') and rid, 'id ' + str(rid) + ' / ' + str(rs.get('error')))
    check('  恢复后 id 不变', rid == nid, '%s vs %s' % (rid, nid))

    # 7) 恢复后能改能删
    p3 = req('PATCH', '/api/notes/' + rid, {'text': 'MEMO_TOOL_TEST_TMP3'})
    check('PATCH 恢复后的便签', p3.get('ok'), p3.get('error'))

    d = req('DELETE', '/api/notes/' + rid + '?mode=trash')
    check('DELETE ?mode=trash', d.get('ok'), d.get('error'))

    # 7b) 垃圾站里再恢复一次，然后彻底删除
    rs2 = req('POST', '/api/notes/' + rid + '/restore')
    check('POST restore (垃圾站)', rs2.get('ok'), rs2.get('error'))
    hd = req('DELETE', '/api/notes/' + rid + '?mode=hard')
    check('DELETE ?mode=hard', hd.get('ok'), hd.get('error'))

# 8) 撤销 / 重做
u = req('POST', '/api/undo')
check('POST /api/undo', u.get('ok'), u.get('error'))
rd = req('POST', '/api/redo')
check('POST /api/redo', rd.get('ok'), rd.get('error'))

# 9) 全库搜索（工具的搜索栏）
s = req('GET', '/api/search?q=%E5%B7%A5%E5%85%B7&scope=all&limit=20')
check('GET /api/search scope=all', s.get('ok') and 'items' in (s.get('data') or {}), s.get('error'))

# 10) 建栏 / 改栏名（工具的便签栏管理）
nb = req('POST', '/api/boards', {'name': 'MEMO_BOARD_TMP'})
bid = (nb.get('data') or {}).get('id')
check('POST /api/boards', nb.get('ok') and bid, bid)
if bid:
    rn = req('PATCH', '/api/boards/' + bid, {'name': 'MEMO_BOARD_TMP2'})
    check('PATCH /api/boards/:id', rn.get('ok'), rn.get('error'))
    db = req('DELETE', '/api/boards/' + bid)
    check('DELETE /api/boards/:id', db.get('ok'), db.get('error'))

# 清理：把测试便签彻底删掉
st2 = req('GET', '/api/state')
for b in st2['data']['boards']:
    for n in b['notes']:
        if 'MEMO_TOOL_TEST_TMP' in (n.get('text') or ''):
            req('DELETE', '/api/notes/' + n['id'] + '?mode=hard')
            print('cleanup note', n['id'])

print('\nRESULT:', 'ALL PASS' if ok else 'SOME FAILED')

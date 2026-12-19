/* 假宿主的 API 实现（供 _tooltest.js 注入到无头页面里）。
 * 形状跟 NanoNote 的 /api/* 一致：{ ok:true, data } / { ok:false, error }。
 * 这里是纯 JS，不依赖 Node —— 会被原样塞进浏览器页面。 */
(function () {
  var NOW = 1700000000000;
  window.DB = {
    boards: [
      {
        id: 'b1', name: '电脑便签设计',
        notes: [
          { id: 'n1', text: '第一条便签', checked: false, meta: { tags: ['待办'] } },
          { id: 'n2', text: '第二条便签 已完成', checked: true, meta: {} },
          { id: 'n3', text: '第三条 便签 带标签', checked: false, meta: { tags: ['工作', '灵感'] } },
          { id: 'n4', text: '第四条 便签', checked: false, meta: {} }
        ]
      },
      { id: 'b2', name: 'Agent', notes: [{ id: 'n5', text: 'Agent 便签', checked: false, meta: {} }] },
      { id: 'b3', name: '空栏', notes: [] }
    ],
    archive: [{ id: 'a1', text: '归档的便签', at: NOW, boardId: 'b1', checked: false, meta: { tags: ['旧'] } }],
    trash: [{ id: 't1', text: '垃圾站的便签', at: NOW, boardId: 'b1', checked: false, meta: {} }]
  };

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  window.apiHandle = function (method, path, body) {
    var seg = path.split('?')[0].split('/').filter(Boolean);
    var q = {};
    var qs = path.split('?')[1];
    if (qs) qs.split('&').forEach(function (kv) {
      var p = kv.split('=');
      if (p[0]) q[decodeURIComponent(p[0])] = decodeURIComponent(p[1] || '');
    });
    var r = seg.slice(1);
    var res = r[0] || '';
    var id = r[1] ? decodeURIComponent(r[1]) : '';
    var act = r[2] ? decodeURIComponent(r[2]) : '';
    var B = body || {};
    var DB = window.DB;

    if (res === 'state') return { ok: true, data: clone(DB) };
    if (res === 'meta') return { ok: true, data: { version: '2.0.0', boards: DB.boards.length } };
    if (res === 'undo' || res === 'redo') return { ok: true, data: {} };

    if (res === 'notes') {
      if (!id) {
        if (method === 'GET') {
          var b0 = B.board ? DB.boards.filter(function (x) { return x.id === B.board; })[0] : DB.boards[0];
          if (!b0) return { ok: false, error: 'board-not-found' };
          return { ok: true, data: { board: { id: b0.id, name: b0.name }, notes: clone(b0.notes) } };
        }
        if (method === 'POST') {
          var b1 = B.board ? DB.boards.filter(function (x) { return x.id === B.board; })[0] : DB.boards[0];
          if (!b1) return { ok: false, error: 'board-not-found' };
          var n = { id: 'new' + (DB.boards[0].notes.length + 1), text: String(B.text == null ? '' : B.text), checked: !!B.checked, meta: {} };
          b1.notes.push(n);
          return { ok: true, data: { id: n.id, board: b1.id, note: clone(n) } };
        }
      }

      var all = [];
      DB.boards.forEach(function (b) { b.notes.forEach(function (n) { all.push({ n: n, b: b }); }); });
      var hit = all.filter(function (x) { return x.n.id === id; })[0];
      var bucket = null, bi = -1;
      if (!hit) {
        bi = -1;
        for (var i = 0; i < DB.trash.length; i++) if (DB.trash[i].id === id) { bi = i; bucket = 'trash'; break; }
        if (bi < 0) {
          for (var j = 0; j < DB.archive.length; j++) if (DB.archive[j].id === id) { bi = j; bucket = 'archive'; break; }
        }
      }
      if (!hit && !bucket) return { ok: false, error: 'note-not-found' };

      if (bucket) {
        var arr = bucket === 'trash' ? DB.trash : DB.archive;
        var a = arr[bi];
        if (method === 'GET') return { ok: true, data: { board: { id: a.boardId, name: '' }, note: clone(a), bucket: bucket } };
        if (act === 'restore' && method === 'POST') {
          var item = arr.splice(bi, 1)[0];
          var target = DB.boards.filter(function (x) { return x.id === item.boardId; })[0] || DB.boards[0];
          target.notes.push({ id: item.id, text: item.text, checked: !!item.checked, meta: item.meta || {} });
          return { ok: true, data: { id: item.id, board: target.id, restoredFrom: bucket } };
        }
        if (method === 'DELETE') { arr.splice(bi, 1); return { ok: true, data: { id: id } }; }
        return { ok: false, error: 'not-found' };
      }

      var note = hit.n;
      if (method === 'GET') return { ok: true, data: { board: { id: hit.b.id, name: hit.b.name }, note: clone(note) } };
      if (method === 'PATCH') {
        if (typeof B.text === 'string') note.text = B.text;
        if ('checked' in B) note.checked = !!B.checked;
        if (B.meta && typeof B.meta === 'object' && !Array.isArray(B.meta)) {
          var m = Object.assign({}, note.meta || {});
          Object.keys(B.meta).forEach(function (k) { if (B.meta[k] === null) delete m[k]; else m[k] = B.meta[k]; });
          note.meta = m;
        }
        return { ok: true, data: clone(note) };
      }
      if (method === 'DELETE') {
        var mode = String(q.mode || 'trash');
        var arr2 = hit.b.notes;
        arr2.splice(arr2.indexOf(note), 1);
        if (mode === 'archive') DB.archive.unshift({ id: note.id, text: note.text, at: NOW, boardId: hit.b.id, checked: !!note.checked, meta: note.meta || {} });
        else if (mode === 'trash') DB.trash.unshift({ id: note.id, text: note.text, at: NOW, boardId: hit.b.id, checked: !!note.checked, meta: note.meta || {} });
        return { ok: true, data: { id: id } };
      }
    }

    if (res === 'search') return { ok: true, q: q.q || '', scope: 'all', total: 0, limit: 50, truncated: false, items: [] };
    if (res === 'boards') {
      if (method === 'GET') return { ok: true, data: DB.boards.map(function (b) { return { id: b.id, name: b.name, count: b.notes.length }; }) };
      if (method === 'POST') {
        var nb = { id: 'nb' + Date.now(), name: String(B.name || '新栏'), notes: [] };
        DB.boards.push(nb);
        return { ok: true, data: { id: nb.id, name: nb.name } };
      }
    }
    return { ok: false, error: 'not-found' };
  };
})();

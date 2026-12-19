'use strict';

function apSearchScore(text, tokens) {
  const t = String(text == null ? '' : text).toLowerCase();
  if (!t) return 0;
  let score = 0;
  for (let i = 0; i < tokens.length; i++) {
    const idx = t.indexOf(tokens[i]);
    if (idx < 0) return 0;
    if (t === tokens[i]) score += 100;
    else if (idx === 0) score += 60;
    else score += 40 - Math.min(30, idx);
  }
  score -= Math.min(20, (t.length / 100) | 0);
  return score > 0 ? score : 1;
}

function apSearchItems(tokens, scope) {
  const out = [];
  const wantNotes = scope === 'all' || scope === 'notes';
  const wantArch = scope === 'all' || scope === 'archive';
  const wantTrash = scope === 'all' || scope === 'trash';
  const wantBoard = scope === 'all' || scope === 'boardName';

  if (wantNotes) {
    for (const b of boards) {
      if (b.tool && b.tool.id) continue;   // 工具栏没有便签正文
      for (const n of (b.notes || [])) {
        const s = apSearchScore(n.text, tokens);
        if (!s) continue;
        out.push({
          type: 'note',
          boardId: b.id,
          boardName: b.name,
          noteId: n.id,
          id: n.id,
          text: String(n.text || ''),
          checked: !!n.checked,
          at: 0,
          score: s
        });
      }
    }
    // 归档栏里的便签正文也算「便签」范畴
    for (const g of boardArchive) {
      for (const n of (g.notes || [])) {
        const s = apSearchScore(n.text, tokens);
        if (!s) continue;
        out.push({
          type: 'barchNote',
          boardId: g.id,
          boardName: String(g.name || ''),
          id: n.id,
          text: String(n.text || ''),
          at: g.at || 0,
          score: s - 5
        });
      }
    }
  }

  if (wantArch) {
    for (const a of archive) {
      const s = apSearchScore(a.text, tokens);
      if (!s) continue;
      const b = boardOf(a.boardId);
      out.push({
        type: 'archive',
        boardId: a.boardId || '',
        boardName: b ? b.name : '',
        id: a.id,
        text: String(a.text || ''),
        at: a.at || 0,
        score: s
      });
    }
  }

  if (wantTrash) {
    for (const a of trash) {
      const s = apSearchScore(a.text, tokens);
      if (!s) continue;
      const b = boardOf(a.boardId);
      out.push({
        type: 'trash',
        boardId: a.boardId || '',
        boardName: b ? b.name : '',
        id: a.id,
        text: String(a.text || ''),
        at: a.at || 0,
        score: s - 5
      });
    }
  }

  if (wantBoard) {
    for (const b of boards) {
      const nm = String(b.name || '');
      const s = apSearchScore(nm, tokens);
      if (!s) continue;
      out.push({ type: 'boardName', boardId: b.id, boardName: nm, id: b.id, text: nm, at: 0, score: s });
    }
    for (const g of boardArchive) {
      const nm = String(g.name || '');
      const s = apSearchScore(nm, tokens);
      if (!s) continue;
      out.push({ type: 'barch', boardId: g.id, boardName: nm, id: g.id, text: nm, at: g.at || 0, score: s - 5 });
    }
  }

  return out;
}

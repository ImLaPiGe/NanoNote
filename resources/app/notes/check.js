'use strict';

function toggleCheck(n) {
  n.checked = !n.checked;
  paintRow(n);
  save();
  emit('note:check', { id: n.id, checked: !!n.checked });
}

function clearChecks() {
  let changed = false;
  for (const n of notes) if (n.checked) { n.checked = false; paintRow(n); changed = true; }
  if (changed) save();
}

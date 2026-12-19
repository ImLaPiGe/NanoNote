'use strict';

const uid = () => 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const byId = (id) => notes.find((n) => n.id === id);
const boardOf = (id) => boards.find((b) => b.id === id);

// Loads every user-facing string from content.md.
const fs = require('node:fs');
const path = require('node:path');

const FILE = path.join(__dirname, '..', 'content.md');
let blocks = {};
let cardsOn = () => false;
// While card payments are on, a text whose key has a version ending in _cards uses that version.
const pick = (key) => (cardsOn() && blocks[`${key}_cards`] !== undefined ? blocks[`${key}_cards`] : blocks[key]);

function load() {
  const raw = fs.readFileSync(FILE, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const out = {};
  let key = null;
  let buf = [];
  const flush = () => {
    if (key) out[key] = buf.join('\n').trim();
  };
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^##\s+([a-z0-9_]+(?:\.[a-z0-9_]+)+)\s*$/i);
    if (m) {
      flush();
      key = m[1];
      buf = [];
    } else if (/^#\s/.test(line)) {
      // "# Section" lines are notes for you, skipped
    } else if (key) {
      buf.push(line);
    }
  }
  flush();
  blocks = out;
  return Object.keys(out).length;
}

/** Get a string by key and fill {placeholders}. Missing keys show the key so you can spot them. */
function t(key, vars = {}) {
  const s = pick(key);
  if (s === undefined) return `[${key}]`;
  return s.replace(/\{(\w+)\}/g, (all, name) => (vars[name] !== undefined && vars[name] !== null ? String(vars[name]) : all));
}

function has(key) {
  return blocks[key] !== undefined && blocks[key] !== '';
}

load();
module.exports = { t, has, load, all: () => blocks, shown: () => Object.fromEntries(Object.keys(blocks).map((k) => [k, pick(k)])), useCards: (f) => { cardsOn = f; } };

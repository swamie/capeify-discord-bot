// Discord ANSI code block helpers (https://gist.github.com/kkrypt0nn/a02506f3712ff2d1c8ca7c9e0aed7c06).
// Controlled by /new debug formatting (off by default for Discord Phoenix compatibility).
const { setting } = require('./db');

const ESC = '\u001b';
const RESET = `${ESC}[0m`;
const clean = (s) => String(s ?? '').replace(/```/g, "'''");
const wrap = (code, s) => `${ESC}[${code}m${clean(s)}${RESET}`;

const ansi = {
  enabled: () => setting.get('debug.ansi') === '1',
  setEnabled: (on) => setting.set('debug.ansi', on ? '1' : '0'),
  green: (s) => wrap('1;32', s),
  red: (s) => wrap('1;31', s),
  yellow: (s) => wrap('1;33', s),
  blue: (s) => wrap('1;34', s),
  magenta: (s) => wrap('1;35', s),
  cyan: (s) => wrap('1;36', s),
  white: (s) => wrap('1;37', s),
  gray: (s) => wrap('0;30', s),
  block: (lines) => {
    const body = (Array.isArray(lines) ? lines : [lines]).filter((l) => l !== null && l !== undefined && l !== '').join('\n');
    return `\`\`\`ansi\n${body}\n\`\`\``;
  },
};

module.exports = ansi;

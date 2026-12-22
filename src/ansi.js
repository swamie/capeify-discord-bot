// Discord ANSI code block helpers (https://gist.github.com/kkrypt0nn/a02506f3712ff2d1c8ca7c9e0aed7c06).
// Controlled by /new debug formatting (off by default for Discord Phoenix compatibility).
// Discord only supports 8 Solarized ANSI foregrounds (30-37) and 8 backgrounds (40-47), so
// status badges use high-contrast foreground/background combos and cards use true neon hex accents.
const { setting } = require('./db');

const ESC = '\u001b';
const RESET = `${ESC}[0m`;
const clean = (s) => String(s ?? '').replace(/```/g, "'''");
const wrap = (code, s) => `${ESC}[${code}m${clean(s)}${RESET}`;

const ansi = {
  enabled: () => setting.get('debug.ansi') === '1',
  setEnabled: (on) => setting.set('debug.ansi', on ? '1' : '0'),
  // True neon hex accents for Components V2 container borders.
  NEON: { green: '#00FF66', yellow: '#FFD600', red: '#FF1744', cyan: '#00E5FF' },
  // Highest-contrast Discord ANSI combinations for dark themes.
  green: (s) => wrap('1;36', s),          // brightest cool-green/cyan text Discord ANSI renders
  red: (s) => wrap('1;41;37', ` ${s} `),  // bold white on bright orange-red badge
  yellow: (s) => wrap('1;45;37', ` ${s} `), // bold white on bright indigo badge
  blue: (s) => wrap('1;34', s),
  magenta: (s) => wrap('1;35', s),
  cyan: (s) => wrap('1;36', s),
  white: (s) => wrap('1;37', s),
  gray: (s) => wrap('0;30', s),
  raw: (code, s) => wrap(code, s),
  block: (lines) => {
    const body = (Array.isArray(lines) ? lines : [lines]).filter((l) => l !== null && l !== undefined && l !== '').join('\n');
    return `\`\`\`ansi\n${body}\n\`\`\``;
  },
};

module.exports = ansi;

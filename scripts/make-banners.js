// Renders every panel banner into assets/banners/*.png using text from content.md.
// Style: bold italic headline, per-panel colour gradient, pixel-art cape on the right.
// Colours and cape designs per panel live in scripts/themes.js.
// Run: npm run banners
const fs = require('node:fs');
const path = require('node:path');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');
const content = require('../src/content');
const config = require('../config.json');
const THEMES = require('./themes');
const CAPES = require('./capes.json');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'assets', 'banners');
const F = path.join(ROOT, 'assets', 'fonts');
GlobalFonts.registerFromPath(path.join(F, 'Inter-BlackItalic.otf'), 'HeadItalic');
GlobalFonts.registerFromPath(path.join(F, 'Inter-Black.otf'), 'Head');
GlobalFonts.registerFromPath(path.join(F, 'Inter-SemiBold.otf'), 'Semi');
GlobalFonts.registerFromPath(path.join(F, 'Inter-Medium.otf'), 'Med');
GlobalFonts.registerFromPath(path.join(F, 'Outfit-Black.woff2'), 'Logo');

// npm run banners -- --cards: the pictures for a shop that takes cards. Run it when cards are switched on.
if (process.argv.includes('--cards')) content.useCards(() => true);

const vars = { cut: config.shop.houseCutPercent, min: config.shop.minPayoutUsd };
const BRAND_BLUE = '#33BFFF';
const txt = (k) => content.t(k, vars).replace(/\s+/g, ' ').trim();

// deterministic random so banners look the same every build
function rng(seed) {
  let s = 7;
  for (const ch of seed) s = (s * 31 + ch.charCodeAt(0)) >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
}

function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.max(0, Math.min(255, Math.round(v + amt * 255)));
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

function background(ctx, w, h, th, rand) {
  rr(ctx, 0, 0, w, h, 36);
  ctx.save();
  ctx.clip();
  const g = ctx.createLinearGradient(0, h, w, 0);
  g.addColorStop(0, th.bg[0]);
  g.addColorStop(1, th.bg[1]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  const b = ctx.createRadialGradient(w * 0.8, h * 0.45, 10, w * 0.8, h * 0.45, h * 0.95);
  b.addColorStop(0, th.glow);
  b.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = b;
  ctx.fillRect(0, 0, w, h);
  ctx.globalAlpha = 0.06;
  ctx.fillStyle = '#ffffff';
  for (let i = 0; i < 3; i++) {
    const x0 = w * (0.4 + i * 0.12);
    ctx.beginPath();
    ctx.moveTo(x0, 0);
    ctx.lineTo(x0 + 60 + i * 30, 0);
    ctx.lineTo(x0 - 220 + i * 30, h);
    ctx.lineTo(x0 - 280, h);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  for (let i = 0; i < (w * h) / 90; i++) {
    ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.05)';
    ctx.fillRect(rand() * w, rand() * h, 1.5, 1.5);
  }
  ctx.restore();
}

// ---------- pixel cape (Minecraft capes are 10 x 16) ----------
const EMBLEMS = {
  diamond: ['..#..', '.###.', '#####', '.###.', '..#..'],
  heart: ['.#.#.', '#####', '#####', '.###.', '..#..'],
  shield: ['#####', '#####', '#####', '.###.', '..#..'],
  crown: ['#.#.#', '#####', '#####', '#####', '.....'],
  star: ['..#..', '#####', '.###.', '.#.#.', '#...#'],
  bolt: ['...##', '..##.', '.###.', '.##..', '##...'],
  plus: ['..#..', '..#..', '#####', '..#..', '..#..'],
  gift: ['.#.#.', '#####', '..#..', '#####', '#####'],
  check: ['....#', '...##', '#.##.', '###..', '.#...'],
  tag: ['###..', '####.', '#.###', '.####', '..###'],
  page: ['####.', '#####', '#...#', '#####', '#####'],
  link: ['##.##', '#...#', '..#..', '#...#', '##.##'],
};

function cape(ctx, cx, cy, px, th, rand, tilt = -0.14) {
  const W = 10;
  const H = 16;
  const em = EMBLEMS[th.emblem] || EMBLEMS.diamond;
  const tex = th.texture && CAPES[th.texture];
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(tilt);
  ctx.translate((-W * px) / 2, (-H * px) / 2);
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = px * 2.2;
  ctx.shadowOffsetY = px * 0.9;
  ctx.fillStyle = tex ? `#${tex[0].slice(0, 6)}` : th.cape[0];
  ctx.fillRect(0, 0, W * px, H * px);
  ctx.shadowColor = 'transparent';
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let col;
      if (tex) {
        col = `#${tex[y].slice(x * 6, x * 6 + 6)}`;
      } else {
        const edge = x === 0 || x === W - 1 || y === H - 1;
        col = edge || y === H - 4 ? th.cape[1] : th.cape[0];
        const ex = x - 2;
        const ey = y - 4;
        if (ex >= 0 && ex < 5 && ey >= 0 && ey < 5 && em[ey][ex] === '#') col = th.cape[2];
      }
      ctx.fillStyle = tex ? col : shade(col, (rand() - 0.5) * 0.08 - y * 0.006 - (y === 0 ? 0.08 : 0));
      ctx.fillRect(x * px, y * px, px + 0.5, px + 0.5);
    }
  }
  const hl = ctx.createLinearGradient(0, 0, W * px, 0);
  hl.addColorStop(0, 'rgba(255,255,255,0.12)');
  hl.addColorStop(0.5, 'rgba(255,255,255,0)');
  hl.addColorStop(1, 'rgba(0,0,0,0.18)');
  ctx.fillStyle = hl;
  ctx.fillRect(0, 0, W * px, H * px);
  ctx.restore();
}

function confetti(ctx, x0, y0, w, h, th, rand, n = 14) {
  for (let i = 0; i < n; i++) {
    const s = 6 + rand() * 14;
    ctx.save();
    ctx.translate(x0 + rand() * w, y0 + rand() * h);
    ctx.rotate(rand() * 1.2 - 0.6);
    ctx.globalAlpha = 0.35 + rand() * 0.5;
    ctx.fillStyle = [th.cape[0], th.cape[2], '#ffffff'][i % 3];
    ctx.fillRect(-s / 2, -s / 2, s, s);
    ctx.restore();
  }
}

// Capeify wordmark: "Cape" in white, the rest in brand blue (matches capeify.com)
function badge(ctx, x, y, th, size = 44) {
  const name = txt('brand.name');
  const split = name.toLowerCase().startsWith('cape') ? 4 : name.length;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `${size}px Logo`;
  ctx.shadowColor = 'rgba(0,0,0,0.3)';
  ctx.shadowBlur = 12;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(name.slice(0, split), x, y + 29);
  const w1 = ctx.measureText(name.slice(0, split)).width;
  ctx.fillStyle = BRAND_BLUE;
  ctx.fillText(name.slice(split), x + w1, y + 29);
  const w = w1 + ctx.measureText(name.slice(split)).width;
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.fillRect(x + w + 20, y + 12, 2, 34);
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.font = '22px Semi';
  ctx.fillText(txt('brand.tagline'), x + w + 40, y + 30);
}

function chip(ctx, text, x, y, solid, th) {
  ctx.font = '21px Semi';
  const w = ctx.measureText(text).width + 40;
  const h = 44;
  rr(ctx, x, y, w, h, 14);
  if (solid) {
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.fillStyle = th.bg[0];
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.13)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
  }
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 20, y + h / 2 + 1);
  return w;
}

function fitFont(ctx, text, family, max, maxW) {
  let size = max;
  for (;;) {
    ctx.font = `${size}px ${family}`;
    if (ctx.measureText(text).width <= maxW || size <= 44) return size;
    size -= 4;
  }
}

function wrap(ctx, text, maxW) {
  const lines = [];
  let cur = '';
  for (const w of text.split(' ')) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width > maxW && cur) {
      lines.push(cur);
      cur = w;
    } else cur = test;
  }
  if (cur) lines.push(cur);
  return lines;
}

function panelBanner(name) {
  const th = THEMES[name] || THEMES.default;
  const rand = rng(name);
  const W = 1400;
  const H = 560;
  const PAD = 72;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  background(ctx, W, H, th, rand);
  confetti(ctx, W * 0.62, 40, W * 0.36, H - 80, th, rand);
  if (th.texture2) {
    cape(ctx, W * 0.885, H * 0.47, 20, { ...th, texture: th.texture2 }, rand, 0.13);
    cape(ctx, W * 0.745, H * 0.53, 20, th, rand, -0.11);
  } else cape(ctx, W * 0.81, H * 0.5, 23, th, rand);

  badge(ctx, PAD, 56, th);
  const textW = W * 0.58;
  const size = fitFont(ctx, txt(`banner.${name}.headline`), 'HeadItalic', 128, textW);
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'alphabetic';
  ctx.shadowColor = 'rgba(0,0,0,0.25)';
  ctx.shadowOffsetY = 6;
  ctx.shadowBlur = 18;
  const headY = 150 + size * 0.95;
  ctx.fillText(txt(`banner.${name}.headline`), PAD - 4, headY);
  ctx.shadowColor = 'transparent';

  ctx.font = '32px Med';
  ctx.fillStyle = 'rgba(255,255,255,0.86)';
  wrap(ctx, txt(`banner.${name}.sub`), textW).slice(0, 2).forEach((l, i) => ctx.fillText(l, PAD, headY + 56 + i * 42));

  const chips = [txt(`banner.${name}.pill`), ...txt(`banner.${name}.small`).split('·').map((s) => s.trim())].filter(Boolean);
  let cx = PAD;
  chips.slice(0, 4).forEach((c, i) => {
    cx += chip(ctx, c, cx, H - 100, i === 0, th) + 12;
  });
  fs.writeFileSync(path.join(OUT, `${name}.png`), canvas.toBuffer('image/png'));
}

function strip(name) {
  const th = THEMES[`strip-${name}`] || THEMES.default;
  const rand = rng(`strip${name}`);
  const W = 1400;
  const H = 240;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  background(ctx, W, H, th, rand);
  confetti(ctx, W * 0.72, 10, W * 0.26, H - 20, th, rand, 8);
  cape(ctx, W - 170, H / 2 + 6, 11, th, rand, 0.16);
  badge(ctx, 64, 40, th);
  ctx.fillStyle = '#ffffff';
  ctx.font = '76px HeadItalic';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(txt(`banner.strip.${name}`), 60, 196);
  fs.writeFileSync(path.join(OUT, `strip-${name}.png`), canvas.toBuffer('image/png'));
}

fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (f.endsWith('.png')) fs.unlinkSync(path.join(OUT, f));
const keys = Object.keys(content.all());
const panels = keys.map((k) => k.match(/^banner\.([a-z0-9_]+)\.headline$/)).filter(Boolean).map((m) => m[1]);
for (const p of panels) panelBanner(p);
const strips = keys.map((k) => k.match(/^banner\.strip\.([a-z0-9_]+)$/)).filter(Boolean).map((m) => m[1]);
for (const s of strips) strip(s);
console.log(`Made ${panels.length} panel banners and ${strips.length} strips in assets/banners`);

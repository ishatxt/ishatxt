// Draws every profile card twice (light + dark) as self-contained animated SVGs,
// writes them to profile/cards/, then writes README.md and profile/preview.html.
// Data comes from profile/data/github.json when present; otherwise sample data
// is used and the affected cards show a "Sample data" label.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CARDS_DIR = path.join(HERE, 'cards');

const DUR = 12; // seconds per loop: build, hold, clear

// ---------------------------------------------------------------- palettes (monochrome)
const PAL = {
  light: {
    card: '#FBF3EC',
    border: '#E0E0E0',
    text: '#1A1A1A',
    muted: '#6B6B6B',
    sq: ['#F5F5F5', '#DDDDDD', '#BBBBBB', '#888888', '#555555'],
    accent: '#333333',
    accent2: '#555555',
    block: '#333333',
    blockTop: '#555555',
    photo: ['#F5F5F5', '#DDDDDD', '#BBBBBB', '#999999', '#777777', '#555555', '#333333'],
    sweep: '#FFFFFF',
    sweepOp: 0.6
  },
  dark: {
    card: '#140A0B',
    border: '#2A2A2A',
    text: '#F5F5F5',
    muted: '#999999',
    sq: ['#1A1A1A', '#444444', '#666666', '#AAAAAA', '#DDDDDD'],
    accent: '#DDDDDD',
    accent2: '#AAAAAA',
    block: '#666666',
    blockTop: '#DDDDDD',
    photo: ['#1A1A1A', '#333333', '#555555', '#777777', '#999999', '#BBBBBB', '#DDDDDD'],
    sweep: '#FFFFFF',
    sweepOp: 0.5
  }
};

const LANG_COLORS = {
  C: '#555555',
  'C++': '#f34b7d',
  'C#': '#178600',
  Rust: '#dea584',
  JavaScript: '#f1e05a',
  TypeScript: '#3178c6',
  Python: '#3572A5',
  HTML: '#e34c26',
  CSS: '#663399',
  Shell: '#89e051',
  Other: '#7A5E5A'
};

// ---------------------------------------------------------------- helpers
const num = (v) => String(Math.round(v * 100) / 100);
const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const pad2 = (n) => String(n).padStart(2, '0');
const ds = (t) => {
  const r = Math.round(t * 1000) / 1000;
  if (r === 0) return '0s';
  return String(r).replace(/^0/, '') + 's';
};
const escXml = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
const escAttr = escXml;

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeArt(pal) {
  const chars = new Set();
  function text(x, y, str, o = {}) {
    const s = String(str);
    for (const ch of s) chars.add(ch);
    const { size = 13, fill = pal.text, weight = 400, anchor = 'start', cls = '', delay = null, spacing = null } = o;
    const a = [`x="${num(x)}"`, `y="${num(y)}"`, `font-size="${num(size)}"`, `fill="${fill}"`];
    if (weight !== 400) a.push(`font-weight="${weight}"`);
    if (anchor !== 'start') a.push(`text-anchor="${anchor}"`);
    if (spacing !== null) a.push(`letter-spacing="${num(spacing)}"`);
    if (cls) a.push(`class="${cls}"`);
    const st = delay !== null ? ` style="--d:${ds(delay)}"` : '';
    return `<text ${a.join(' ')}${st}>${escXml(s)}</text>`;
  }
  return { chars, text };
}

function rct(x, y, w, h, fill, o = {}) {
  const { rx = 0, cls = '', delay = null, extra = '' } = o;
  let s = `<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}"`;
  if (rx) s += ` rx="${num(rx)}"`;
  s += ` fill="${fill}"`;
  if (extra) s += ` ${extra}`;
  if (cls) s += ` class="${cls}"`;
  if (delay !== null) s += ` style="--d:${ds(delay)}"`;
  return s + '/>';
}

function sampleBadge(art, pal, W, sample, y = 16) {
  if (!sample) return '';
  const label = 'Sample data';
  const bw = label.length * 6.1 + 24;
  const x = W - 22 - bw;
  let s = rct(x, y, bw, 22, pal.sq[0], {
    rx: 11,
    cls: 'f',
    delay: 0.9,
    extra: `stroke="${pal.border}" stroke-width="1"`
  });
  s += art.text(x + bw / 2, y + 14.8, label, { size: 10.5, fill: pal.muted, anchor: 'middle', cls: 'f', delay: 0.9 });
  return s;
}

// ---------------------------------------------------------------- icons
const ICONS = new Map(
  Object.values(simpleIcons)
    .filter((v) => v && v.title && v.path)
    .map((v) => [String(v.title).toLowerCase(), v])
);
const ICON_ALIASES = { bash: 'gnu bash', 'c#': null };

function findIcon(nameOrKey) {
  const key = String(nameOrKey || '').toLowerCase();
  const mapped = Object.prototype.hasOwnProperty.call(ICON_ALIASES, key) ? ICON_ALIASES[key] : key;
  if (mapped === null) return null;
  return ICONS.get(String(mapped).toLowerCase()) || null;
}

function fallbackLineIcon(key) {
  const k = String(key || '').toLowerCase();
  if (k.includes('mail') || k.includes('email')) {
    return '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 7l8.5 6 8.5-6"/>';
  }
  if (k.includes('globe') || k.includes('web') || k.includes('portfolio')) {
    return '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>';
  }
  return '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M10 2v3M14 2v3M10 19v3M14 19v3M2 10h3M2 14h3M19 10h3M19 14h3"/>';
}

function iconMarkup(name, cx, cy, size, fill, iconKey) {
  const icon = findIcon(iconKey || name);
  const s = size / 24;
  const tx = num(cx - size / 2);
  const ty = num(cy - size / 2);
  if (icon) {
    return `<g transform="translate(${tx} ${ty}) scale(${num(s)})"><path d="${icon.path}" fill="${fill}"/></g>`;
  }
  return `<g transform="translate(${tx} ${ty}) scale(${num(s)})" fill="none" stroke="${fill}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${fallbackLineIcon(iconKey || name)}</g>`;
}

// ---------------------------------------------------------------- font subset
const fontRegular = await fs.readFile(path.join(HERE, 'fonts', 'JetBrainsMono-Regular.ttf'));
const fontBold = await fs.readFile(path.join(HERE, 'fonts', 'JetBrainsMono-Bold.ttf'));
const fontCache = new Map();

async function fontSubset(text) {
  const key = text;
  if (fontCache.has(key)) return fontCache.get(key);
  const [r, b] = await Promise.all([
    subsetFont(fontRegular, text, { targetFormat: 'woff2' }),
    subsetFont(fontBold, text, { targetFormat: 'woff2' })
  ]);
  const out = { r: r.toString('base64'), b: b.toString('base64') };
  fontCache.set(key, out);
  return out;
}

// ---------------------------------------------------------------- card shell
async function finalizeSvg(w, h, pal, body, chars, extraCss, extraDefs, label) {
  const text = [...chars].sort().join('') || ' ';
  const { r, b } = await fontSubset(text);
  const css = `
@font-face{font-family:'JBM';font-style:normal;font-weight:400;src:url(data:font/woff2;base64,${r}) format('woff2')}
@font-face{font-family:'JBM';font-style:normal;font-weight:700;src:url(data:font/woff2;base64,${b}) format('woff2')}
text{font-family:'JBM','DejaVu Sans Mono',monospace}
.p{transform-box:fill-box;transform-origin:center;animation:pop ${DUR}s cubic-bezier(.25,1.4,.5,1) infinite both;animation-delay:var(--d,0s)}
@keyframes pop{0%{opacity:0;transform:scale(.1)}2.4%{opacity:1;transform:scale(1)}88%{opacity:1;transform:scale(1)}93%,100%{opacity:0;transform:scale(.1)}}
.f{animation:fade ${DUR}s ease infinite both;animation-delay:var(--d,0s)}
@keyframes fade{0%{opacity:0}2.6%{opacity:1}88%{opacity:1}93%,100%{opacity:0}}
.drop{transform-box:fill-box;animation:drop ${DUR}s cubic-bezier(.2,.9,.3,1.15) infinite both;animation-delay:var(--d,0s)}
@keyframes drop{0%{opacity:0;transform:translateY(-90px)}2.4%{opacity:1;transform:translateY(0)}88%{opacity:1;transform:translateY(0)}93%,100%{opacity:0;transform:translateY(-40px)}}
.flip{transform-box:fill-box;transform-origin:center;animation:flip ${DUR}s cubic-bezier(.2,.85,.3,1.1) infinite both;animation-delay:var(--d,0s)}
@keyframes flip{0%{opacity:0;transform:scaleX(0)}2.4%{opacity:1;transform:scaleX(1)}88%{opacity:1;transform:scaleX(1)}93%,100%{opacity:0;transform:scaleX(0)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}
${extraCss}`;
  const defs = `<clipPath id="cardClip"><rect width="${w}" height="${h}" rx="18"/></clipPath>${extraDefs}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${escAttr(label)}">
<title>${escXml(label)}</title>
<defs><style>${css}</style>${defs}</defs>
<rect width="${w}" height="${h}" fill="${pal.card}"/>
<g clip-path="url(#cardClip)">${body}</g>
<rect x=".75" y=".75" width="${num(w - 1.5)}" height="${num(h - 1.5)}" rx="17.25" fill="none" stroke="${pal.border}" stroke-width="1.5"/>
</svg>`;
}

// ---------------------------------------------------------------- config + data
const config = JSON.parse(await fs.readFile(path.join(HERE, 'config.json'), 'utf8'));

let fetched = null;
try {
  fetched = JSON.parse(await fs.readFile(path.join(HERE, 'data', 'github.json'), 'utf8'));
} catch {
  fetched = null;
}
const hasData = !!(fetched && fetched.stats && fetched.calendar && Array.isArray(fetched.calendar.weeks));
const sampleMode = !hasData;
const data = hasData ? fetched : null;

// ---------------------------------------------------------------- photo mosaic
async function loadPhotoMosaic(cfg) {
  const photoPath = path.resolve(ROOT, cfg.photo);
  const meta = await sharp(photoPath).metadata();
  const c = cfg.photoCrop || { left: 0, top: 0, width: meta.width, height: meta.height };
  const left = Math.max(0, Math.min(meta.width - 1, Math.round(c.left || 0)));
  const top = Math.max(0, Math.min(meta.height - 1, Math.round(c.top || 0)));
  const width = Math.max(1, Math.min(meta.width - left, Math.round(c.width || meta.width)));
  const height = Math.max(1, Math.min(meta.height - top, Math.round(c.height || meta.height)));
  const { data: raw, info } = await sharp(photoPath)
    .extract({ left, top, width, height })
    .resize(40, 40, { fit: 'cover' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const ch = info.channels;
  const at = (x, y) => {
    const i = (y * 40 + x) * ch;
    return [raw[i], raw[i + 1], raw[i + 2]];
  };
  // Background colour = median of the grid border pixels (robust when a corner is not plain).
  const border = [];
  for (let i = 0; i < 40; i++) {
    border.push(at(i, 0), at(i, 39), at(0, i), at(39, i));
  }
  const bg = [0, 1, 2].map((k) => {
    const vals = border.map((p) => p[k]).sort((a, b) => a - b);
    return vals[Math.floor(vals.length / 2)];
  });
  const lum = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;
  const rnd = mulberry32(hashSeed(cfg.username + ':photo'));
  const cells = [];
  for (let r = 0; r < 40; r++) {
    for (let cc = 0; cc < 40; cc++) {
      const px = at(cc, r);
      const dist = Math.hypot(px[0] - bg[0], px[1] - bg[1], px[2] - bg[2]);
      let shade = -1;
      if (dist > 46) {
        const l = lum(px);
        shade = Math.max(0, Math.min(6, 6 - Math.round((l / 255) * 6)));
      }
      cells.push({ r, c: cc, shade, rnd: rnd() });
    }
  }
  return cells;
}
const mosaic = await loadPhotoMosaic(config);

// ---------------------------------------------------------------- sample data
const SAMPLE_STATS = { commits: 1284, pullRequests: 36, issues: 14, stars: 58, repos: 21 };

const SAMPLE_PROJECTS = {
  ascii: {
    description: 'Ascii game: a small world that runs in the terminal.',
    language: 'C++',
    topics: ['game', 'ascii', 'terminal']
  },
  elementa: {
    description: 'Searchable scientific reference library of equations, laws and formulas.',
    language: 'C#',
    topics: ['science', 'reference', 'library']
  },
  'ichess-coach': {
    description: 'Live chess game review and coach.',
    language: 'Rust',
    topics: ['chess', 'analysis', 'coach']
  },
  'icrypt-cpp': {
    description: 'Cryptography toolkit written in C++.',
    language: 'C',
    topics: ['cryptography', 'cli', 'cpp']
  }
};

function fallbackLangColor(name) {
  if (LANG_COLORS[name]) return LANG_COLORS[name];
  let h = 0;
  const s = String(name || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const colors = ['#E1141A', '#F08A80', '#9A0B10', '#A98F8B', '#7A5E5A'];
  return colors[h % colors.length];
}

function sampleLanguages(cfg) {
  const names = (cfg.mainLanguages || ['C++', 'Rust', 'C#', 'C']).slice(0, 4);
  const pcts = [38, 24, 17, 14];
  const out = names.map((name, i) => ({
    name,
    color: LANG_COLORS[name] || fallbackLangColor(name),
    percent: pcts[i]
  }));
  const used = out.reduce((s, l) => s + l.percent, 0);
  out.push({ name: 'Other', color: LANG_COLORS.Other, percent: Math.max(0, 100 - used) });
  return out;
}

function sampleCalendar(seedStr) {
  const rnd = mulberry32(hashSeed(seedStr + ':calendar'));
  const today = new Date();
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const lastSunday = todayUtc - new Date(todayUtc).getUTCDay() * 86400000;
  const firstSunday = lastSunday - 52 * 7 * 86400000;
  const totalDays = Math.round((todayUtc - firstSunday) / 86400000) + 1;
  const counts = [];
  for (let i = 0; i < totalDays; i++) {
    const dow = new Date(firstSunday + i * 86400000).getUTCDay();
    const dayChance = dow === 0 || dow === 6 ? 0.55 : 0.38;
    let c = 0;
    if (rnd() < dayChance) c = 1 + Math.floor(rnd() * (dow === 0 || dow === 6 ? 5 : 4));
    counts.push(c);
  }
  // a clear longest streak near the middle, and a current streak at the end
  const longestStart = Math.max(20, Math.floor(totalDays * 0.45));
  const longestLen = 23;
  for (let k = 0; k < longestLen; k++) counts[longestStart + k] = 2 + (k % 6);
  const curLen = 5;
  for (let k = 0; k < curLen; k++) counts[totalDays - 1 - k] = 1 + (k % 3);

  const weeks = [];
  for (let wi = 0; wi < 53; wi++) {
    const week = [];
    for (let wd = 0; wd < 7; wd++) {
      const idx = wi * 7 + wd;
      if (idx >= totalDays) continue;
      const d = new Date(firstSunday + idx * 86400000);
      week.push({
        date: `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`,
        count: counts[idx],
        weekday: wd
      });
    }
    weeks.push(week);
  }
  return { from: '', to: '', totalContributions: counts.reduce((s, c) => s + c, 0), weeks, sample: true };
}

function computeStreaks(calendar) {
  const days = [];
  (calendar.weeks || []).forEach((week, wi) => {
    for (const d of week) days.push({ ...d, wi });
  });
  days.sort((a, b) => (a.date < b.date ? -1 : 1));
  let longest = { len: 0, start: null, end: null };
  let run = 0;
  let runStart = null;
  for (const d of days) {
    if (d.count > 0) {
      if (run === 0) runStart = d.date;
      run++;
      if (run > longest.len) longest = { len: run, start: runStart, end: d.date };
    } else {
      run = 0;
      runStart = null;
    }
  }
  let idx = days.length - 1;
  const todayStr = new Date().toISOString().slice(0, 10);
  if (idx >= 0 && days[idx].date === todayStr && days[idx].count === 0) idx--;
  let curLen = 0;
  let curStart = null;
  let curEnd = null;
  if (idx >= 0 && days[idx].count > 0) {
    curEnd = days[idx].date;
    while (idx >= 0 && days[idx].count > 0) {
      curLen++;
      curStart = days[idx].date;
      idx--;
    }
  }
  const total = days.reduce((s, d) => s + d.count, 0);
  return {
    days,
    total,
    current: { len: curLen, start: curStart, end: curEnd },
    longest
  };
}

function aboutCommits(cfg) {
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const daysAgo = [19, 104, 231, 488];
  const recent = data && Array.isArray(data.recentCommits) ? data.recentCommits : [];
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return (cfg.about || []).map((item, i) => {
    const msg = typeof item === 'string' ? item : item.message;
    let date = typeof item === 'object' && item.date ? item.date : '';
    let usedSample = false;
    if (!date && recent.length) {
      const nm = norm(msg);
      const hit = recent.find((c) => {
        const cm = norm(c.message);
        return nm.length >= 4 && (cm.includes(nm) || nm.includes(cm));
      });
      if (hit) date = String(hit.date).slice(0, 10);
    }
    if (!date) {
      usedSample = true;
      if (/^\d{4}$/.test(String(msg).trim())) date = `${String(msg).trim()}-01-01`;
      else {
        const d = new Date(todayUtc - daysAgo[Math.min(i, daysAgo.length - 1)] * 86400000);
        date = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
      }
    }
    return { message: String(msg), date, hash: crypto.createHash('sha1').update(String(msg)).digest('hex').slice(0, 7), sample: usedSample };
  });
}

// ---------------------------------------------------------------- card builders
const GLYPHS = {
  i: ['..#..', '.....', '.###.', '..#..', '..#..', '..#..', '.###.'],
  p: ['.....', '####.', '#...#', '#...#', '####.', '#....', '#....'],
  l: ['.##..', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  u: ['.....', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  s: ['.....', '.###.', '#....', '.###.', '....#', '#...#', '.###.']
};

function pixelName(name) {
  const chars = [...String(name).toLowerCase()].filter((c) => c !== ' ');
  const cols = Math.max(1, chars.length * 6 - 1);
  const cells = [];
  chars.forEach((ch, ci) => {
    const gl = GLYPHS[ch];
    if (!gl) return;
    gl.forEach((row, r) => {
      [...row].forEach((bit, c) => {
        if (bit === '#') cells.push({ r, c: ci * 6 + c });
      });
    });
  });
  return { cols, rows: 7, cells };
}

function buildHeader(mode, pal) {
  const W = 1280;
  const H = 420;
  const art = makeArt(pal);
  let g = '';
  // photo: 40 x 40 rounded squares
  const PP = 7;
  const PS = 5.6;
  const PX = 64;
  const PY = 70;
  for (const cell of mosaic) {
    const fill = cell.shade < 0 ? pal.sq[0] : pal.photo[cell.shade];
    const delay = 0.03 + (cell.r + cell.c) * 0.003 + cell.rnd * 0.025;
    g += rct(PX + cell.c * PP, PY + cell.r * PP, PS, PS, fill, { rx: 1.3, cls: 'p', delay });
  }
  // name in 5x7 pixel font on a contribution-like grid
  const glyphs = pixelName(config.name);
  const NP = 13;
  const NS = 11;
  const NW = glyphs.cols * NP - 2;
  const NH = glyphs.rows * NP - 2;
  const NX = 824 - NW / 2;
  const NY = 126;
  const rndN = mulberry32(hashSeed(config.username + ':namegrid'));
  for (let r = 0; r < glyphs.rows; r++) {
    for (let c = 0; c < glyphs.cols; c++) {
      const rv = rndN();
      let lvl = 0;
      if (rv > 0.975) lvl = 3;
      else if (rv > 0.9) lvl = 2;
      else if (rv > 0.65) lvl = 1;
      const delay = 0.05 + (r + c) * 0.011 + rndN() * 0.02;
      g += rct(NX + c * NP, NY + r * NP, NS, NS, pal.sq[lvl], { rx: 2.2, cls: 'p', delay });
    }
  }
  for (const cell of glyphs.cells) {
    const delay = 0.42 + cell.c * 0.021;
    g += rct(NX + cell.c * NP, NY + cell.r * NP, NS, NS, pal.accent, { rx: 2.2, cls: 'p', delay });
  }
  g += `<g clip-path="url(#nameClip)"><g class="sw"><rect x="-150" y="${num(NY - 2)}" width="150" height="${num(NH + 4)}" fill="url(#sweepGrad)"/></g></g>`;
  // role and location
  g += art.text(824, 300, config.role, { size: 19, weight: 700, anchor: 'middle', cls: 'f', delay: 0.55 });
  g += art.text(824, 338, config.location, { size: 15, fill: pal.muted, anchor: 'middle', cls: 'f', delay: 0.65, spacing: 2 });

  const extraCss = `.sw{animation:sweep ${DUR}s ease-in-out infinite both;animation-delay:1s}
@keyframes sweep{0%{transform:translateX(0);opacity:0}1.2%{opacity:.9}11%{transform:translateX(${Math.round(NW + 300)}px);opacity:0}100%{transform:translateX(${Math.round(NW + 300)}px);opacity:0}}`;
  const defs = `<clipPath id="nameClip"><rect x="${num(NX)}" y="${NY}" width="${NW}" height="${NH}" rx="4"/></clipPath><linearGradient id="sweepGrad" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${pal.sweep}" stop-opacity="0"/><stop offset=".5" stop-color="${pal.sweep}" stop-opacity="${pal.sweepOp}"/><stop offset="1" stop-color="${pal.sweep}" stop-opacity="0"/></linearGradient>`;
  return {
    w: W,
    h: H,
    body: g,
    art,
    extraCss,
    defs,
    alt: `${config.name} - ${config.role}, ${config.location}`
  };
}

function buildAbout(mode, pal) {
  const W = 1280;
  const commits = aboutCommits(config);
  const n = commits.length;
  const art = makeArt(pal);
  const firstY = 124;
  const step = 62;
  const H = firstY + Math.max(0, n - 1) * step + 60;
  let g = '';
  g += art.text(48, 50, 'git log --graph', { size: 14, weight: 700, cls: 'f', delay: 0.05 });
  g += sampleBadge(art, pal, W, commits.some((c) => c.sample));
  const lineTop = 78;
  const lastCy = firstY + Math.max(0, n - 1) * step - 7;
  const L = Math.max(1, lastCy - lineTop);
  g += `<line x1="80" y1="${lineTop}" x2="80" y2="${num(lastCy)}" stroke="${pal.muted}" stroke-opacity=".5" stroke-width="2" stroke-linecap="round" class="draw"/>`;
  commits.forEach((c, i) => {
    const y = firstY + i * step;
    const cy = y - 7;
    const delay = 0.1 + i * 0.2;
    g += `<g class="f" style="--d:${ds(delay)}">`;
    g += rct(74, cy - 6, 12, 12, pal.accent, { rx: 3 });
    g += `<line x1="88" y1="${cy}" x2="106" y2="${cy}" stroke="${pal.muted}" stroke-opacity=".5" stroke-width="2"/>`;
    g += art.text(122, y, c.hash, { size: 11, fill: pal.muted });
    g += art.text(208, y, c.message, { size: 16, weight: 700 });
    if (i === 0) {
      const mx = 208 + c.message.length * 9.6 + 10;
      g += art.text(mx, y, '(HEAD -> main)', { size: 13, weight: 700, fill: pal.accent });
    }
    g += art.text(W - 48, y, c.date, { size: 12, fill: pal.muted, anchor: 'end' });
    g += '</g>';
  });
  const extraCss = `.draw{stroke-dasharray:${L};animation:draw ${DUR}s ease-in-out infinite both;animation-delay:.05s}
@keyframes draw{0%{stroke-dashoffset:${L};opacity:0}1%{opacity:1}8%{stroke-dashoffset:0}88%{opacity:1;stroke-dashoffset:0}93%,100%{stroke-dashoffset:${L};opacity:0}}`;
  return {
    w: W,
    h: H,
    body: g,
    art,
    extraCss,
    defs: '',
    alt: `About: git log --graph with ${n} commits: ${commits.map((c) => c.message).join(', ')}`
  };
}

function buildStack(mode, pal) {
  const W = 1280;
  const stack = (config.stack || []).slice(0, 16);
  const rows = Math.max(1, Math.ceil(stack.length / 8));
  const H = 82 + rows * 146 - 18 + 42;
  const art = makeArt(pal);
  let g = '';
  g += art.text(64, 52, 'Stack', { size: 16, weight: 700, cls: 'f', delay: 0.05 });
  g += art.text(W - 64, 52, `( ${stack.length} tools )`, { size: 11.5, fill: pal.muted, anchor: 'end', cls: 'f', delay: 0.05 });
  const x0 = 65;
  stack.forEach((tool, i) => {
    const col = i % 8;
    const row = Math.floor(i / 8);
    const x = x0 + col * 146;
    const y = 82 + row * 146;
    const cx = x + 64;
    const delay = 0.12 + i * 0.055;
    let tile = '';
    tile += rct(x, y, 128, 128, pal.sq[0], { rx: 16, extra: `stroke="${pal.border}" stroke-width="1"` });
    tile += iconMarkup(tool, cx, y + 50, 44, pal.text);
    tile += art.text(cx, y + 106, tool, { size: 11.5, fill: pal.text, anchor: 'middle' });
    g += `<g class="flip" style="--d:${ds(delay)}">${tile}</g>`;
  });
  return { w: W, h: H, body: g, art, extraCss: '', defs: '', alt: `Stack: ${stack.join(', ')}` };
}

function buildStats(mode, pal) {
  const W = 630;
  const H = 372;
  const stats = sampleMode ? SAMPLE_STATS : data.stats;
  const art = makeArt(pal);
  let g = '';
  g += art.text(32, 46, 'Stats', { size: 16, weight: 700, cls: 'f', delay: 0.05 });
  if (!sampleMode) g += art.text(W - 32, 46, 'last 365 days', { size: 11, fill: pal.muted, anchor: 'end', cls: 'f', delay: 0.05 });
  g += sampleBadge(art, pal, W, sampleMode);
  const items = [
    ['Commits', stats.commits],
    ['PRs', stats.pullRequests],
    ['Issues', stats.issues],
    ['Stars', stats.stars],
    ['Repos', stats.repos]
  ];
  const maxN = Math.max(1, ...items.map((it) => Number(it[1]) || 0));
  const base = 304;
  items.forEach(([label, raw], ti) => {
    const val = Number(raw) || 0;
    const cx = 88.6 + ti * 113.2;
    const blocks = val <= 0 ? 0 : Math.max(1, Math.round((Math.log10(val + 1) / Math.log10(maxN + 1)) * 10));
    for (let i = 0; i < blocks; i++) {
      const x = cx - 38;
      const y = base - 16 - i * 19;
      const fill = i === blocks - 1 ? pal.blockTop : pal.block;
      const delay = 0.14 + ti * 0.08 + i * 0.045;
      g += rct(x, y, 76, 16, fill, { rx: 4, cls: 'drop', delay });
    }
    const topY = base - 16 - Math.max(0, blocks - 1) * 19;
    const numY = blocks > 0 ? topY - 14 : base - 14;
    g += art.text(cx, numY, fmt(val), { size: 18, weight: 700, anchor: 'middle', cls: 'f', delay: 0.12 + ti * 0.08 + blocks * 0.045 });
    g += art.text(cx, 336, label, { size: 12, fill: pal.muted, anchor: 'middle', cls: 'f', delay: 0.16 });
  });
  return {
    w: W,
    h: H,
    body: g,
    art,
    extraCss: '',
    defs: '',
    alt: `GitHub stats${sampleMode ? ' (sample data)' : ''}: ${stats.commits} commits, ${stats.pullRequests} pull requests, ${stats.issues} issues, ${stats.stars} stars, ${stats.repos} repositories`
  };
}

function normalizePercents(langs) {
  const list = (langs || []).map((l) => ({
    name: l.name,
    color: l.color || fallbackLangColor(l.name),
    percent: Number(l.percent) || 0
  }));
  const floors = list.map((l) => Math.floor(l.percent));
  let rest = 100 - floors.reduce((s, v) => s + v, 0);
  const order = list
    .map((l, i) => ({ i, rem: l.percent - floors[i] }))
    .sort((a, b) => b.rem - a.rem);
  for (const o of order) {
    if (rest <= 0) break;
    floors[o.i]++;
    rest--;
  }
  // guard against bad sums
  if (rest > 0 && floors.length) floors[0] += rest;
  return list
    .map((l, i) => ({ ...l, squares: Math.max(0, floors[i]) }))
    .filter((l) => l.squares > 0);
}

function buildLanguages(mode, pal) {
  const W = 630;
  const H = 376;
  const rawLangs = sampleMode ? sampleLanguages(config) : data.languages || [];
  const langs = normalizePercents(rawLangs);
  const art = makeArt(pal);
  let g = '';
  g += art.text(32, 46, 'Languages', { size: 16, weight: 700, cls: 'f', delay: 0.05 });
  g += sampleBadge(art, pal, W, sampleMode);
  // 10x10 grid = 100 squares = 100%
  const cells = [];
  langs.forEach((l, li) => {
    for (let k = 0; k < l.squares && cells.length < 100; k++) cells.push({ color: l.color || fallbackLangColor(l.name), li });
  });
  while (cells.length < 100) cells.push({ color: pal.sq[0], li: -1 });
  const GX = 32;
  const GY = 84;
  const PITCH = 27;
  cells.slice(0, 100).forEach((cell, k) => {
    const col = k % 10;
    const row = Math.floor(k / 10);
    const delay = 0.12 + k * 0.0085;
    g += rct(GX + col * PITCH, GY + row * PITCH, 24, 24, cell.color, { rx: 4.5, cls: 'p', delay });
  });
  // legend
  langs.forEach((l, i) => {
    const y = 100 + i * 32;
    const color = l.color || fallbackLangColor(l.name);
    g += `<g class="f" style="--d:${ds(0.5 + i * 0.05)}">`;
    g += rct(334, y - 10, 12, 12, color, { rx: 3 });
    g += art.text(354, y, l.name, { size: 12, weight: 700 });
    g += art.text(W - 32, y, `${l.squares}%`, { size: 12, fill: pal.muted, anchor: 'end' });
    g += '</g>';
  });
  return {
    w: W,
    h: H,
    body: g,
    art,
    extraCss: '',
    defs: '',
    alt: `Languages${sampleMode ? ' (sample data)' : ''}: ${langs.map((l) => `${l.name} ${l.squares}%`).join(', ')}`
  };
}

function levelForCount(c) {
  if (!c || c <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil(Math.log2(c + 1))));
}

function buildStreak(mode, pal) {
  const W = 1280;
  const H = 384;
  const cal = sampleMode ? sampleCalendar(config.username) : data.calendar;
  const st = computeStreaks(cal);
  const total = sampleMode ? st.total : Number(cal.totalContributions ?? st.total);
  const art = makeArt(pal);
  let g = '';
  g += art.text(48, 46, 'Contributions', { size: 16, weight: 700, cls: 'f', delay: 0.05 });
  if (!sampleMode) g += art.text(W - 48, 46, 'last 12 months', { size: 11, fill: pal.muted, anchor: 'end', cls: 'f', delay: 0.05 });
  g += sampleBadge(art, pal, W, sampleMode);

  const X0 = 48;
  const Y0 = 108;
  const PITCH = 14;
  const SIZE = 11;
  const rnd = mulberry32(hashSeed(config.username + ':streak'));
  const longestSet = new Set();
  if (st.longest.len > 0 && st.longest.start) {
    let started = false;
    for (const d of st.days) {
      if (d.date === st.longest.start) started = true;
      if (started) longestSet.add(d.date);
      if (started && d.date === st.longest.end) break;
    }
  }
  const months = [];
  (cal.weeks || []).forEach((week, wi) => {
    for (const d of week) {
      const x = X0 + wi * PITCH;
      const y = Y0 + d.weekday * PITCH;
      const lvl = levelForCount(d.count);
      const delay = 0.04 + (d.weekday + wi) * 0.0055 + rnd() * 0.02;
      g += rct(x, y, SIZE, SIZE, pal.sq[lvl], { rx: 2.2, cls: 'p', delay });
      if (d.date.slice(8, 10) === '01') {
        const dd = new Date(d.date + 'T00:00:00Z');
        const m = dd.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
        months.push({ x, m });
      }
    }
  });
  for (const mo of months) {
    g += art.text(mo.x, Y0 - 12, mo.m, { size: 9.5, fill: pal.muted, cls: 'f', delay: 0.1 });
  }
  // longest streak lights up one day at a time
  const streakDays = st.days.filter((d) => longestSet.has(d.date));
  const lenL = streakDays.length;
  const stepL = Math.min(0.02, 0.58 / Math.max(1, lenL));
  streakDays.forEach((d, k) => {
    const x = X0 + d.wi * PITCH;
    const y = Y0 + d.weekday * PITCH;
    const delay = 0.5 + k * stepL;
    g += rct(x, y, SIZE, SIZE, pal.accent, { rx: 2.2, cls: 'p', delay });
  });

  const RX = 852;
  const range = (a, b) => {
    if (!a) return 'no active streak';
    if (a === b) return a;
    return `${a} -> ${b}`;
  };
  const daysLabel = (n) => `${n} day${n === 1 ? '' : 's'}`;
  g += art.text(RX, 92, 'total contributions', { size: 11, fill: pal.muted, cls: 'f', delay: 0.1 });
  g += art.text(RX, 138, fmt(total), { size: 40, weight: 700, cls: 'f', delay: 0.15 });
  g += art.text(RX, 194, 'current streak', { size: 11, fill: pal.muted, cls: 'f', delay: 0.22 });
  g += art.text(RX, 222, daysLabel(st.current.len), { size: 18, weight: 700, cls: 'f', delay: 0.26 });
  g += art.text(RX, 244, range(st.current.start, st.current.end), { size: 11, fill: pal.muted, cls: 'f', delay: 0.3 });
  g += art.text(RX, 290, 'longest streak', { size: 11, fill: pal.muted, cls: 'f', delay: 0.34 });
  g += art.text(RX, 318, daysLabel(st.longest.len), { size: 18, weight: 700, cls: 'f', delay: 0.38 });
  g += art.text(RX, 340, range(st.longest.start, st.longest.end), { size: 11, fill: pal.muted, cls: 'f', delay: 0.42 });

  return {
    w: W,
    h: H,
    body: g,
    art,
    extraCss: '',
    defs: '',
    alt: `Contribution graph${sampleMode ? ' (sample data)' : ''}: ${total} contributions, current streak ${st.current.len} days, longest streak ${st.longest.len} days`
  };
}

function buildProjectsHeading(mode, pal) {
  const W = 1280;
  const H = 112;
  const count = (config.projects || []).length;
  const art = makeArt(pal);
  let g = '';
  g += rct(48, 50, 12, 12, pal.accent, { rx: 3, cls: 'p', delay: 0.05 });
  g += art.text(74, 63, 'Projects', { size: 24, weight: 700, cls: 'f', delay: 0.1 });
  g += art.text(W - 48, 62, `selected repositories ( ${count} )`, { size: 11.5, fill: pal.muted, anchor: 'end', cls: 'f', delay: 0.1 });
  return { w: W, h: H, body: g, art, extraCss: '', defs: '', alt: 'Projects: selected repositories' };
}

function wrapText(text, maxChars, maxLines) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const lines = [];
  let i = 0;
  while (i < words.length && lines.length < maxLines) {
    let line = words[i++];
    if (line.length > maxChars) line = line.slice(0, maxChars);
    while (i < words.length && (line + ' ' + words[i]).length <= maxChars) line += ' ' + words[i++];
    lines.push(line);
  }
  if (i < words.length && lines.length) {
    let last = lines[lines.length - 1];
    if (last.length > maxChars - 2) last = last.slice(0, maxChars - 2).trimEnd();
    lines[lines.length - 1] = last + '..';
  }
  return lines;
}

function projectList() {
  const urls = (config.projects || []).slice(0, 4);
  const mainLangs = config.mainLanguages || ['C++', 'Rust', 'C#', 'C'];
  return urls.map((url, idx) => {
    const slug = String(url).replace(/\/+$/, '').split('/').pop();
    let real = null;
    if (!sampleMode) {
      real =
        (data.projects || []).find((p) => p.url === url || p.name === slug) ||
        (data.repos || []).find((r) => r.name === slug || (r.nameWithOwner || '').toLowerCase().endsWith('/' + slug.toLowerCase()));
    }
    if (real) {
      return {
        name: real.name,
        description: real.description || '',
        language: real.language || '',
        languageColor: real.languageColor || null,
        topics: Array.isArray(real.topics) ? real.topics : [],
        url,
        sample: false
      };
    }
    const s = SAMPLE_PROJECTS[slug] || {
      description: 'Sample project.',
      language: mainLangs[idx % mainLangs.length],
      topics: ['sample']
    };
    return {
      name: slug,
      description: s.description,
      language: s.language,
      languageColor: LANG_COLORS[s.language] || null,
      topics: s.topics || [],
      url,
      sample: true
    };
  });
}

function buildProjectCard(project) {
  return (mode, pal) => {
    const W = 630;
    const H = 184;
    const art = makeArt(pal);
    let g = '';
    g += rct(28, 34, 10, 10, pal.accent, { rx: 2.5, cls: 'p', delay: 0.06 });
    g += art.text(48, 45, project.name, { size: 20, weight: 700, cls: 'f', delay: 0.08 });
    g += sampleBadge(art, pal, W, project.sample);
    const lines = wrapText(project.description || 'No description', 74, 2);
    lines.forEach((line, i) => {
      g += art.text(28, 82 + i * 20, line, { size: 12.5, fill: pal.muted, cls: 'f', delay: 0.14 + i * 0.04 });
    });
    const langColor = project.languageColor || fallbackLangColor(project.language);
    g += rct(28, 148, 10, 10, langColor, { rx: 2.5, cls: 'p', delay: 0.22 });
    const langText = project.language || 'Code';
    g += art.text(46, 158, langText, { size: 12, weight: 700, cls: 'f', delay: 0.24 });
    // tags (right aligned pills)
    const tags = (project.topics || []).slice(0, 3).map((t) => (t.length > 13 ? t.slice(0, 13) + '..' : t));
    const langEnd = 46 + langText.length * 7.2 + 14;
    let avail = W - 28 - langEnd;
    const chosen = [];
    const pillW = (t) => 16 + t.length * 6.3;
    let totalW = 0;
    for (const t of tags) {
      const w = pillW(t) + (chosen.length ? 8 : 0);
      if (totalW + w > avail) break;
      chosen.push(t);
      totalW += w;
    }
    let tx = W - 28 - chosen.reduce((s, t, i) => s + pillW(t) + (i ? 8 : 0), 0);
    chosen.forEach((t, i) => {
      const w = pillW(t);
      const delay = 0.26 + i * 0.05;
      g += `<g class="f" style="--d:${ds(delay)}">`;
      g += rct(tx, 142, w, 22, pal.sq[0], { rx: 11 });
      g += art.text(tx + w / 2, 157, t, { size: 10.5, fill: pal.muted, anchor: 'middle' });
      g += '</g>';
      tx += w + 8;
    });
    return {
      w: W,
      h: H,
      body: g,
      art,
      extraCss: '',
      defs: '',
      alt: `${project.name}${project.sample ? ' (sample data)' : ''}: ${project.description || 'No description'}`
    };
  };
}

function linkSub(link) {
  const url = String(link.url || '');
  if (url.startsWith('mailto:')) return url.slice(7);
  return url.replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

function buildLinkCard(link, idx) {
  return (mode, pal) => {
    const W = 320;
    const H = 104;
    const art = makeArt(pal);
    let inner = '';
    inner += rct(24, 28, 48, 48, pal.sq[0], { rx: 12 });
    inner += iconMarkup(link.label, 48, 52, 28, pal.text, link.icon);
    inner += art.text(88, 47, link.label, { size: 16.5, weight: 700 });
    inner += art.text(88, 68, linkSub(link), { size: 10.5, fill: pal.muted });
    const g = `<g class="f" style="--d:${ds(0.08 + idx * 0.07)}">${inner}</g>`;
    return {
      w: W,
      h: H,
      body: g,
      art,
      extraCss: '',
      defs: '',
      alt: `${link.label}: ${linkSub(link)}`
    };
  };
}

function buildFooter(mode, pal) {
  const W = 1280;
  const H = 164;
  const art = makeArt(pal);
  let g = '';
  g += art.text(48, 54, 'git push origin main', { size: 18, weight: 700, cls: 'f', delay: 0.06 });
  const N = 56;
  for (let i = 0; i < N; i++) {
    const delay = 0.14 + i * 0.012;
    g += rct(48 + i * 20, 82, 15, 15, pal.accent, { rx: 3, cls: 'p', delay });
  }
  g += art.text(48, 138, 'Everything up-to-date', { size: 15, weight: 700, fill: pal.text, cls: 'f', delay: 0.95 });
  return { w: W, h: H, body: g, art, extraCss: '', defs: '', alt: 'git push origin main - Everything up-to-date' };
}

// ---------------------------------------------------------------- SVG validation
function checkXml(xml) {
  const body = xml;
  const re = /<\/?([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_:][\w:.-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  const stack = [];
  let idx = 0;
  let m;
  while ((m = re.exec(body))) {
    const between = body.slice(idx, m.index);
    if (between.includes('<') || between.includes('>')) return `unexpected markup near ${idx}`;
    idx = re.lastIndex;
    const full = m[0];
    const name = m[1];
    const selfClose = m[3];
    if (full.startsWith('</')) {
      const top = stack.pop();
      if (top !== name) return `closing </${name}> does not match <${top || 'none'}>`;
    } else if (selfClose !== '/') {
      stack.push(name);
    }
  }
  if (body.slice(idx).includes('<')) return 'malformed tag';
  if (stack.length) return `unclosed <${stack[stack.length - 1]}>`;
  return null;
}

function validateSvg(svg) {
  const errors = [];
  if (!svg.startsWith('<svg ')) errors.push('missing <svg>');
  if (!svg.trimEnd().endsWith('</svg>')) errors.push('missing </svg>');
  if (/<script/i.test(svg)) errors.push('contains <script>');
  if (/\son[a-z]+\s*=/i.test(svg)) errors.push('contains an event handler');
  if (/href\s*=\s*["']https?:/i.test(svg)) errors.push('contains an external link');
  if (/@import/i.test(svg)) errors.push('contains @import');
  if (/url\(\s*['"]?https?:/i.test(svg)) errors.push('contains an external url');
  if (!svg.includes('data:font/woff2;base64,')) errors.push('missing embedded font');
  if (!svg.includes('prefers-reduced-motion')) errors.push('missing reduced-motion rule');
  const withoutBase64 = svg.replace(/base64,[A-Za-z0-9+/=]+/g, 'base64,<DATA>');
  if (/undefined|NaN/.test(withoutBase64)) errors.push('contains undefined or NaN');
  const xe = checkXml(svg);
  if (xe) errors.push('XML: ' + xe);
  return errors;
}

// ---------------------------------------------------------------- build all cards
const cards = [];
const errors = [];
let totalBytes = 0;

async function emit(id, widthAttr, href, builder) {
  let meta = null;
  for (const mode of ['light', 'dark']) {
    const pal = PAL[mode];
    const c = builder(mode, pal);
    const svg = await finalizeSvg(c.w, c.h, pal, c.body, c.art.chars, c.extraCss || '', c.defs || '', c.alt);
    const file = `profile/cards/${id}-${mode}.svg`;
    await fs.writeFile(path.join(ROOT, file), svg);
    totalBytes += Buffer.byteLength(svg);
    const errs = validateSvg(svg);
    if (errs.length) errors.push({ id: `${id}-${mode}-svg`, errs });
    try {
      await sharp(Buffer.from(svg)).png().toBuffer();
    } catch (e) {
      errors.push({ id: `${id}-${mode}-png`, errs: [`rasterize failed: ${e.message}`] });
    }
    if (!meta) meta = { w: c.w, h: c.h, alt: c.alt };
  }
  const card = {
    id,
    width: widthAttr,
    light: `profile/cards/${id}-light.svg`,
    dark: `profile/cards/${id}-dark.svg`,
    alt: meta.alt,
    href: href || null,
    w: meta.w,
    h: meta.h
  };
  cards.push(card);
  return card;
}

await fs.mkdir(CARDS_DIR, { recursive: true });
// remove stale svg cards
for (const f of await fs.readdir(CARDS_DIR)) {
  if (f.endsWith('.svg')) await fs.unlink(path.join(CARDS_DIR, f));
}

const rows = [];
const pushRow = (type, width, list) => rows.push({ type, width, cards: list });

const headerCard = await emit('header', '100%', null, buildHeader);
pushRow('full', '100%', [headerCard]);

const aboutCard = await emit('about', '100%', null, buildAbout);
pushRow('full', '100%', [aboutCard]);

const stackCard = await emit('stack', '100%', null, buildStack);
pushRow('full', '100%', [stackCard]);

const statsCard = await emit('stats', '49%', null, buildStats);
const languagesCard = await emit('languages', '49%', null, buildLanguages);
pushRow('pair', '49%', [statsCard, languagesCard]);

const streakCard = await emit('streak', '100%', null, buildStreak);
pushRow('full', '100%', [streakCard]);

const projectsHeading = await emit('projects-heading', '100%', null, buildProjectsHeading);
pushRow('full', '100%', [projectsHeading]);

const projects = projectList();
const projectCards = [];
for (const project of projects) {
  const id = 'project-' + project.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const card = await emit(id, '49%', project.url, buildProjectCard(project));
  projectCards.push(card);
}
for (let i = 0; i < projectCards.length; i += 2) {
  pushRow('pair', '49%', projectCards.slice(i, i + 2));
}

const links = (config.links || []).slice(0, 4);
const linkCards = [];
for (let i = 0; i < links.length; i++) {
  const link = links[i];
  const id = 'link-' + String(link.icon || link.label).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const card = await emit(id, '23%', link.url, buildLinkCard(link, i));
  linkCards.push(card);
}
if (linkCards.length) pushRow('links', '23%', linkCards);

const footerCard = await emit('footer', '100%', null, buildFooter);
pushRow('full', '100%', [footerCard]);

// ---------------------------------------------------------------- README.md
function pictureBlock(card, width) {
  return [
    '<picture>',
    `  <source media="(prefers-color-scheme: dark)" srcset="${card.dark}">`,
    `  <source media="(prefers-color-scheme: light)" srcset="${card.light}">`,
    `  <img alt="${escAttr(card.alt)}" src="${card.light}" width="${width}">`,
    '</picture>'
  ].join('\n');
}

let readme = '<div align="center">\n\n';
for (const row of rows) {
  readme += '<p align="center">\n';
  const parts = row.cards.map((card) => {
    const pic = pictureBlock(card, card.width);
    return card.href ? `<a href="${escAttr(card.href)}">${pic}</a>` : pic;
  });
  readme += parts.join('\n') + '\n</p>\n\n';
}
readme += '</div>\n';
await fs.writeFile(path.join(ROOT, 'README.md'), readme);

// ---------------------------------------------------------------- preview.html
function previewPanel(mode, label, bg, fg) {
  let body = '';
  for (const row of rows) {
    body += '<p class="row">';
    for (const card of row.cards) {
      const src = mode === 'dark' ? card.dark : card.light;
      const img = `<img alt="${escAttr(card.alt)}" src="${src}" width="${card.width}">`;
      body += card.href ? `<a href="${escAttr(card.href)}" target="_blank" rel="noopener">${img}</a>` : img;
    }
    body += '</p>\n';
  }
  return `<section class="panel" style="background:${bg};color:${fg}">
  <div class="panel-head"><span class="dot"></span><strong>${label}</strong> <span class="muted">880 px GitHub README width</span></div>
  <div class="readme">
${body}  </div>
</section>`;
}

const preview = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Profile cards preview - light and dark</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; background: #e9e5e0; }
  header.top { padding: 18px 24px; background: #1f1a1a; color: #fbf3ec; display: flex; gap: 16px; align-items: baseline; flex-wrap: wrap; }
  header.top h1 { font-size: 16px; margin: 0; }
  header.top span { font-size: 12px; opacity: .75; }
  .panels { display: flex; gap: 24px; padding: 24px; flex-wrap: wrap; justify-content: center; align-items: flex-start; }
  .panel { border-radius: 14px; padding: 20px 24px 28px; box-shadow: 0 8px 30px rgba(0,0,0,.18); max-width: 100%; }
  .panel-head { display: flex; align-items: center; gap: 10px; font-size: 13px; margin-bottom: 14px; }
  .panel-head .dot { width: 10px; height: 10px; border-radius: 3px; background: #E1141A; display: inline-block; }
  .panel-head .muted { opacity: .65; font-size: 12px; }
  .readme { width: 880px; max-width: 100%; }
  .row { margin: 0 0 8px; text-align: center; line-height: 0; }
  .row img { display: inline-block; vertical-align: middle; border: 0; }
  .row a { text-decoration: none; }
  @media (max-width: 980px) { .panels { padding: 12px; } .panel { padding: 12px; } }
</style>
</head>
<body>
<header class="top">
  <h1>i-Portfolio cards - local preview</h1>
  <span>Both themes at GitHub's README width (880 px). Images loop every ${DUR}s; links open in a new tab.</span>
</header>
<div class="panels">
${previewPanel('light', 'Light', '#ffffff', '#1f2328')}
${previewPanel('dark', 'Dark', '#0d1117', '#e6edf3')}
</div>
</body>
</html>
`;
await fs.writeFile(path.join(HERE, 'preview.html'), preview);

// ---------------------------------------------------------------- report
const svgCount = cards.length * 2;
if (errors.length) {
  console.error(`SVG validation failed for ${errors.length} file(s):`);
  for (const e of errors) console.error(`  ${e.id}: ${e.errs.join('; ')}`);
  process.exit(1);
}
console.log(`Data: ${sampleMode ? 'SAMPLE (profile/data/github.json not found)' : 'profile/data/github.json'}`);
console.log(`Cards: ${svgCount} SVG files in profile/cards/ (${cards.length} cards x light/dark), ${(totalBytes / 1024).toFixed(0)} KB total`);
console.log(`SVG validation: ${svgCount}/${svgCount} valid (XML, no scripts/links, embedded font, reduced-motion, rasterized with sharp)`);
console.log('Wrote README.md and profile/preview.html');

// Renders the Mistreed app icon (reeds in mist) to build/icon.png and src/renderer/assets/icon.png.
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

function reed({ x, top, tx, ty, bend, lean, len, color, plume, w = 13 }) {
  const cx = x + bend, cy = (top + ty) / 2;
  const ang = Math.atan2(ty - cy, tx - cx);
  const mx = tx + Math.cos(ang) * len * 0.6, my = ty + Math.sin(ang) * len * 0.6;
  const ex = tx + Math.cos(ang + lean) * len, ey = ty + Math.sin(ang + lean) * len;
  const at = (t) => {
    const u = 1 - t;
    return [u * u * tx + 2 * u * t * mx + t * t * ex, u * u * ty + 2 * u * t * my + t * t * ey,
      Math.atan2(2 * u * (my - ty) + 2 * t * (ey - my), 2 * u * (mx - tx) + 2 * t * (ex - mx))];
  };
  const f = (v) => v.toFixed(1);
  const stem = `<path d="M${x} ${top} Q${cx} ${cy} ${tx} ${ty} Q${mx} ${my} ${ex} ${ey}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round"/>`;
  let fluff = '';
  const n = 70;
  for (let i = 0; i < n; i++) {
    const t = 0.04 + (i / (n - 1)) * 0.92;
    const [px, py, dir] = at(t);
    const spread = Math.pow(Math.sin(Math.PI * (t * 0.92 + 0.06)), 0.8) * len * 0.34 + 12;
    for (const s of [-1, 1]) {
      const a = dir + s * (0.22 + rnd() * 0.32);
      const l = spread * (0.7 + rnd() * 0.5);
      const qx = px + Math.cos(a) * l, qy = py + Math.sin(a) * l + l * 0.12;
      const kx = px + Math.cos(a + s * 0.35) * l * 0.55, ky = py + Math.sin(a + s * 0.35) * l * 0.55;
      fluff += `<path d="M${f(px)} ${f(py)} Q${f(kx)} ${f(ky)} ${f(qx)} ${f(qy)}" stroke="${plume}" stroke-width="${f(3.5 + rnd() * 4)}" stroke-linecap="round" fill="none" opacity="${(0.75 + rnd() * 0.25).toFixed(2)}"/>`;
    }
  }
  // Solid body so the plume still reads at small sizes.
  const left = [], right = [];
  for (let i = 0; i <= 16; i++) {
    const t = 0.08 + (i / 16) * 0.8;
    const [px, py, dir] = at(t);
    const r = Math.sin(Math.PI * (i / 16)) * len * 0.075;
    left.push(`${f(px - Math.sin(dir) * r)} ${f(py + Math.cos(dir) * r)}`);
    right.unshift(`${f(px + Math.sin(dir) * r)} ${f(py - Math.cos(dir) * r)}`);
  }
  const core = `<path d="M${left.join('L')}L${right.join('L')}Z" fill="${plume}"/>`;
  return stem + core + fluff;
}

function leaf(x, y, ex, ey, cx, cy, width, color) {
  return `<path d="M${x - width / 2} ${y} Q${cx - width} ${cy} ${ex} ${ey} Q${cx + width * 0.6} ${cy + width} ${x + width / 2} ${y}Z" fill="${color}"/>`;
}

const back = '#ffc48f', backP = '#ffd9b5', front = '#ffffff', frontP = '#ffffff', warm = '#fff1e2';

// A beamed pair of eighth notes, drawn around (0, 0) in a 120x120 box.
const note = `
<g fill="#f26a0f">
  <ellipse cx="-30" cy="34" rx="19" ry="14.5" transform="rotate(-22 -30 34)"/>
  <ellipse cx="30" cy="24" rx="19" ry="14.5" transform="rotate(-22 30 24)"/>
  <rect x="-22" y="-34" width="10" height="66" rx="2"/>
  <rect x="38" y="-46" width="10" height="68" rx="2"/>
  <path d="M-22 -38 L48 -52 L48 -32 L-22 -18Z" stroke="#f26a0f" stroke-width="4" stroke-linejoin="round"/>
</g>`;

const art = `
<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#f26a0f"/><stop offset="0.55" stop-color="#ff8a2a"/><stop offset="1" stop-color="#ffb36b"/>
  </linearGradient>
  <linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#ffb36b" stop-opacity="0"/><stop offset="0.25" stop-color="#fb8a32"/><stop offset="1" stop-color="#e25e0c"/>
  </linearGradient>
  <radialGradient id="moon"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#fff6ec"/></radialGradient>
  <radialGradient id="glow"><stop offset="0" stop-color="#ffffff" stop-opacity="0.5"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>
  <filter id="mist" x="-30%" y="-100%" width="160%" height="300%"><feGaussianBlur stdDeviation="26"/></filter>
  <filter id="soft"><feGaussianBlur stdDeviation="2.2"/></filter>
  <filter id="badge" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="8" stdDeviation="12" flood-color="#b84300" flood-opacity="0.3"/></filter>
  <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="12" stdDeviation="14" flood-color="#000" flood-opacity="0.28"/></filter>
  <clipPath id="clip"><rect x="100" y="100" width="824" height="824" rx="186"/></clipPath>
</defs>
<rect x="100" y="100" width="824" height="824" rx="186" fill="url(#sky)" filter="url(#shadow)"/>
<g clip-path="url(#clip)">
  <circle cx="700" cy="320" r="240" fill="url(#glow)"/>
  <ellipse cx="512" cy="700" rx="560" ry="90" fill="#fff3e6" opacity="0.6" filter="url(#mist)"/>
  <rect x="100" y="700" width="824" height="240" fill="url(#water)"/>
  <g stroke="#ffffff" stroke-linecap="round" opacity="0.75">
    <path d="M640 760h130" stroke-width="10"/><path d="M670 795h80" stroke-width="8"/><path d="M688 826h44" stroke-width="6"/>
  </g>
  <g stroke="#ffffff" stroke-linecap="round" opacity="0.4">
    <path d="M150 800h120" stroke-width="7"/><path d="M760 860h110" stroke-width="7"/>
  </g>
  <g filter="url(#soft)" opacity="0.9">
    ${reed({ x: 260, top: 960, tx: 215, ty: 480, bend: -30, lean: 0.35, len: 180, color: back, plume: backP, w: 10 })}
    ${reed({ x: 520, top: 960, tx: 560, ty: 600, bend: 10, lean: 0.4, len: 150, color: back, plume: backP, w: 10 })}
  </g>
  ${leaf(340, 960, 170, 610, 220, 760, 34, '#ffd2a8')}
  ${leaf(430, 960, 620, 660, 510, 790, 32, '#ffd2a8')}
  ${reed({ x: 360, top: 960, tx: 320, ty: 390, bend: -40, lean: 0.4, len: 230, color: front, plume: frontP, w: 15 })}
  ${reed({ x: 440, top: 960, tx: 460, ty: 480, bend: 15, lean: 0.35, len: 190, color: warm, plume: warm, w: 13 })}
  ${leaf(390, 960, 270, 700, 320, 820, 26, front)}
  ${leaf(460, 960, 560, 730, 500, 840, 22, warm)}
  <g filter="url(#badge)">
    <circle cx="700" cy="320" r="118" fill="url(#moon)"/>
  </g>
  <g transform="translate(698 324) scale(1.12)">${note}</g>
  <ellipse cx="512" cy="900" rx="560" ry="80" fill="#fff4e8" opacity="0.65" filter="url(#mist)"/>
  <ellipse cx="300" cy="690" rx="320" ry="34" fill="#ffffff" opacity="0.45" filter="url(#mist)"/>
  <rect x="101.5" y="101.5" width="821" height="821" rx="185" fill="none" stroke="#fff" stroke-opacity="0.3" stroke-width="3"/>
</g>`;

const svg = (viewBox) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="100%" height="100%">${art}</svg>`;

async function render(viewBox, size, out) {
  const win = new BrowserWindow({ width: size, height: size, show: false, transparent: true, frame: false, useContentSize: true, webPreferences: { offscreen: true } });
  const html = `<html><body style="margin:0;background:transparent;width:${size}px;height:${size}px;overflow:hidden">${svg(viewBox)}</body></html>`;
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 400));
  const img = (await win.webContents.capturePage()).resize({ width: size, height: size, quality: 'best' });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (size === 1024 && img.toBitmap()[3] !== 0) throw new Error('icon background is not transparent');
  fs.writeFileSync(out, img.toPNG());
  win.destroy();
}

app.dock?.hide();
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  await render('0 0 1024 1024', 1024, 'build/icon.png');
  await render('100 100 824 824', 256, 'src/renderer/assets/icon.png');
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });

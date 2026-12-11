// Draws a step's screenshot with its blur boxes and click highlight baked in,
// and builds the HTML used for exports and the print/PDF view.

const HL_COLOR = '#C9A227'; // gold, same as the dashboard

const imageCache = new Map();
function loadImage(src) {
  if (imageCache.has(src)) return imageCache.get(src);
  const p = new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
  if (imageCache.size > 40) imageCache.clear();
  imageCache.set(src, p);
  return p;
}

// Pixelate a region in place. Blocks are large enough that text inside
// cannot be read or recovered from the exported image.
function pixelate(ctx, x, y, w, h) {
  x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
  if (w < 2 || h < 2) return;
  const block = Math.max(12, Math.round(Math.min(w, h) / 3));
  const sw = Math.max(1, Math.ceil(w / block));
  const sh = Math.max(1, Math.ceil(h / block));
  const small = document.createElement('canvas');
  small.width = sw; small.height = sh;
  const sctx = small.getContext('2d');
  sctx.drawImage(ctx.canvas, x, y, w, h, 0, 0, sw, sh);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(small, 0, 0, sw, sh, x, y, w, h);
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r, newPath = true) {
  if (newPath) ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// The part of the screenshot shown when a step is zoomed in: an area around
// the highlight (or the drawn zoom box), in fractions of the image.
function zoomBox(step, W, H) {
  if (!step.zoom) return null;
  if (step.zoomBox) return step.zoomBox;
  const hl = step.hl;
  if (!hl) return null;
  // Same fraction of width and height keeps the screen's shape.
  const w = Math.min(1, Math.max(0.45, hl.w * 2.4, hl.h * 2.4));
  const h = w;
  let x = hl.x + hl.w / 2 - w / 2, y = hl.y + hl.h / 2 - h / 2;
  x = Math.max(0, Math.min(1 - w, x)); y = Math.max(0, Math.min(1 - h, y));
  return { x, y, w, h };
}

// opts.draft: an extra box being drawn right now ({x,y,w,h,mode}) for live preview.
// opts.crop: cut the picture down to the zoom area (exports).
// opts.showZoom: draw a dashed outline of the zoom area (editor).
async function renderStep(step, canvas, opts = {}) {
  const img = await loadImage(step.image);
  canvas = canvas || document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const W = canvas.width, H = canvas.height;

  const blurs = [...(step.blurs || [])];
  if (opts.draft && opts.draft.mode === 'blur') blurs.push(opts.draft);
  for (const b of blurs) pixelate(ctx, b.x * W, b.y * H, b.w * W, b.h * H);

  let hl = opts.noHighlight ? null : step.hl;
  if (opts.draft && opts.draft.mode === 'highlight') hl = opts.draft;
  if (hl) drawHighlight(ctx, hl, step.hlStyle || {}, W, H, !!opts.handles);
  let z = zoomBox(step, W, H);
  if (opts.draft && opts.draft.mode === 'zoom') z = opts.draft;
  if (z && (opts.showZoom || (opts.draft && opts.draft.mode === 'zoom'))) {
    ctx.save();
    ctx.setLineDash([14 * (W / 1280), 10 * (W / 1280)]);
    ctx.lineWidth = Math.max(3, 4 * (W / 1280));
    ctx.strokeStyle = '#1E7B45';
    ctx.strokeRect(z.x * W, z.y * H, z.w * W, z.h * H);
    ctx.restore();
  }
  if (z && opts.crop && !(opts.draft && opts.draft.mode === 'zoom')) {
    const full = document.createElement('canvas');
    full.width = W; full.height = H;
    full.getContext('2d').drawImage(canvas, 0, 0);
    const cw = Math.round(z.w * W), ch = Math.round(z.h * H);
    canvas.width = cw; canvas.height = ch;
    canvas.getContext('2d').drawImage(full, Math.round(z.x * W), Math.round(z.y * H), cw, ch, 0, 0, cw, ch);
  }
  return canvas;
}

// The box that points at what was clicked. style: { color, width: 'thin' |
// 'medium' | 'thick', shape: 'box' | 'oval', dim: true | false }.
// dim grays out everything outside the box; it is off unless the user turns it on.
const HL_WIDTHS = { thin: 0.55, medium: 1, thick: 1.7 };
function drawHighlight(ctx, hl, style, W, H, handles) {
  const x = hl.x * W, y = hl.y * H, w = hl.w * W, h = hl.h * H;
  const scale = W / 1280;
  const k = HL_WIDTHS[style.width] || 1;
  const color = style.color || HL_COLOR;
  const shape = () => {
    ctx.beginPath();
    if (style.shape === 'oval') ctx.ellipse(x + w / 2, y + h / 2, w / 2 + 4 * scale, h / 2 + 4 * scale, 0, 0, Math.PI * 2);
    else roundRect(ctx, x, y, w, h, 6 * scale, false);
  };
  ctx.save();
  // Optional gray-out: fill the whole picture, minus the box, with a see-through gray.
  if (style.dim) {
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    if (style.shape === 'oval') ctx.ellipse(x + w / 2, y + h / 2, w / 2 + 4 * scale, h / 2 + 4 * scale, 0, 0, Math.PI * 2);
    else roundRect(ctx, x, y, w, h, 6 * scale, false);
    ctx.fillStyle = 'rgba(15,23,42,0.35)';
    ctx.fill('evenodd');
  }
  // A thin dark edge under the color keeps the box visible on light and dark pages.
  shape();
  ctx.lineWidth = Math.max(4, 7 * scale * k);
  ctx.strokeStyle = 'rgba(17,17,17,0.85)';
  ctx.stroke();
  shape();
  ctx.lineWidth = Math.max(2, 4 * scale * k);
  ctx.strokeStyle = color;
  ctx.stroke();
  // Editor only: small squares on the corners and sides to drag.
  if (handles) {
    const s = Math.max(8, 10 * scale);
    for (const [hx, hy] of highlightHandles(hl)) {
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#111'; ctx.lineWidth = Math.max(1.5, 2 * scale);
      ctx.fillRect(hx * W - s / 2, hy * H - s / 2, s, s);
      ctx.strokeRect(hx * W - s / 2, hy * H - s / 2, s, s);
    }
  }
  ctx.restore();
}
// Handle positions (fractions), in the order nw, n, ne, e, se, s, sw, w.
function highlightHandles(hl) {
  const { x, y, w, h } = hl;
  return [[x, y], [x + w / 2, y], [x + w, y], [x + w, y + h / 2], [x + w, y + h], [x + w / 2, y + h], [x, y + h], [x, y + h / 2]];
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Turns **bold** into <b> after escaping, so step text can emphasize a button name.
function formatText(s) {
  return escapeHtml(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
}

const GUIDE_CSS = `
  :root { --dark: #111111; --gold: #C9A227; --blush: #F8E8EE; --muted: #6B6B6B; --line: #E6E1DA; --bg: #FAF8F5; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--dark); font: 16px/1.55 -apple-system, 'Inter', 'Segoe UI', Roboto, sans-serif; }
  .top { background: var(--dark); color: #fff; border-bottom: 5px solid var(--trail, var(--gold)); }
  .top-in { max-width: 920px; margin: 0 auto; padding: 34px 20px 28px; }
  .kicker { color: var(--gold); font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: .1em; display: flex; align-items: center; gap: 8px; }
  .kicker .logo { flex: none; border-radius: 5px; box-shadow: 0 0 0 1px rgba(255,255,255,.15); }
  h1 { font-family: 'Playfair Display', Georgia, serif; font-size: 32px; line-height: 1.2; margin: 6px 0 8px; }
  .meta { color: #BDBDBD; font-size: 14px; }
  .toolbar { margin-top: 18px; }
  .toolbar button { background: var(--gold); color: var(--dark); border: 0; border-radius: 8px; padding: 9px 16px; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
  main { max-width: 920px; margin: 0 auto; padding: 28px 20px 60px; }
  .intro { background: var(--blush); border-radius: 10px; padding: 14px 18px; margin: 0 0 24px; }
  ol { list-style: none; padding: 0; margin: 0; counter-reset: step; }
  li.note { background: var(--blush); border-color: #EBCBD7; }
  .tip { border-radius: 8px; padding: 10px 14px; margin: 0 0 14px; font-size: 15px; background: #FFF8E1; border-left: 4px solid var(--gold); }
  .tip.warn { background: #FDECEA; border-left-color: #B3261E; }
  .tip b.lab { display: block; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; margin-bottom: 2px; }
  li { background: #fff; border: 1px solid var(--line); border-radius: 12px; padding: 20px 22px 22px; margin-bottom: 22px; counter-increment: step; break-inside: avoid; }
  .text { display: flex; gap: 14px; align-items: flex-start; font-size: 17px; margin-bottom: 14px; }
  .text::before { content: counter(step); flex: none; width: 30px; height: 30px; border-radius: 50%; background: var(--dark); color: var(--gold); font-weight: 700; font-size: 15px; display: grid; place-items: center; }
  .text span { padding-top: 2px; }
  .url { display: block; color: var(--muted); font-size: 13px; margin: -8px 0 12px 44px; word-break: break-all; }
  img { display: block; width: 100%; border-radius: 8px; border: 1px solid var(--line); }
  footer { color: var(--muted); font-size: 12px; text-align: center; margin-top: 30px; }
  @media print {
    /* Keep the title and step 1 together on page 1, and size screenshots so
       every step fits on a page (about two per page) with no blank pages. */
    @page { size: auto; margin: 0.5in; }
    body { background: #fff; }
    .top { background: #fff; color: var(--dark); border-bottom: 3px solid var(--trail, var(--gold)); break-after: avoid; }
    .top-in { max-width: none; padding: 0 0 10px; }
    h1 { font-size: 24px; margin: 2px 0 4px; }
    .meta { color: var(--muted); font-size: 12px; }
    .toolbar { display: none; }
    main { max-width: none; padding: 14px 0 0; }
    .intro { padding: 8px 12px; margin-bottom: 12px; font-size: 14px; }
    li { padding: 10px 12px 12px; margin-bottom: 14px; }
    .text { font-size: 15px; margin-bottom: 8px; }
    .text::before { width: 26px; height: 26px; font-size: 13px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .url { margin: -4px 0 8px 40px; font-size: 11px; }
    img { width: auto; max-width: 100%; max-height: 3.5in; margin: 0 auto; }
    footer { margin-top: 10px; }
    .tip, li.note { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .tip { padding: 6px 10px; margin-bottom: 8px; font-size: 13px; }
  }
`;

// StepTrail logo for exported guides, inline so the file needs nothing else (0.19).
const GUIDE_LOGO = '<svg class="logo" viewBox="0 0 128 128" width="22" height="22" aria-hidden="true"><rect width="128" height="128" rx="28" fill="#111"/><rect x="22" y="26" width="64" height="46" rx="9" fill="none" stroke="#C9A227" stroke-width="7"/><path d="M66 56 L66 104 L78 92 L87 110 L96 106 L87 88 L104 88 Z" fill="#fff" stroke="#111" stroke-width="4" stroke-linejoin="round"/></svg>';
// The guide's trail name and color for the cover, or null when it has none.
async function trailInfo(guide) {
  const t = guide.trailId && (await WM.getTrails()).find((x) => x.id === guide.trailId);
  return t ? { name: t.name, color: t.color || '#C9A227' } : null;
}

// imageUrls[i] is the baked image for guide.steps[i].
// trail (optional): { name, color } shown on the cover with a matching stripe.
function buildGuideBody(guide, imageUrls, { withPrintButton = false, trail = null } = {}) {
  const date = new Date(guide.updatedAt || guide.createdAt || Date.now()).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  const steps = guide.steps.map((s, i) => `
    <li${s.kind === 'note' ? ' class="note"' : ''}>
      <div class="text"><span>${formatText(s.text)}</span></div>
      ${s.tip && s.tip.text ? `<div class="tip${s.tip.kind === 'warn' ? ' warn' : ''}"><b class="lab">${s.tip.kind === 'warn' ? 'Watch out' : 'Tip'}</b>${formatText(s.tip.text)}</div>` : ''}
      ${s.kind === 'start' && s.url ? `<a class="url" href="${escapeHtml(s.url)}">${escapeHtml(s.url)}</a>` : ''}
      ${imageUrls[i] ? `<img src="${imageUrls[i]}" alt="Screenshot for step ${i + 1}">` : ''}
    </li>`).join('');
  return `
  <div class="top"${trail ? ` style="--trail:${escapeHtml(trail.color)}"` : ''}><div class="top-in">
    <div class="kicker">${GUIDE_LOGO}<span>${trail ? escapeHtml(trail.name) + ' \u00B7 ' : ''}Step-by-step guide</span></div>
    <h1>${escapeHtml(guide.title)}</h1>
    <div class="meta">${guide.steps.length} steps · Updated ${escapeHtml(date)}</div>
    ${withPrintButton ? `<div class="toolbar"><button onclick="window.print()">Print or save as PDF</button></div>` : ''}
  </div></div>
  <main>
    ${guide.intro ? `<p class="intro">${formatText(guide.intro)}</p>` : ''}
    <ol>${steps}</ol>
    <footer>Made with StepTrail</footer>
  </main>`;
}

function buildGuideHTML(guide, imageUrls, trail = null) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(guide.title)}</title>
<style>${GUIDE_CSS}</style>
</head>
<body>${buildGuideBody(guide, imageUrls, { withPrintButton: true, trail })}</body>
</html>`;
}

// Makes blurs permanent in the saved screenshots too (not just in exports):
// the original pixels under each blur are overwritten and can't be undone.
// Returns true if anything changed.
async function lockBlurs(guide) {
  let changed = false;
  for (const s of guide.steps) {
    if (!s.image || !s.blurs || !s.blurs.length) continue;
    const c = await renderStep(s, null, { noHighlight: true });
    s.image = c.toDataURL('image/jpeg', 0.9);
    s.lockedBlurs = (s.lockedBlurs || 0) + s.blurs.length;
    s.blurs = [];
    changed = true;
  }
  return changed;
}

async function bakeAll(guide) {
  const urls = [];
  for (const s of guide.steps) {
    if (!s.image) { urls.push(null); continue; }
    const c = await renderStep(s, null, { crop: true });
    urls.push(c.toDataURL('image/jpeg', 0.88));
  }
  return urls;
}

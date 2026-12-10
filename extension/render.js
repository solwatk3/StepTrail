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

// opts.draft: an extra box being drawn right now ({x,y,w,h,mode}) for live preview.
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
  if (hl) {
    const x = hl.x * W, y = hl.y * H, w = hl.w * W, h = hl.h * H;
    const scale = W / 1280;
    // Dim everything except the highlighted target.
    ctx.save();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    roundRect(ctx, x, y, w, h, 6 * scale, false);
    ctx.fill('evenodd');
    // Dark outer line, then gold, so the box shows on light and dark pages.
    roundRect(ctx, x, y, w, h, 6 * scale);
    ctx.lineWidth = Math.max(6, 7 * scale);
    ctx.strokeStyle = '#111111';
    ctx.stroke();
    ctx.lineWidth = Math.max(3, 4 * scale);
    ctx.strokeStyle = HL_COLOR;
    ctx.stroke();
    ctx.restore();
  }
  return canvas;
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
  .top { background: var(--dark); color: #fff; }
  .top-in { max-width: 920px; margin: 0 auto; padding: 34px 20px 28px; }
  .kicker { color: var(--gold); font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: .1em; }
  h1 { font-family: 'Playfair Display', Georgia, serif; font-size: 32px; line-height: 1.2; margin: 6px 0 8px; }
  .meta { color: #BDBDBD; font-size: 14px; }
  .toolbar { margin-top: 18px; }
  .toolbar button { background: var(--gold); color: var(--dark); border: 0; border-radius: 8px; padding: 9px 16px; font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
  main { max-width: 920px; margin: 0 auto; padding: 28px 20px 60px; }
  .intro { background: var(--blush); border-radius: 10px; padding: 14px 18px; margin: 0 0 24px; }
  ol { list-style: none; padding: 0; margin: 0; counter-reset: step; }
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
    .top { background: #fff; color: var(--dark); border-bottom: 3px solid var(--gold); break-after: avoid; }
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
  }
`;

// imageUrls[i] is the baked image for guide.steps[i].
function buildGuideBody(guide, imageUrls, { withPrintButton = false } = {}) {
  const date = new Date(guide.updatedAt || guide.createdAt || Date.now()).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  const steps = guide.steps.map((s, i) => `
    <li>
      <div class="text"><span>${formatText(s.text)}</span></div>
      ${s.kind === 'start' && s.url ? `<a class="url" href="${escapeHtml(s.url)}">${escapeHtml(s.url)}</a>` : ''}
      ${imageUrls[i] ? `<img src="${imageUrls[i]}" alt="Screenshot for step ${i + 1}">` : ''}
    </li>`).join('');
  return `
  <div class="top"><div class="top-in">
    <div class="kicker">Step-by-step guide</div>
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

function buildGuideHTML(guide, imageUrls) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(guide.title)}</title>
<style>${GUIDE_CSS}</style>
</head>
<body>${buildGuideBody(guide, imageUrls, { withPrintButton: true })}</body>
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
    const c = await renderStep(s);
    urls.push(c.toDataURL('image/jpeg', 0.88));
  }
  return urls;
}

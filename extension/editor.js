// StepTrail dashboard: Guides list, Editor and How to tabs.
const $ = (id) => document.getElementById(id);
let guide = null;     // guide open in the Editor tab
let saveTimer = null;

// ---------- Small helpers ----------
function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}
function button(label, onclick, cls) {
  return el('button', { textContent: label, onclick, className: cls || '' });
}
function showMsg(text, kind = 'ok') {
  $('msg-text').textContent = text;
  $('msg').className = kind;
}
$('msg-x').onclick = () => { $('msg').className = ''; };

function ago(ts) {
  if (!ts) return '';
  const mins = Math.round((Date.now() - ts) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  const days = Math.round(hrs / 24);
  if (days < 8) return `${days} day${days > 1 ? 's' : ''} ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
function safeFileName(s) {
  return (s || 'walkthrough').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'walkthrough';
}
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => { await WM.saveGuide(guide); saveTimer = null; }, 400);
}
async function flushSave() {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  await WM.saveGuide(guide);
  saveTimer = null;
}

// ---------- Tabs ----------
function showTab(name) {
  document.querySelectorAll('nav .tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.id === 'tab-' + name));
}
document.querySelectorAll('nav .tabs button').forEach((b) => {
  b.onclick = () => {
    if (b.dataset.tab === 'editor' && guide) location.hash = guide.id;
    else if (b.dataset.tab === 'guides') location.hash = '';
    else showTab(b.dataset.tab);
  };
});

// ---------- Settings ----------
async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return settings || { deleteAfterExport: false };
}
$('set-delete-after').onchange = async (e) => {
  const settings = await getSettings();
  settings.deleteAfterExport = e.target.checked;
  await chrome.storage.local.set({ settings });
  showMsg(e.target.checked ? 'Guides will be deleted from this browser after you export them.' : 'Guides will stay in this browser after you export them.', 'info');
};
getSettings().then((s) => { $('set-delete-after').checked = !!s.deleteAfterExport; });

// Before any export, blurs are written into the saved screenshots for good.
async function lockBeforeExport(g) {
  if (await lockBlurs(g)) {
    await WM.saveGuide(g);
    if (guide && guide.id === g.id) { guide = g; renderSteps(); }
  }
}

// ---------- Export (used by the table and the editor) ----------
async function exportHtml(g, btn) {
  const label = btn && btn.textContent;
  if (btn) { btn.disabled = true; btn.textContent = 'Preparing…'; }
  try {
    await lockBeforeExport(g);
    const html = buildGuideHTML(g, await bakeAll(g));
    const a = el('a', { href: URL.createObjectURL(new Blob([html], { type: 'text/html' })), download: safeFileName(g.title) + '.html' });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    if ((await getSettings()).deleteAfterExport) {
      await WM.deleteGuide(g.id);
      showMsg(`Downloaded "${g.title}" and deleted it from this browser. The file you downloaded is now the only copy.`);
      if (guide && guide.id === g.id) location.hash = '';
    } else {
      showMsg(`Downloaded "${g.title}". Attach the file to an email, or use Save as PDF to share it as a link.`);
    }
  } catch (err) {
    showMsg('Could not export: ' + err.message, 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = label; }
  }
}
async function exportPdf(g) {
  await lockBeforeExport(g);
  const del = (await getSettings()).deleteAfterExport;
  chrome.tabs.create({ url: chrome.runtime.getURL('print.html') + (del ? '?del' : '') + '#' + g.id });
  if (del) {
    showMsg(`"${g.title}" opened for saving as PDF and was deleted from this browser. Save the PDF before closing that tab.`, 'info');
    if (guide && guide.id === g.id) location.hash = '';
  }
}
async function removeGuide(id, title) {
  if (!confirm(`Delete "${title}"? This can't be undone.`)) return false;
  await WM.deleteGuide(id);
  showMsg(`Deleted "${title}".`, 'info');
  return true;
}

// ---------- Guides tab ----------
async function renderGuides() {
  const index = await WM.getIndex();
  const steps = index.reduce((n, g) => n + (g.stepCount || 0), 0);
  const blurs = index.reduce((n, g) => n + (g.blurCount || 0), 0);
  const latest = [...index].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];

  $('guide-pill').textContent = index.length;
  $('sub-head').innerHTML = '';
  $('sub-head').append(el('b', { textContent: `${index.length} guide${index.length === 1 ? '' : 's'}` }), ' · saved in this browser');

  const tile = (k, v, h) => el('div', { className: 'tile' },
    el('div', { className: 'k', textContent: k }),
    el('div', { className: 'v', textContent: v }),
    el('div', { className: 'h', textContent: h }));
  $('tiles').replaceChildren(
    tile('Guides', index.length, 'ready to send'),
    tile('Total steps', steps, index.length ? `about ${Math.round(steps / index.length)} per guide` : 'record one to start'),
    tile('Private spots blurred', blurs, 'scrambled in every export'),
    tile('Last updated', latest ? ago(latest.updatedAt || latest.createdAt) : '—', latest ? latest.title : ''),
  );

  const q = $('search').value.trim().toLowerCase();
  const shown = index.filter((g) => !q || g.title.toLowerCase().includes(q) || (g.site || '').includes(q));
  $('guide-count').textContent = q ? `${shown.length} of ${index.length}` : `${index.length}`;
  $('no-guides').hidden = index.length > 0;

  $('guide-rows').replaceChildren(...shown.map((g) => {
    const open = () => { location.hash = g.id; };
    const stop = (fn) => (e) => { e.stopPropagation(); fn(e); };
    const tr = el('tr', { className: 'clickable', onclick: open },
      el('td', {}, el('div', { className: 'gt', textContent: g.title })),
      el('td', {}, el('span', { className: 'site', textContent: g.site || '—' })),
      el('td', { className: 'num', textContent: g.stepCount }),
      el('td', { className: 'num' }, g.blurCount ? el('span', { className: 'blur-badge', textContent: g.blurCount }) : '0'),
      el('td', { className: 'sub', textContent: ago(g.updatedAt || g.createdAt) }),
      el('td', { className: 'actions' },
        button('Edit', stop(open), 'small'),
        button('HTML', stop(async (e) => exportHtml(await WM.getGuide(g.id), e.target)), 'small'),
        button('PDF', stop(async () => exportPdf(await WM.getGuide(g.id))), 'small'),
        button('Delete', stop(async () => { if (await removeGuide(g.id, g.title)) renderGuides(); }), 'small danger'),
      ));
    return tr;
  }));
}
$('search').oninput = renderGuides;

// ---------- Editor tab ----------
async function openGuide(id) {
  await flushSave();
  guide = id ? await WM.getGuide(id) : null;
  $('editor-tab').disabled = !guide;
  if (!guide) { showTab('guides'); renderGuides(); return; }
  $('g-title').value = guide.title;
  $('g-intro').value = guide.intro || '';
  renderSteps();
  showTab('editor');
  window.scrollTo(0, 0);
}

function renderSteps() {
  $('steps').replaceChildren(...guide.steps.map((s, i) => stepCard(s, i)));
}

function stepCard(step, i) {
  const li = el('li', { className: 'step' });
  const ta = el('textarea', { className: 'step-text', rows: 1, value: step.text });
  ta.oninput = () => { step.text = ta.value; scheduleSave(); };
  li.append(el('div', { className: 'step-head' }, ta));
  if (step.url) li.append(el('div', { className: 'url', textContent: step.url }));

  const canvas = el('canvas');
  const shot = el('div', { className: 'shot' }, canvas);
  const redraw = (draft) => (step.image ? renderStep(step, canvas, { draft }) : null);

  let mode = null; // 'blur' | 'highlight' | null
  const blurBtn = button('Blur area', () => setMode(mode === 'blur' ? null : 'blur'), 'small');
  const hlBtn = button('Redraw highlight', () => setMode(mode === 'highlight' ? null : 'highlight'), 'small');
  function setMode(m) {
    mode = m;
    blurBtn.classList.toggle('on', m === 'blur');
    hlBtn.classList.toggle('on', m === 'highlight');
    shot.classList.toggle('drawing', !!m);
  }

  const tools = el('div', { className: 'step-tools' });
  if (step.image) {
    tools.append(blurBtn, hlBtn,
      button('Undo blur', () => { step.blurs.pop(); redraw(); scheduleSave(); }, 'small'),
      button('No highlight', () => { step.hl = null; redraw(); scheduleSave(); }, 'small'));
  }
  tools.append(el('span', { className: 'spacer' }),
    button('↑', () => move(i, -1), 'small'),
    button('↓', () => move(i, 1), 'small'),
    button('Delete step', () => {
      if (!confirm('Delete this step?')) return;
      guide.steps.splice(i, 1); scheduleSave(); renderSteps();
    }, 'small danger'));
  li.append(tools);

  if (step.image) {
    li.append(shot);
    redraw();
    // Drag to draw a box, stored as fractions of the image size.
    let start = null;
    const pos = (e) => {
      const r = canvas.getBoundingClientRect();
      return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
    };
    const boxFrom = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
    canvas.addEventListener('pointerdown', (e) => {
      if (!mode) return;
      start = pos(e);
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => { if (start) redraw({ ...boxFrom(start, pos(e)), mode }); });
    canvas.addEventListener('pointerup', (e) => {
      if (!start) return;
      const box = boxFrom(start, pos(e));
      start = null;
      if (box.w > 0.005 && box.h > 0.005) {
        if (mode === 'blur') step.blurs.push(box);
        else step.hl = box;
        scheduleSave();
      }
      if (mode === 'highlight') setMode(null);
      redraw();
    });
  }
  return li;
}

function move(i, dir) {
  const j = i + dir;
  if (j < 0 || j >= guide.steps.length) return;
  [guide.steps[i], guide.steps[j]] = [guide.steps[j], guide.steps[i]];
  scheduleSave();
  renderSteps();
}

$('g-title').oninput = (e) => { guide.title = e.target.value; scheduleSave(); };
$('g-intro').oninput = (e) => { guide.intro = e.target.value; scheduleSave(); };
$('export-html').onclick = async (e) => { await flushSave(); exportHtml(guide, e.target); };
$('export-pdf').onclick = async () => { await flushSave(); exportPdf(guide); };
$('delete-guide').onclick = async () => { if (await removeGuide(guide.id, guide.title)) location.hash = ''; };

// ---------- New recording ----------
$('new-btn').onclick = () => { $('new-url').value = ''; $('new-title').value = ''; $('new-dialog').showModal(); };
// Pressing Enter in either box counts as "Open site" (not Cancel).
for (const box of [$('new-url'), $('new-title')]) {
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('new-dialog').close('go'); }
  });
}
$('new-dialog').addEventListener('close', async () => {
  if ($('new-dialog').returnValue !== 'go') return;
  let url = $('new-url').value.trim();
  if (!url) { showMsg('Type the website to start on, then try again.', 'err'); return; }
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  if (!WM.sitePattern(url)) { showMsg('That doesn\'t look like a website address. Try something like permits.example.gov', 'err'); return; }
  // The browser only lets StepTrail see a tab after you click its icon there,
  // so the site opens with the icon showing GO: one click starts recording.
  await chrome.runtime.sendMessage({ type: 'openForRecording', url, title: $('new-title').value.trim() });
  showMsg('Opened in a new tab. Click the StepTrail icon there (it shows GO) or press Option+Shift+K to start recording.', 'info');
});

// ---------- Live updates ----------
chrome.storage.onChanged.addListener((changes) => {
  if (changes.guideIndex) renderGuides();
  if (guide && changes['guide:' + guide.id] && !saveTimer) {
    const fresh = changes['guide:' + guide.id].newValue;
    if (fresh && fresh.steps.length !== guide.steps.length) { guide = fresh; renderSteps(); }
  }
});

window.addEventListener('hashchange', () => openGuide(location.hash.slice(1)));
renderGuides();
openGuide(location.hash.slice(1));

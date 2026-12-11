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

// Optional: access to all websites, so new tabs can be recorded without a click.
const ALL = { origins: ['<all_urls>'] };
async function showAutoTabs() { $('set-auto-tabs').checked = await chrome.permissions.contains(ALL); }
$('set-auto-tabs').onchange = async (e) => {
  if (e.target.checked) {
    let ok = false;
    try { ok = await chrome.permissions.request(ALL); } catch { ok = false; }
    showMsg(ok ? 'New tabs will now be recorded automatically while you record.' : 'Not turned on: the browser\u2019s access request was declined.', ok ? 'ok' : 'info');
  } else {
    await chrome.permissions.remove(ALL);
    showMsg('Turned off. StepTrail no longer has access to all websites; new tabs will ask first again.', 'info');
  }
  showAutoTabs();
};
chrome.permissions.onAdded.addListener(showAutoTabs);
chrome.permissions.onRemoved.addListener(showAutoTabs);
showAutoTabs();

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
  undoStack = [];
  $('editor-tab').disabled = !guide;
  if (!guide) { showTab('guides'); renderGuides(); return; }
  $('g-title').value = guide.title;
  $('g-intro').value = guide.intro || '';
  renderSteps();
  showTab('editor');
  window.scrollTo(0, 0);
}

function renderSteps() {
  $('steps').replaceChildren(...guide.steps.map((s, i) => stepCard(s, i)),
    el('li', { className: 'add-end' }, button('+ Add a note step at the end', () => addNote(guide.steps.length), 'small')));
  $('undo').disabled = !undoStack.length;
}

// ---------- Undo ----------
// Snapshots of the step list taken before each change (text typing has the
// browser's own undo). Screenshots are shared, not copied, so this is cheap.
let undoStack = [];
function snapshot() {
  return guide.steps.map((s) => ({ ...s, blurs: [...(s.blurs || [])], hl: s.hl ? { ...s.hl } : null, tip: s.tip ? { ...s.tip } : undefined, zoomBox: s.zoomBox ? { ...s.zoomBox } : undefined }));
}
function pushUndo() {
  undoStack.push(snapshot());
  if (undoStack.length > 40) undoStack.shift();
  $('undo').disabled = false;
}
function undo() {
  if (!undoStack.length) return;
  guide.steps = undoStack.pop();
  scheduleSave();
  renderSteps();
  showMsg('Undone.', 'info');
}
$('undo').onclick = undo;
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || e.shiftKey) return;
  if (!guide || !$('tab-editor').classList.contains('on')) return;
  if (e.target.closest('input, textarea, [contenteditable]')) return; // let the box undo its own typing
  e.preventDefault();
  undo();
});

function addNote(at) {
  pushUndo();
  guide.steps.splice(at, 0, { id: WM.uid(), kind: 'note', text: 'Note: ', blurs: [] });
  scheduleSave();
  renderSteps();
  const ta = $('steps').children[at].querySelector('textarea');
  if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
}

// ---------- Drag and drop ----------
let dragFrom = null;
function moveTo(from, to) {
  if (from === to || from + 1 === to) return;
  pushUndo();
  const [st] = guide.steps.splice(from, 1);
  guide.steps.splice(to > from ? to - 1 : to, 0, st);
  scheduleSave();
  renderSteps();
}

function stepCard(step, i) {
  const li = el('li', { className: 'step' + (step.kind === 'note' ? ' note' : '') });
  const handle = el('span', { className: 'drag', title: 'Drag to move this step', textContent: '⋮⋮', draggable: true });
  handle.addEventListener('dragstart', (e) => {
    dragFrom = i; li.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i));
    e.dataTransfer.setDragImage(li, 20, 20);
  });
  handle.addEventListener('dragend', () => { dragFrom = null; li.classList.remove('dragging'); document.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after')); });
  li.addEventListener('dragover', (e) => {
    if (dragFrom == null) return;
    e.preventDefault();
    const r = li.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    li.classList.toggle('drop-after', after);
    li.classList.toggle('drop-before', !after);
  });
  li.addEventListener('dragleave', () => li.classList.remove('drop-before', 'drop-after'));
  li.addEventListener('drop', (e) => {
    if (dragFrom == null) return;
    e.preventDefault();
    const r = li.getBoundingClientRect();
    const to = e.clientY > r.top + r.height / 2 ? i + 1 : i;
    const from = dragFrom; dragFrom = null;
    moveTo(from, to);
  });

  const ta = el('textarea', { className: 'step-text', rows: 1, value: step.text });
  ta.oninput = () => { step.text = ta.value; scheduleSave(); };
  li.append(el('div', { className: 'step-head' }, handle, ta));
  if (step.url && step.kind !== 'note') li.append(el('div', { className: 'url', textContent: step.url }));

  // Tip or warning box under the step text.
  if (step.tip) {
    const kind = el('select', { className: 'tip-kind' },
      el('option', { value: 'tip', textContent: 'Tip' }), el('option', { value: 'warn', textContent: 'Watch out' }));
    kind.value = step.tip.kind || 'tip';
    kind.onchange = () => { step.tip.kind = kind.value; box.classList.toggle('warn', kind.value === 'warn'); scheduleSave(); };
    const tt = el('textarea', { rows: 1, value: step.tip.text || '', placeholder: 'e.g. Use the email you registered with, not your work email' });
    tt.oninput = () => { step.tip.text = tt.value; scheduleSave(); };
    const box = el('div', { className: 'tip-edit' + (step.tip.kind === 'warn' ? ' warn' : '') }, kind, tt,
      button('×', () => { pushUndo(); delete step.tip; scheduleSave(); renderSteps(); }, 'small tip-x'));
    li.append(box);
  }

  const canvas = el('canvas');
  const shot = el('div', { className: 'shot' }, canvas);
  const redraw = (draft) => (step.image ? renderStep(step, canvas, { draft, showZoom: true }) : null);

  let mode = null; // 'blur' | 'highlight' | 'zoom' | null
  const blurBtn = button('Blur area', () => setMode(mode === 'blur' ? null : 'blur'), 'small');
  const hlBtn = button('Redraw highlight', () => setMode(mode === 'highlight' ? null : 'highlight'), 'small');
  const zoomBtn = button(step.zoom ? 'Zoomed in ✓' : 'Zoom in', () => {
    pushUndo();
    if (step.zoom) { step.zoom = false; delete step.zoomBox; setMode(null); }
    else {
      step.zoom = true;
      if (!step.hl) { setMode('zoom'); showMsg('Drag a box over the part of the screenshot to zoom in on.', 'info'); }
    }
    zoomBtn.textContent = step.zoom ? 'Zoomed in ✓' : 'Zoom in';
    zoomBtn.classList.toggle('on', !!step.zoom);
    redraw(); scheduleSave();
  }, 'small' + (step.zoom ? ' on' : ''));
  function setMode(m) {
    mode = m;
    blurBtn.classList.toggle('on', m === 'blur');
    hlBtn.classList.toggle('on', m === 'highlight');
    shot.classList.toggle('drawing', !!m);
  }

  const tools = el('div', { className: 'step-tools' });
  if (step.image) {
    tools.append(blurBtn, hlBtn,
      button('Undo blur', () => { if (!step.blurs.length) return; pushUndo(); step.blurs.pop(); redraw(); scheduleSave(); }, 'small'),
      button('No highlight', () => { pushUndo(); step.hl = null; redraw(); scheduleSave(); }, 'small'),
      zoomBtn);
  }
  if (!step.tip) tools.append(button('Add tip', () => { pushUndo(); step.tip = { kind: 'tip', text: '' }; scheduleSave(); renderSteps(); $('steps').children[i].querySelector('.tip-edit textarea').focus(); }, 'small'));
  tools.append(button('Add note below', () => addNote(i + 1), 'small'));
  tools.append(el('span', { className: 'spacer' }),
    button('↑', () => move(i, -1), 'small'),
    button('↓', () => move(i, 1), 'small'),
    button('Delete step', () => {
      pushUndo();
      guide.steps.splice(i, 1); scheduleSave(); renderSteps();
      showMsg('Step deleted. Press Undo (or Cmd/Ctrl+Z) to bring it back.', 'info');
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
        pushUndo();
        if (mode === 'blur') step.blurs.push(box);
        else if (mode === 'zoom') { step.zoom = true; step.zoomBox = box; }
        else step.hl = box;
        scheduleSave();
      }
      if (mode === 'highlight' || mode === 'zoom') setMode(null);
      redraw();
    });
  }
  return li;
}

function move(i, dir) {
  const j = i + dir;
  if (j < 0 || j >= guide.steps.length) return;
  pushUndo();
  [guide.steps[i], guide.steps[j]] = [guide.steps[j], guide.steps[i]];
  scheduleSave();
  renderSteps();
}

$('zoom-all').onclick = () => {
  const on = !guide.steps.every((s) => !s.image || !s.hl || s.zoom);
  pushUndo();
  for (const s of guide.steps) if (s.image && (s.hl || s.zoomBox)) { s.zoom = on; if (!on) delete s.zoomBox; }
  scheduleSave(); renderSteps();
  showMsg(on ? 'Every step with a highlight is now zoomed in on it. Turn it off per step with "Zoomed in ✓".' : 'Zoom turned off on every step.', 'info');
};

$('g-title').oninput = (e) => { guide.title = e.target.value; scheduleSave(); };
$('g-intro').oninput = (e) => { guide.intro = e.target.value; scheduleSave(); };
$('export-html').onclick = async (e) => { await flushSave(); exportHtml(guide, e.target); };
$('export-pdf').onclick = async () => { await flushSave(); exportPdf(guide); };
$('delete-guide').onclick = async () => { if (await removeGuide(guide.id, guide.title)) location.hash = ''; };

// ---------- New recording ----------
// The same box is used for "Record more steps" on an open guide; then the
// steps go to the end of that guide instead of a new one.
let addingTo = null;
function openNewDialog(target) {
  addingTo = target || null;
  const last = target && [...target.steps].reverse().find((st) => st.url);
  $('new-head').textContent = target ? 'Record more steps' : 'New recording';
  $('new-adding').hidden = !target;
  $('new-adding').textContent = target ? `New steps go to the end of "${target.title}".` : '';
  $('new-title-label').style.display = target ? 'none' : '';
  $('new-title').style.display = target ? 'none' : '';
  $('new-go').textContent = 'Open site';
  $('new-url').value = last ? last.url : '';
  $('new-title').value = '';
  $('new-dialog').showModal();
  if (target) $('new-url').select();
}
$('new-btn').onclick = () => openNewDialog(null);
$('more-steps').onclick = async () => { await flushSave(); openNewDialog(guide); };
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
  await chrome.runtime.sendMessage({ type: 'openForRecording', url, title: $('new-title').value.trim(), guideId: addingTo ? addingTo.id : null });
  showMsg(addingTo
    ? `Opened in a new tab. Click the StepTrail icon there (it shows GO) or press Option+Shift+K, and new steps go to the end of "${addingTo.title}".`
    : 'Opened in a new tab. Click the StepTrail icon there (it shows GO) or press Option+Shift+K to start recording.', 'info');
});

// ---------- Combining guides ----------
// Steps are copied (with new ids), so the original guides are never changed.
function copySteps(steps) {
  return JSON.parse(JSON.stringify(steps)).map((st) => ({ ...st, id: WM.uid() }));
}

let picked = [];
$('combine-btn').onclick = async () => {
  const index = await WM.getIndex();
  if (index.length < 2) { showMsg('You need at least two guides to combine.', 'info'); return; }
  picked = [];
  $('combine-title').value = '';
  const draw = () => {
    $('combine-list').replaceChildren(...index.map((g) => {
      const n = picked.indexOf(g.id);
      const box = el('input', { type: 'checkbox', checked: n >= 0 });
      box.onchange = () => {
        if (box.checked) picked.push(g.id); else picked = picked.filter((id) => id !== g.id);
        draw();
      };
      return el('label', { className: 'pick' + (n >= 0 ? ' on' : '') }, box,
        el('span', { className: 'pick-n', textContent: n >= 0 ? String(n + 1) : '' }),
        el('span', { className: 'pick-t', textContent: g.title }),
        el('span', { className: 'sub', textContent: `${g.stepCount} steps` }));
    }));
    $('combine-go').disabled = picked.length < 2;
    $('combine-title').placeholder = picked.length ? picked.map((id) => index.find((g) => g.id === id).title).join(' + ') : 'e.g. Full enrollment walkthrough';
  };
  draw();
  $('combine-dialog').showModal();
};
$('combine-title').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); if (!$('combine-go').disabled) $('combine-dialog').close('go'); }
});
$('combine-dialog').addEventListener('close', async () => {
  if ($('combine-dialog').returnValue !== 'go' || picked.length < 2) return;
  const parts = [];
  for (const id of picked) { const g = await WM.getGuide(id); if (g) parts.push(g); }
  const title = $('combine-title').value.trim() || parts.map((g) => g.title).join(' + ');
  const combined = await WM.newGuide(title);
  combined.intro = parts.map((g) => g.intro).filter(Boolean).join('\n\n');
  combined.steps = parts.flatMap((g) => copySteps(g.steps));
  await WM.saveGuide(combined);
  showMsg(`Made "${title}" from ${parts.length} guides (${combined.steps.length} steps). The originals are unchanged.`);
  location.hash = combined.id;
});

$('add-from').onclick = async () => {
  await flushSave();
  const others = (await WM.getIndex()).filter((g) => g.id !== guide.id);
  if (!others.length) { showMsg('There are no other guides to copy steps from yet.', 'info'); return; }
  $('addfrom-select').replaceChildren(...others.map((g) => el('option', { value: g.id, textContent: `${g.title} (${g.stepCount} steps)` })));
  $('addfrom-dialog').showModal();
};
$('addfrom-dialog').addEventListener('close', async () => {
  if ($('addfrom-dialog').returnValue !== 'go') return;
  const from = await WM.getGuide($('addfrom-select').value);
  if (!from || !guide) return;
  const added = copySteps(from.steps);
  pushUndo();
  guide.steps.push(...added);
  await WM.saveGuide(guide);
  renderSteps();
  showMsg(`Added ${added.length} steps from "${from.title}" to the end of this guide.`);
  $('steps').lastElementChild && $('steps').children[guide.steps.length - added.length].scrollIntoView({ behavior: 'smooth', block: 'start' });
});

// ---------- Back up, share and load guides ----------
// A .steptrail file holds whole guides (steps, screenshots, notes) so they
// can be moved to another computer or edited by a coworker. Blurs are made
// permanent first, so the file never holds what's under a blur.
async function downloadGuides(guides, name) {
  for (const g of guides) if (await lockBlurs(g)) await WM.saveGuide(g);
  const data = { app: 'StepTrail', format: 1, savedAt: new Date().toISOString(), guides };
  const a = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' })), download: name + '.steptrail' });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$('backup-btn').onclick = async () => {
  const index = await WM.getIndex();
  if (!index.length) { showMsg('There are no guides to back up yet.', 'info'); return; }
  const guides = [];
  for (const g of index) { const full = await WM.getGuide(g.id); if (full) guides.push(full); }
  await downloadGuides(guides, `StepTrail backup ${new Date().toISOString().slice(0, 10)}`);
  showMsg(`Saved a backup of ${guides.length} guide${guides.length === 1 ? '' : 's'}. Keep the file somewhere safe: it contains every screenshot. Use Load guides to bring them back on any computer.`);
};
$('save-copy').onclick = async () => {
  await flushSave();
  await downloadGuides([guide], safeFileName(guide.title));
  if (guide) { guide = await WM.getGuide(guide.id); renderSteps(); }
  showMsg('Saved an editable copy. Send it to a coworker; they open StepTrail, click Load guides on the Guides tab, and can edit it there.');
};
$('load-btn').onclick = () => $('load-file').click();
$('load-file').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let data;
  try { data = JSON.parse(await file.text()); } catch { data = null; }
  if (!data || data.app !== 'StepTrail' || !Array.isArray(data.guides)) { showMsg('That file isn’t a StepTrail backup or guide copy.', 'err'); return; }
  const have = new Set((await WM.getIndex()).map((g) => g.id));
  let n = 0;
  for (const g of data.guides) {
    if (!g || !Array.isArray(g.steps)) continue;
    const copy = { ...g, id: have.has(g.id) ? WM.uid() : (g.id || WM.uid()), title: g.title || 'Loaded guide' };
    if (have.has(g.id)) copy.title += ' (loaded copy)';
    copy.steps = copy.steps.map((st) => ({ blurs: [], ...st, id: st.id || WM.uid() }));
    await WM.saveGuide(copy);
    n++;
  }
  showMsg(`Loaded ${n} guide${n === 1 ? '' : 's'}.`);
  renderGuides();
};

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

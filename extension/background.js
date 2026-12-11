importScripts('storage.js');

// Chrome allows about 2 captureVisibleTab calls per second, so captures
// (and the storage writes that follow them) run one at a time through this queue.
let queue = Promise.resolve();
let lastCapture = 0;
const MIN_GAP_MS = 550;

function enqueue(task) {
  queue = queue.then(task).catch((err) => console.warn('[StepTrail]', err));
  return queue;
}

async function capture(windowId) {
  const wait = lastCapture + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCapture = Date.now();
  return chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 85 });
}

async function getRecording() {
  const { recording } = await chrome.storage.local.get('recording');
  return recording || null;
}

// The badge is set per tab: "REC" only on tabs being recorded, "!" on a
// recorded tab that moved to a website it can't see yet, and nothing on any
// other tab (recording is paused there).
async function tabBadge(tabId, state) {
  if (state === 'rec') { const r = await getRecording(); if (r && r.paused) state = 'paused'; }
  const text = state === 'paused' ? 'II' : state === 'rec' ? 'REC' : state === 'lost' ? '!' : state === 'go' ? 'GO' : state === 'add' ? '+' : '';
  const title = state === 'paused' ? 'StepTrail: recording paused (click to resume)'
    : state === 'rec' ? 'StepTrail: recording this tab'
    : state === 'lost' ? 'StepTrail: click to keep recording on this website'
    : state === 'go' ? 'StepTrail: click to start recording'
    : state === 'add' ? 'StepTrail: click to record this tab too'
    : 'StepTrail';
  await chrome.action.setBadgeText({ tabId, text }).catch(() => {});
  await chrome.action.setTitle({ tabId, title }).catch(() => {});
  if (text) await chrome.action.setBadgeBackgroundColor({ tabId, color: state === 'paused' ? '#6B6B6B' : state === 'rec' ? '#d93025' : (state === 'go' || state === 'add') ? '#1E7B45' : '#C9A227' }).catch(() => {});
}

// Clears every badge (used when recording stops).
async function setBadge(on) {
  const rec = await getRecording();
  await chrome.action.setBadgeText({ text: '' });
  await chrome.action.setTitle({ title: 'StepTrail' });
  if (!on) {
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) await tabBadge(t.id, 'off');
  } else if (rec) {
    for (const id of rec.tabIds) await tabBadge(id, rec.lostTabId === id ? 'lost' : 'rec');
  }
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return url; }
}

async function addStep(guideId, step) {
  const guide = await WM.getGuide(guideId);
  if (!guide) return;
  guide.steps.push(step);
  try {
    await WM.saveGuide(guide);
    await chrome.storage.local.remove('lastError');
  } catch (err) {
    // Most likely the browser's storage is full (Safari limits this more
    // than Chrome or Edge). Stop recording and tell the person why.
    console.warn('[StepTrail] could not save step', err);
    await chrome.storage.local.remove('recording');
    await setBadge(false);
    await removeRecorderAndAccess();
    await chrome.storage.local.set({ lastError: {
      message: 'Recording stopped: the browser ran out of room to save screenshots. Export and delete older guides, then try again.',
      at: Date.now(),
    } });
  }
}

// ---------- Access only to the tab you're recording ----------
// No website permissions at all. Clicking the toolbar icon gives the
// extension temporary access to that one tab ("activeTab"); the browser keeps
// it while you stay on the same website and drops it when you leave the site
// or close the tab. So there is no permission prompt, and between recordings
// the extension can't see any page.

async function injectInto(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
}

// Called when the pop-up opens during a recording. Opening the pop-up gives
// access to that tab, but a tab only joins the recording if it's already part
// of it (e.g. it moved to another website) or you press "Record this tab too".
// Any other tab stays paused.
async function resumeIn(tabId, add) {
  const rec = await getRecording();
  if (!rec || tabId == null) return { recording: false };
  const known = rec.tabIds.includes(tabId);
  if (!known && !add) return { recording: true, covered: false, otherTab: true };
  try {
    await injectInto(tabId);
  } catch (err) {
    return { recording: true, covered: false, otherTab: !known, blocked: true };
  }
  if (!known) rec.tabIds.push(tabId);
  if (rec.lostTabId === tabId) rec.lostTabId = null;
  await chrome.storage.local.set({ recording: rec });
  await tabBadge(tabId, 'rec');
  return { recording: true, covered: true };
}

// Re-add the recorder after each page load in a recorded tab. This only
// works while the browser still allows access (same website); otherwise the
// icon shows "!" so you know to click it.
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== 'complete') return;
  const rec = await getRecording();
  if (!rec || !rec.tabIds.includes(tabId)) return;
  try {
    await injectInto(tabId);
    if (rec.lostTabId === tabId) { rec.lostTabId = null; await chrome.storage.local.set({ recording: rec }); }
    await tabBadge(tabId, 'rec');
  } catch {
    rec.lostTabId = tabId;
    await chrome.storage.local.set({ recording: rec });
    await tabBadge(tabId, 'lost');
  }
});

async function removeRecorderAndAccess() {
  // Nothing to hand back: access was never granted beyond the recorded tabs.
}

let startLock = Promise.resolve();
function startRecording(title, tabId, guideId, trailId) {
  const run = startLock.then(() => startRecordingNow(title, tabId, guideId, trailId));
  startLock = run.catch(() => {});
  return run;
}

async function startRecordingNow(title, tabId, guideId, trailId) {
  const current = await getRecording();
  if (current) return current.guideId;
  const tab = tabId != null
    ? await chrome.tabs.get(tabId)
    : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (!tab || !/^https?:/.test(tab.url || '')) {
    throw new Error('Open the website you want to record, then click the extension icon and press Start recording.');
  }
  try {
    await injectInto(tab.id);
  } catch {
    throw new Error('This page can\'t be recorded. Click the extension icon on the page itself and press Start recording.');
  }
  const armed = await getArmed();
  if (armed) await disarm(armed.tabId);
  // Either add steps to an existing guide, or start a new one.
  const existing = guideId ? await WM.getGuide(guideId) : null;
  // A new guide goes into the trail you picked, or else the trail that
  // collects this website automatically, or else Unfiled.
  const trail = trailId === 'auto' || trailId == null ? await WM.trailForUrl(tab.url) : trailId || null;
  const guide = existing || await WM.newGuide(title || tab.title || 'Untitled walkthrough', trail);
  await chrome.storage.local.set({ recording: { guideId: guide.id, startedAt: Date.now(), tabIds: [tab.id], lostTabId: null, askedTabIds: [] } });
  await tabBadge(tab.id, 'rec');
  // First step: where to start. When adding to a guide that already ends on
  // this website, that step would be a repeat, so it's left out.
  const last = existing && [...existing.steps].reverse().find((st) => st.url);
  if (last && hostOf(last.url) === hostOf(tab.url)) return guide.id;
  await enqueue(async () => {
    const image = await capture(tab.windowId);
    await addStep(guide.id, {
      id: WM.uid(),
      text: `Go to ${hostOf(tab.url)}`,
      url: tab.url,
      pageTitle: tab.title,
      image,
      hl: null,
      blurs: [],
      kind: 'start',
    });
  });
  return guide.id;
}

// Pause: clicks aren't recorded until you resume. The badge shows II.
async function setPaused(paused) {
  const rec = await getRecording();
  if (!rec) return { recording: false };
  rec.paused = !!paused;
  await chrome.storage.local.set({ recording: rec });
  for (const id of rec.tabIds) await tabBadge(id, rec.lostTabId === id ? 'lost' : 'rec');
  return { paused: rec.paused };
}

async function stopRecording() {
  const rec = await getRecording();
  await chrome.storage.local.remove('recording');
  const armed = await getArmed();
  if (armed && armed.mode === 'add') await disarm(armed.tabId);
  await setBadge(false);
  await queue; // let pending captures finish
  await removeRecorderAndAccess();
  return rec && rec.guideId;
}

async function onClickStep(msg, sender) {
  const rec = await getRecording();
  // Only clicks in a recorded tab that's in front count.
  if (!rec || rec.paused || !sender.tab || !rec.tabIds.includes(sender.tab.id)) return;
  // A link that opens a new tab waits for this capture before opening it
  // (msg.beforeNewTab), so the tab is still in front even if the browser
  // reports otherwise. Every other click must come from the tab in front.
  if (!sender.tab.active && !msg.beforeNewTab) return;
  await enqueue(async () => {
    const image = await capture(sender.tab.windowId);
    const vw = msg.viewport.w, vh = msg.viewport.h;
    const r = msg.rect;
    // Store the highlight as fractions of the viewport so it maps onto the
    // screenshot regardless of screen scaling (devicePixelRatio).
    const pad = 4;
    const hl = r ? {
      x: Math.max(0, (r.x - pad) / vw),
      y: Math.max(0, (r.y - pad) / vh),
      w: Math.min(1, (r.w + pad * 2) / vw),
      h: Math.min(1, (r.h + pad * 2) / vh),
    } : null;
    // Drop the automatic snapshot of a new tab once you click in it.
    const g = await WM.getGuide(rec.guideId);
    const last = g && g.steps[g.steps.length - 1];
    if (last && last.kind === 'newtab' && last.tabId === sender.tab.id) {
      g.steps.pop();
      await WM.saveGuide(g);
    }
    await addStep(rec.guideId, {
      id: WM.uid(),
      text: msg.text,
      url: sender.tab.url,
      pageTitle: sender.tab.title,
      image,
      hl,
      blurs: [],
      kind: msg.kind || 'click',
    });
  });
}

// ---------- New recording from the dashboard ----------
// The browser only lets StepTrail see a tab once you click its icon there, so
// the dashboard can't start recording by itself. Instead it opens the site and
// "arms" that tab: the icon shows GO, and one click on it (or the keyboard
// shortcut) starts recording straight away, without the pop-up.
async function getArmed() {
  const { armed } = await chrome.storage.local.get('armed');
  return armed || null;
}

async function openForRecording(url, title, guideId, trailId) {
  const tab = await chrome.tabs.create({ url, active: true });
  const old = await getArmed();
  if (old) await disarm(old.tabId);
  await chrome.storage.local.set({ armed: { tabId: tab.id, title, guideId: guideId || null, trailId: trailId || 'auto', mode: 'start', at: Date.now() } });
  await chrome.action.setPopup({ tabId: tab.id, popup: '' });
  await tabBadge(tab.id, 'go');
  return { tabId: tab.id };
}

async function disarm(tabId) {
  const armed = await getArmed();
  await chrome.storage.local.remove('armed');
  if (tabId != null) await chrome.action.setPopup({ tabId, popup: 'popup.html' }).catch(() => {});
  if (armed && armed.mode === 'add' && armed.tabId === tabId) await tabBadge(tabId, 'off');
}

// ---------- Asking to keep recording on a new tab ----------
// While recording, when a new tab opens (a link that opened a new tab, or a
// tab you opened yourself and went to a website in), StepTrail opens its
// pop-up there and asks whether to record that tab too. Tabs that were
// already open are never asked about. StepTrail has no permission to read
// other tabs' addresses, so a tab you open yourself is asked about after its
// second page load (the first is the browser's blank new-tab page).
// The browser still requires a click on the StepTrail icon before it lets
// StepTrail see a tab, so "Yes" turns the icon into a green + and that one
// click adds the tab.
let askLock = Promise.resolve();
function locked(fn) {
  const run = askLock.then(fn);
  askLock = run.catch(() => {});
  return run;
}
chrome.tabs.onCreated.addListener((tab) => locked(async () => {
  const rec = await getRecording();
  if (!rec) return;
  const fromLink = tab.openerTabId != null;
  rec.newTabs = { ...(rec.newTabs || {}), [tab.id]: { loads: 0, ready: false, fromLink } };
  await chrome.storage.local.set({ recording: rec });
}));
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== 'complete') return;
  return locked(async () => {
    const rec = await getRecording();
    const nt = rec && rec.newTabs && rec.newTabs[tabId];
    if (!nt || nt.declined) return;
    nt.loads += 1;
    nt.asked = false; // a new page in a tab that wasn't added yet: ask again
    if (nt.fromLink || nt.loads >= 2) nt.ready = true;
    await chrome.storage.local.set({ recording: rec });
    if (nt.ready && tab.active) await ask(tab, rec);
  });
});
chrome.tabs.onActivated.addListener(({ tabId }) => locked(async () => {
  const rec = await getRecording();
  const nt = rec && rec.newTabs && rec.newTabs[tabId];
  if (!nt || nt.asked || !nt.ready) return;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab) await ask(tab, rec);
}));
async function autoTabsOn() {
  return chrome.permissions.contains({ origins: ['<all_urls>'] }).catch(() => false);
}

// With "Record new tabs automatically" on, a new tab joins the recording
// right away and its first screen is captured as a step. If the next thing
// you do is click in that tab, that snapshot is dropped silently (the click's
// own step shows the same page).
async function autoAdd(tab, rec) {
  if (!/^https?:/.test(tab.url || '')) return false; // blank/new-tab pages: wait for a site
  try { await injectInto(tab.id); } catch { return false; }
  rec.tabIds.push(tab.id);
  rec.newTabs[tab.id].asked = true;
  await chrome.storage.local.set({ recording: rec });
  await tabBadge(tab.id, 'rec');
  const guideId = rec.guideId;
  await enqueue(async () => {
    const image = await capture(tab.windowId);
    await addStep(guideId, {
      id: WM.uid(), text: `A new tab opens: ${tab.title || hostOf(tab.url)}`, url: tab.url, pageTitle: tab.title,
      image, hl: null, blurs: [], kind: 'newtab', tabId: tab.id,
    });
  });
  return true;
}

async function ask(tab, rec) {
  if (rec.tabIds.includes(tab.id) || rec.paused) return;
  if (await autoTabsOn()) { await autoAdd(tab, rec); return; }
  const armed = await getArmed();
  if (armed && armed.tabId === tab.id) return; // already said Yes: the + is waiting for a click
  rec.newTabs[tab.id].asked = true;
  await chrome.storage.local.set({ recording: rec });
  try {
    await chrome.action.setPopup({ tabId: tab.id, popup: 'popup.html?ask=1' });
    await chrome.action.openPopup({ windowId: tab.windowId });
  } catch (err) {
    console.warn('[StepTrail] could not ask', err);
  } finally {
    const armedNow = await getArmed();
    if (!(armedNow && armedNow.tabId === tab.id)) await chrome.action.setPopup({ tabId: tab.id, popup: 'popup.html' }).catch(() => {});
  }
}

// "Yes" in the question: one click on the icon (or the shortcut) adds the tab.
async function armAdd(tabId) {
  const rec = await getRecording();
  if (!rec) return { ok: false };
  const old = await getArmed();
  if (old && old.tabId !== tabId) await disarm(old.tabId);
  await chrome.storage.local.set({ armed: { tabId, mode: 'add', at: Date.now() } });
  await chrome.action.setPopup({ tabId, popup: '' });
  await tabBadge(tabId, 'add');
  blinkAdd(tabId);
  return { ok: true };
}
// Flash the green + a few times so it's easy to spot on the toolbar.
async function blinkAdd(tabId) {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 450));
    const armed = await getArmed();
    if (!armed || armed.tabId !== tabId || armed.mode !== 'add') return;
    await chrome.action.setBadgeText({ tabId, text: i % 2 ? '+' : '' }).catch(() => {});
  }
  const armed = await getArmed();
  if (armed && armed.tabId === tabId && armed.mode === 'add') await tabBadge(tabId, 'add');
}
async function declineTab(tabId) {
  const rec = await getRecording();
  if (rec && rec.newTabs && rec.newTabs[tabId]) { rec.newTabs[tabId].declined = true; await chrome.storage.local.set({ recording: rec }); }
  return { ok: true };
}

// Fires only on the armed tab, because every other tab opens the pop-up.
chrome.action.onClicked.addListener(async (tab) => {
  const armed = await getArmed();
  await disarm(tab.id);
  if (!armed || armed.tabId !== tab.id) return;
  if (armed.mode === 'add') {
    const res = await resumeIn(tab.id, true);
    if (!res.covered) await tabBadge(tab.id, 'off');
    return;
  }
  try {
    await startRecording(armed.title, tab.id, armed.guideId, armed.trailId);
  } catch (err) {
    await tabBadge(tab.id, 'off');
    await chrome.storage.local.set({ lastError: { message: err.message, at: Date.now() } });
    await chrome.action.openPopup().catch(() => {});
  }
});

// Keep the GO badge through page loads; forget the arming if the tab closes.
// (Edge resets per-tab icon settings when a page loads, so re-apply them.)
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (!info.status) return;
  const armed = await getArmed();
  if (!armed || armed.tabId !== tabId) return;
  await chrome.action.setPopup({ tabId, popup: '' });
  await tabBadge(tabId, armed.mode === 'add' ? 'add' : 'go');
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const armed = await getArmed();
  if (armed && armed.tabId === tabId) await chrome.storage.local.remove('armed');
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg.type) {
      case 'start': return { guideId: await startRecording(msg.title, msg.tabId, msg.guideId, msg.trailId) };
      case 'openForRecording': return openForRecording(msg.url, msg.title, msg.guideId, msg.trailId);
      case 'armAdd': return armAdd(msg.tabId);
      case 'pause': return setPaused(msg.paused);
      case 'declineTab': return locked(() => declineTab(msg.tabId));
      case 'resume': return resumeIn(msg.tabId, !!msg.add);
      case 'stop': return { guideId: await stopRecording() };
      case 'click': await onClickStep(msg, sender); return { ok: true };
      default: return null;
    }
  })().then(sendResponse, (err) => sendResponse({ error: (err && err.message) || String(err) }));
  return true; // async response
});

// If the browser closed mid-recording, end that recording cleanly.
chrome.runtime.onStartup.addListener(async () => {
  if (await getRecording()) await stopRecording();
  else await setBadge(false);
});

const $ = (id) => document.getElementById(id);
function showError(text) { $('error').hidden = false; $('error').textContent = text; }

// Opening this pop-up gives the extension access to the tab you're on
// (and only that tab), so during a recording it picks the tab up right away,
// for example after the task moved to another website.
let resumed = false;
async function refresh() {
  const { recording, lastError } = await chrome.storage.local.get(['recording', 'lastError']);
  $('error').hidden = !lastError;
  if (lastError) $('error').textContent = lastError.message;
  $('idle').hidden = !!recording;
  $('active').hidden = !recording;
  if (recording) {
    const g = await WM.getGuide(recording.guideId);
    $('count').textContent = g ? g.steps.length : 0;
    if (!resumed) {
      resumed = true;
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const res = await chrome.runtime.sendMessage({ type: 'resume', tabId: tab && tab.id });
      $('site-note').hidden = false;
      $('site-note').className = res && res.covered ? 'notice ok' : 'notice';
      $('site-note').textContent = res && res.covered
        ? `Recording on ${WM.hostOf(tab.url) || 'this page'}.`
        : 'This page can’t be recorded (browser pages and the dashboard are skipped).';
    }
  }
}

function showTabState(res, tab) {
  $('site-note').hidden = false;
  $('add-tab').hidden = true;
  if (res && res.covered) {
    $('site-note').className = 'notice ok';
    $('site-note').textContent = `Recording this tab (${WM.hostOf(tab.url) || 'this page'}).`;
  } else if (res && res.otherTab && !res.blocked) {
    $('site-note').className = 'notice';
    $('site-note').textContent = 'Paused: this tab isn\u2019t part of the recording, so nothing here is captured. Switch back to the recorded tab to keep going.';
    $('add-tab').hidden = false;
  } else {
    $('site-note').className = 'notice';
    $('site-note').textContent = 'This page can\u2019t be recorded (browser pages and the dashboard are skipped).';
  }
}

$('add-tab').onclick = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const res = await chrome.runtime.sendMessage({ type: 'resume', tabId: tab && tab.id, add: true });
  showTabState(res, tab);
};

function openEditor(guideId) {
  const url = chrome.runtime.getURL('editor.html') + (guideId ? '#' + guideId : '');
  chrome.tabs.create({ url });
  window.close();
}

$('start').onclick = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const res = await chrome.runtime.sendMessage({ type: 'start', title: $('title').value.trim(), tabId: tab && tab.id });
  if (res && res.error) { showError(res.error); return; }
  window.close();
};
$('stop').onclick = async () => {
  const res = await chrome.runtime.sendMessage({ type: 'stop' });
  openEditor(res && res.guideId);
};
$('library').onclick = () => openEditor();
// Enter in the guide name box starts recording, same as the button.
$('title').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('start').click(); } });

// A guide name typed in the dashboard's New recording box.
chrome.storage.local.get('draftTitle').then(({ draftTitle }) => { if (draftTitle && !$('title').value) $('title').value = draftTitle; });
$('start').addEventListener('click', () => chrome.storage.local.remove('draftTitle'));

chrome.storage.onChanged.addListener(refresh);
refresh();

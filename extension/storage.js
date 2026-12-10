// Shared storage helpers. Loaded by the background worker (importScripts)
// and by the popup and editor pages (<script src>).
// Each guide is stored under its own key so the index stays small.

const WM = {
  async getIndex() {
    const { guideIndex } = await chrome.storage.local.get('guideIndex');
    return guideIndex || [];
  },

  async getGuide(id) {
    const key = 'guide:' + id;
    const data = await chrome.storage.local.get(key);
    return data[key] || null;
  },

  async saveGuide(guide) {
    guide.updatedAt = Date.now();
    await chrome.storage.local.set({ ['guide:' + guide.id]: guide });
    const index = await WM.getIndex();
    const entry = {
      id: guide.id,
      title: guide.title,
      createdAt: guide.createdAt,
      updatedAt: guide.updatedAt,
      stepCount: guide.steps.length,
      blurCount: guide.steps.reduce((n, st) => n + (st.blurs ? st.blurs.length : 0) + (st.lockedBlurs || 0), 0),
      site: WM.hostOf((guide.steps.find((st) => st.url) || {}).url || ''),
    };
    const i = index.findIndex((g) => g.id === guide.id);
    if (i >= 0) index[i] = entry;
    else index.unshift(entry);
    await chrome.storage.local.set({ guideIndex: index });
  },

  async deleteGuide(id) {
    await chrome.storage.local.remove('guide:' + id);
    const index = (await WM.getIndex()).filter((g) => g.id !== id);
    await chrome.storage.local.set({ guideIndex: index });
  },

  async newGuide(title) {
    const guide = {
      id: WM.uid(),
      title: title || 'Untitled walkthrough',
      createdAt: Date.now(),
      steps: [],
    };
    await WM.saveGuide(guide);
    return guide;
  },

  // Permission pattern for one website, e.g. "https://myportal.example.com/*".
  sitePattern(url) {
    try {
      const u = new URL(url);
      if (!/^https?:$/.test(u.protocol)) return null;
      return `${u.protocol}//${u.hostname}/*`;
    } catch { return null; }
  },

  hostOf(url) {
    try { return new URL(url).host; } catch { return ''; }
  },

  uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  },
};

if (typeof self !== 'undefined') self.WM = WM;

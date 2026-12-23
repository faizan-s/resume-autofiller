// MV3 service worker: message router, storage, and injection into the frames we can legally reach.
// No host permissions are requested up front; cross-origin ATS iframes use optional permissions.
// P0-1 architecture: the ISOLATED-world bridge owns state, scan, match, SPA watching and all
// chrome.* messaging. The MAIN world is a minimal executor: it fills approved (fp, value) pairs
// and renders the overlay panel ONLY as a fallback when chrome.sidePanel is unavailable.
// P0-2: value application moved to ISOLATED too (native prototype setters and input.files =
// dt.files work there in Chromium); MAIN keeps fill.js ONLY for drop zones, whose page-realm drop
// handlers read the dataTransfer property defined on the page-realm event. MAIN renders the overlay
// panel as fallback UI and authenticates bridge messages with a per-session nonce.
const BRIDGE = ['src/shared/schema.js', 'src/shared/format.js', 'src/shared/jd.js', 'src/shared/qa.js', 'src/content/detect.js', 'src/content/match.js',
  'src/content/fill.js', 'src/content/scan.js', 'src/content/bridge.js'];
const MAIN_FILES = ['src/shared/schema.js', 'src/shared/format.js', 'src/shared/skills.js', 'src/content/detect.js',
  'src/content/fill.js', 'src/content/panel.js', 'src/content/main.js'];

async function readState() {
  const s = await chrome.storage.local.get(['profile', 'resumeFile', 'learned', 'eeoOptIn', 'qaBank']);
  return {
    profile: s.profile || {},
    file: s.resumeFile || null,
    learned: s.learned || {},
    eeoOptIn: !!s.eeoOptIn,
    qaBank: s.qaBank || [],
  };
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch (e) { return ''; }
}

// Inject into the top frame plus any subframe whose origin we already have access to. Returns the
// origins we could not reach, so the popup can offer an optional-permission grant.
async function inject(tabId) {
  const frames = await chrome.webNavigation.getAllFrames({ tabId });
  const blocked = [];
  for (const f of frames) {
    const origin = new URL(f.url).origin;
    const allowed = f.frameId === 0 || await chrome.permissions.contains({ origins: [origin] });
    if (!allowed) { blocked.push(origin); continue; }
    try {
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [f.frameId] }, files: BRIDGE, world: 'ISOLATED' });
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [f.frameId] }, files: MAIN_FILES, world: 'MAIN' });
    } catch (e) { blocked.push(origin); }   // activeTab covers the top frame only
  }
  return blocked;
}

// Inject + prime state into every reachable frame, WITHOUT opening any panel. Used before the
// side panel opens so the bridge is ready when the panel page says hello.
async function prepare(tabId, url) {
  const state = await readState();
  state.host = hostOf(url);
  const blocked = await inject(tabId);
  const res = await chrome.tabs.sendMessage(tabId, { type: 'RA:STATE', state: { ...state, blocked } });
  return { state, blocked, ok: res && res.ok };
}

// Overlay fallback path only (no chrome.sidePanel, e.g. Firefox sidebarAction builds).
async function openOverlay(tabId, url) {
  const out = await prepare(tabId, url);
  await chrome.tabs.sendMessage(tabId, { type: 'RA:OPEN' });
  return out;
}

// Test seam: the e2e harness drives prepare/openOverlay directly via CDP, because a service worker
// cannot receive its own chrome.runtime.sendMessage (and no extension page listens for RA:PREP).
globalThis.__rafTest = { prepare, openOverlay };

async function setBadge(tabId, text) {
  chrome.action.setBadgeText({ tabId, text });
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#2e7d32' });
}

// Runs only when no popup is configured; it is a user gesture, so sidePanel.open() may ride it.
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;
  const scheme = (tab.url || '').split(':')[0];
  if (scheme !== 'http' && scheme !== 'https') return;   // chrome://, file://, view-source: cannot be scripted
  if (chrome.sidePanel) {
    await chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
  } else {
    const out = await openOverlay(tab.id, tab.url);
    setBadge(tab.id, out.blocked.length ? '!' : '✓');
  }
});

// The side panel page is an extension page, so its messages land here, not in the content script.
// Route them to the tab's bridge, injecting (and priming state) first if the panel opened cold.
async function toContent(tabId, msg) {
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch (e) {
    await inject(tabId);
    const state = await readState();
    await chrome.tabs.sendMessage(tabId, { type: 'RA:STATE', state });
    return await chrome.tabs.sendMessage(tabId, msg);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    if (msg.type === 'RA:LEARN') {
      const s = await chrome.storage.local.get(['learned']);
      const learned = s.learned || {};
      const scope = msg.scope || msg.host || '';   // msg.host: legacy senders before company scoping
      const map = learned[scope] || {};
      map[msg.fp] = msg.key;
      learned[scope] = map;
      await chrome.storage.local.set({ learned });
      sendResponse({ ok: true });
    } else if (msg.type === 'RA:STATE') {
      sendResponse({ state: await readState() });
    } else if (msg.type === 'RA:PREP') {
      sendResponse(await prepare(msg.tabId, msg.url || ''));
    } else if (msg.type === 'RA:OPEN') {
      sendResponse(await openOverlay(msg.tabId, msg.url || (sender.tab && sender.tab.url) || ''));
    } else if (msg.type === 'RA:CLOSE') {
      sendResponse(await chrome.tabs.sendMessage(msg.tabId, { type: 'RA:CLOSE' }));
    } else if (msg.type === 'RA:PANEL_HELLO' || msg.type === 'RA:EDIT' || msg.type === 'RA:FILL' || msg.type === 'RA:UNDO') {
      sendResponse(await toContent(msg.tabId, msg));
    } else {
      sendResponse({ ok: false });
    }
  })();
  return true;   // async response
});

// Popup: status, panel launch, EEO opt-in, optional-permission grant for cross-origin frames.
const $ = (id) => document.getElementById(id);

// Declared as optional_permissions in the manifest; the popup asks for them only when a frame is blocked.
const OPTIONAL_HOSTS = [
  '*://*.greenhouse.co/*', '*://*.lever.co/*', '*://*.ashbyhq.com/*', '*://*.workday.com/*',
  '*://*.myworkdayjobs.com/*', '*://*.smartrecruiters.com/*', '*://*.icims.com/*', '*://*.taleo.net/*',
  '*://*.jobvite.com/*', '*://*.zoho.com/*', '*://*.bamboohr.com/*', '*://*.recruitee.com/*',
];

async function activeTab() {
  return (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
}

async function init() {
  const tab = await activeTab();
  const { state } = await chrome.runtime.sendMessage({ type: 'RA:STATE' });
  const ready = state.profile && Object.keys(state.profile).length > 0;

  $('status').textContent = ready
    ? `Profile: ${state.profile.fullName || state.profile.firstName || 'set'} · resume: ${state.file ? state.file.name : 'none'}`
    : 'No resume imported yet. Open Options to import one.';
  $('eeo').checked = state.eeoOptIn;
  $('open').disabled = !ready;

  const scheme = (tab.url || '').split(':')[0];
  if (scheme !== 'http' && scheme !== 'https') {
    $('open').disabled = true;
    $('frames').textContent = 'This page cannot be scripted (chrome://, file://, store pages).';
  }

  // Prime is now done by the service worker (RA:PREP), which also injects; the popup no longer
  // pushes state straight at the tab.
  $('open').addEventListener('click', async () => {
    // sidePanel.open() must ride the click gesture, so it runs first — an await before it would drop
    // the gesture. The panel self-primes via RA:PANEL_HELLO, so the RA:PREP below only adds the
    // blocked-frame info and primes the overlay-fallback path.
    if (chrome.sidePanel) await chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
    const out = await chrome.runtime.sendMessage({ type: 'RA:PREP', tabId: tab.id, url: tab.url });
    if (out && out.blocked && out.blocked.length) {
      const origins = [...new Set(out.blocked)];
      $('frames').textContent = `Skipped ${origins.length} frame(s) without access: ${origins.join(', ')}. `
        + 'Grant access to fill fields inside those application frames.';
      $('grant').classList.remove('hidden');
    }
    if (chrome.sidePanel) {
      $('frames').textContent = 'Side panel opened. Review, then press Fill.';
    } else {
      // Fallback (no side panel API): the injected overlay in the page.
      const out2 = await chrome.runtime.sendMessage({ type: 'RA:OPEN', tabId: tab.id, url: tab.url });
      $('frames').textContent = out2 && out2.ok ? 'Overlay opened. Review, then press Fill.' : 'Page not reachable.';
    }
  });

  $('grant').addEventListener('click', async () => {
    // permissions.request must ride a real user gesture, so it runs here in the popup and not in the
    // service worker's message handler.
    const ok = await chrome.permissions.request({ origins: OPTIONAL_HOSTS });
    $('frames').textContent = ok ? 'Access granted. Press "Open panel" again.' : 'Access declined; frames will stay unfilled.';
    $('grant').classList.add('hidden');
  });

  $('eeo').addEventListener('change', async () => {
    await chrome.storage.local.set({ eeoOptIn: $('eeo').checked });
    $('frames').textContent = $('eeo').checked
      ? 'EEO opt-in is on: demographic fields will be filled from your profile.'
      : 'EEO fields stay blocked.';
  });

  $('options').addEventListener('click', (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
}

init();

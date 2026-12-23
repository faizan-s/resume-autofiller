// Side panel review UI (primary path since P0-1). This is an extension page, so the web page can
// never style over, inspect or remove it, it survives SPA route changes on its own, and its
// keyboard shortcuts cannot collide with the page's.
//
// Flow: hello the active tab's content-script bridge (RA:PANEL_HELLO, routed by the service
// worker, which injects on a cold open) -> receive RA:PROPOSALS pushes -> render with panel.js
// in bare mode -> edits/fills go back as RA:EDIT / RA:FILL, again routed by the service worker.
// Proposals from every reachable frame of the tab are merged by field fingerprint.
(() => {
  const NS = (globalThis.RAF ??= {});
  const stateEl = document.getElementById('state');
  const rows = new Map();          // fp -> serialized proposal (last push wins)
  let tabId = null;
  let rendered = false;

  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);

  // P3: skill gap. The bridge pushes the job-description text (page content) as RA:JD; the skill
  // dictionary lives here in the panel, so the diff never mixes JD text with profile data.
  let jdText = '';
  let resumeSkills = '';

  function renderGap() {
    if (!jdText || !NS.jd) return;
    const g = NS.jd.gap(jdText, resumeSkills);
    let el = document.getElementById('gap');
    if (!el) {
      el = document.createElement('div');
      el.id = 'gap';
      document.body.appendChild(el);
    }
    const list = (xs) => (xs.length ? xs.join(', ') : 'none');
    el.innerHTML = '<b>Skill gap vs this job description</b>'
      + '<div class="miss">Missing from your resume: ' + list(g.missing) + '</div>'
      + '<div class="have">Already covered: ' + list(g.matched) + '</div>';
  }

  async function init() {
    // P3: the resume's skills come from chrome.storage via the service worker (RA:STATE), so the
    // gap section works even before any page proposals arrive.
    const st = await send({ type: 'RA:STATE' });
    resumeSkills = (st && st.state && st.state.profile && st.state.profile.skills) || '';
    renderGap();

    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (!tab || !tab.id) { stateEl.textContent = 'No active tab.'; return; }
    tabId = tab.id;
    send({ type: 'RA:PANEL_HELLO', tabId });
  }

  function renderAll() {
    if (!rows.size) return;
    stateEl.remove();
    NS.panel.render(document, [...rows.values()], {
      bare: true,
      keys: NS.schema.fields,
      onKey: (p, key) => send({ type: 'RA:EDIT', tabId, fp: p.field.fp, key }),
      onValue: (p, value) => send({ type: 'RA:EDIT', tabId, fp: p.field.fp, value }),
      // The bridge answers with the fill status; its own re-push then refreshes the rows too.
      onFill: async (p) => {
        const out = await send({ type: 'RA:FILL', tabId,
          item: { fp: p.field.fp, value: p.value, key: p.key, kind: p.field.kind } });
        return (out && out.status) || 'needs-manual';
      },
      // Undo reverts every fill this session; the bridge snapshots prior values before mutating.
      onUndo: async () => { await send({ type: 'RA:UNDO', tabId }); },
    });
    rendered = true;
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'RA:JD') {
      // shortcut: several frames may push RA:JD; the first non-empty text wins
      if (msg.text && !jdText) { jdText = msg.text; renderGap(); }
      return;
    }
    if (msg.type !== 'RA:PROPOSALS' || !Array.isArray(msg.proposals)) return;
    for (const p of msg.proposals) rows.set(p.field.fp, p);
    renderAll();
  });

  init();
})();
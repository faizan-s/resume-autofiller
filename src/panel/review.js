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
  const barNote = document.getElementById('barNote');
  const rows = new Map();          // fp -> serialized proposal (last push wins)
  let tabId = null;
  let rendered = false;

  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);

  // P3: skill gap. The bridge pushes the job-description text (page content) as RA:JD; the skill
  // dictionary lives here in the panel, so the diff never mixes JD text with profile data.
  let jdText = '';
  let resumeSkills = '';
  let versions = [];   // [{id, name, hasFile, savedAt}] metadata for the version dropdown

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
    const pct = Math.round(g.coverage * 100);
    const VERDICT = { strong: 'Strong match', good: 'Good match', partial: 'Partial match', limited: 'Limited comparison', gap: 'Skill gap', none: 'No skills detected' };
    // show the sample size so a 100%-of-1 JD does not read as a clean sweep
    const detail = g.jdCount ? `${pct}% of ${g.jdCount} detected JD skill${g.jdCount === 1 ? '' : 's'}` : 'nothing to compare';
    el.innerHTML = '<b>Match vs this job description</b>'
      + `<div class="verdict v-${g.verdict}">${VERDICT[g.verdict]} &mdash; ${detail}</div>`
      + `<div class="bar"><div class="fill" style="width:${pct}%"></div></div>`
      + '<div class="miss">Missing from your resume: ' + list(g.missing) + '</div>'
      + '<div class="have">Already covered: ' + list(g.matched) + '</div>';
  }

  async function init() {
    // P3: the resume's skills come from chrome.storage via the service worker (RA:STATE), so the
    // gap section works even before any page proposals arrive.
    const st = await send({ type: 'RA:STATE' });
    resumeSkills = (st && st.state && st.state.profile && st.state.profile.skills) || '';
    versions = (st && st.state && st.state.versions) || [];
    renderGap();
    document.getElementById('refresh').addEventListener('click', async () => {
      barNote.textContent = 'Refreshing…';
      const out = await send({ type: 'RA:REFRESH', tabId });
      if (out && out.state && out.state.profile) {
        resumeSkills = out.state.profile.skills || '';
        versions = out.state.versions || versions;
        renderGap();
      }
      barNote.textContent = '';
    });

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
      versions,
      // Switch the active resume: the service worker writes the version's profile + file to storage
      // and re-primes the bridge, which re-pushes proposals; the response carries the fresh state.
      onLoadVersion: async (id) => {
        barNote.textContent = 'Switching resume version…';
        const out = await send({ type: 'RA:LOAD_VERSION', tabId, id });
        if (out && out.ok && out.state) {
          versions = out.state.versions || versions;
          resumeSkills = (out.state.profile && out.state.profile.skills) || '';
          renderGap();
          barNote.textContent = 'Resume version switched.';
        } else {
          barNote.textContent = 'Could not load that version.';
        }
      },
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
    barNote.textContent = '';
  });

  init();
})();
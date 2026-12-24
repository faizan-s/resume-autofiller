// MAIN world: minimal executor, not the brain (P0-1/P0-2). The ISOLATED-world bridge owns state,
// scan, match and every fill except drop zones; this realm receives only approved (fp, value)
// drop-zone pairs, returns statuses, and renders the overlay panel as fallback UI when
// chrome.sidePanel is unavailable. Every bridge message carries a per-session nonce (P0-2): we
// post 'ready' on load, the bridge answers once with the nonce, and messages without a matching
// nonce are dropped. The nonce lives in this closure, never on a page-reachable global.
(() => {
  if (globalThis.__rafMain) return;   // re-injection must not stack listeners
  globalThis.__rafMain = true;
  const NS = (globalThis.RAF ??= {});
  const CH = 'raf-bridge';
  let nonce = null;
  const uuid = () => (globalThis.crypto && crypto.randomUUID)
    ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now();
  const toBridge = (type, payload) => window.postMessage({ [CH]: type, from: 'raf-main', nonce, ...payload }, location.origin);

  // Field index for fills: fingerprint -> field, rebuilt at fill time so a changed page cannot
  // leave stale element references behind.
  function fieldIndex(doc) {
    const byFp = new Map();
    for (const f of NS.detect.scan(doc)) byFp.set(f.fp, f);
    return byFp;
  }

  function runFill(reqId, items, opts) {
    const results = items.map((item) => {
      const field = fieldIndex(document).get(item.fp);
      if (!field) return { fp: item.fp, status: 'needs-manual' };
      const stats = {};
      const ctx = { file: opts.file || null, eeoOptIn: !!opts.eeo, key: item.key, stats };
      const done = (status) => ({ fp: item.fp, status, added: stats.added, want: stats.want });
      try {
        const out = NS.fill.fillField(field, item.value, ctx);
        if (out && typeof out.then === 'function') {
          return out.then(done).catch(() => ({ fp: item.fp, status: 'needs-manual' }));
        }
        return done(out);
      } catch (e) {
        return { fp: item.fp, status: 'needs-manual' };
      }
    });
    return Promise.all(results).then((resolved) => toBridge('filled', { reqId, results: resolved }));
  }

  // Overlay fallback: rendered by the bridge's 'open' with serialized proposals attached.
  // A page-realm crash must show on screen, not silently kill the panel.
  function openOverlay(doc, proposals, versions) {
    try {
      NS.panel.render(doc, proposals || [], {
        keys: NS.schema.fields,
        versions: versions || [],
        // Overlay-initiated version switch: route it to the ISOLATED bridge, which asks the service
        // worker to make it active and re-posts 'open' with the new resume's proposals.
        onLoadVersion: (id) => { toBridge('load-version', { id }); },
        onKey: (proposal, key) => {
          proposal.key = key;
          proposal.status = key ? 'ready' : 'skip';
          if (key) toBridge('learn', { scope: NS.detect.scopeOf(location.href), fp: proposal.field.fp, key });
        },
        onValue: (proposal, value) => { proposal.value = value; },
        // fillField returns a status, or a Promise of one for comboboxes. ctx.key tells fill.js
        // this is the skills field, so it fans the list out one skill at a time; stats carry the
        // added/want counts back onto the proposal for the panel's badge.
        // The bridge runs the fill and answers with 'filled' (same reqId); its drop-zone echo of
        // our own result comes back as from:'raf-main' and is ignored here.
        onFill: (proposal) => {
          const reqId = uuid();
          const item = { fp: proposal.field.fp, value: proposal.value, key: proposal.key,
            kind: proposal.field.kind };
          toBridge('fill-req', { reqId, item });
          return new Promise((resolve) => {
            const timer = setTimeout(() => {
              window.removeEventListener('message', onMsg);
              resolve('needs-manual');
            }, 8000);
            const onMsg = (e) => {
              const d = e.data;
              if (e.source !== window || !d || d.from !== 'raf-bridge' || d[CH] !== 'filled') return;
              if (!nonce || d.nonce !== nonce || d.reqId !== reqId) return;
              const r = (d.results || []).find((x) => x.fp === item.fp);
              if (!r) return;
              clearTimeout(timer);
              window.removeEventListener('message', onMsg);
              if (r.added !== undefined) { proposal.added = r.added; proposal.want = r.want; }
              resolve(r.status || 'needs-manual');
            };
            window.addEventListener('message', onMsg);
          });
        },
        // Overlay fallback: undo runs in the ISOLATED bridge, where the snapshots live, so route it.
        onUndo: () => { toBridge('undo-req', {}); },
      });
    } catch (e) {
      const p = NS.panel.render(doc, [], { keys: [], onKey: () => {}, onValue: () => {}, onFill: () => {} });
      p.querySelector('.note').textContent = 'Panel failed: ' + (e && e.message);
    }
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.from !== 'raf-bridge' || !d[CH]) return;
    if (d[CH] === 'nonce') { nonce = d.nonce || null; return; }
    if (!nonce || d.nonce !== nonce) return;   // forged or from a stale instance: drop
    if (d[CH] === 'fill') runFill(d.reqId, d.items || [], d);
    else if (d[CH] === 'open') openOverlay(document, d.proposals, d.versions);
    else if (d[CH] === 'close') NS.panel.unmount(document);
  });

  // Handshake: ask the bridge for the session nonce; it answers exactly once.
  window.postMessage({ [CH]: 'ready', from: 'raf-main' }, location.origin);

  NS.content = { runFill, openOverlay };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS;
})();

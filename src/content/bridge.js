// Isolated world: the extension's brain. Owns profile state, field scan/match, SPA watching and
// every chrome.* call. The MAIN world never sees the profile: it only receives approved
// (fp, value) fill pairs and returns per-field statuses.
//
// chrome.runtime messages (bridge <-> service worker / side panel page):
//   RA:STATE        <- popup/SW: profile state. Stored here; NEVER forwarded into the page realm.
//   RA:PANEL_HELLO  <- side panel page (routed by SW): scan+match now, start SPA watch, push.
//   RA:PROPOSALS    -> side panel page: serialized proposals (labels/values/statuses only).
//   RA:EDIT         <- side panel page (routed by SW): {fp, key?, value?}; key remaps are learned,
//                     except for P0-3 hard-blocked fields (blocklist), which are never stored.
//   RA:FILL         <- side panel page (routed by SW): one approved {fp, value, key, kind}.
//   RA:LEARN        -> SW: store a learned remap for this hostname.
//   RA:OPEN / RA:CLOSE <-> SW: overlay fallback lifecycle (no chrome.sidePanel available).
// window postMessage (ISOLATED <-> MAIN), every message carries from + the session nonce:
//   ready    <- MAIN posts this on load; the bridge answers once with {nonce} (handshake).
//   nonce    -> MAIN: the session nonce; MAIN keeps it in a closure and drops any message
//                     whose nonce does not match.
//   fill     -> MAIN: drop-zone fills ONLY — {reqId, items:[{fp, value, key, kind}], eeo, file}.
//                     The one kind that needs the page realm: a page drop handler reads the
//                     dataTransfer property defined on the page-realm event wrapper. All other
//                     kinds (text/select/radio/checkbox/combobox/file/contenteditable) are applied
//                     in ISOLATED and never cross into the page realm.
//   filled   <- MAIN: {reqId, results:[{fp, status, added?, want?}]} — statuses only, no values.
//   fill-req <- MAIN: overlay-initiated drop-zone fill (fallback mode only).
//   open/close -> MAIN: overlay fallback lifecycle, with serialized proposals on open.
//   learn    <- MAIN: {host, fp, key} remap chosen in the overlay.
// shortcut: the ready->nonce handshake crosses window.postMessage, so a page script that sniffs
// it can learn the nonce. The nonce blocks forged, replayed and blind messages (other extensions,
// stale instances, page scripts that never observed the handshake); it is not a hard boundary
// against a sniffing page. Upgrade path: a challenge/response the page cannot predict.
(() => {
  if (globalThis.__rafBridge) return;   // re-injection must not stack listeners
  globalThis.__rafBridge = true;
  const NS = (globalThis.RAF ??= {});
  const CH = 'raf-bridge';
  let state = null;
  let proposals = [];
  let watching = false;
  let helloPending = false;   // panel opened before state arrived
  let lastFillAt = 0;
  let nonceSent = false;      // answer the handshake only once
  const edits = new Map();    // fp -> {key?, value?}: user edits survive SPA re-scans
  const pending = new Map();  // reqId -> resolve, for drop-zone fills awaiting MAIN's result

  const host = () => { try { return location.hostname; } catch (e) { return ''; } };
  // Learned mappings are scoped to the company, not just the host: shared ATS boards serve many
  // employers, so a remap learned on one company's form must not leak to another's.
  const scope = () => { try { return (NS.detect && NS.detect.scopeOf ? NS.detect.scopeOf(location.href) : '') || host(); } catch (e) { return host(); } };
  const uuid = () => (globalThis.crypto && crypto.randomUUID)
    ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now();
  // Session nonce: lives in this closure only — never placed on globalThis, so page scripts
  // cannot read it out of the isolated world's globals.
  const NONCE = uuid();

  // Only display data crosses to the UI: no profile objects, no DOM refs, no radios/el.
  // The question bank is saved answers (not profile data), so it may cross so the panel can suggest them.
  const serialize = (p) => ({
    field: { fp: p.field.fp, label: p.field.label, kind: p.field.kind,
      name: p.field.name, required: !!p.field.required },
    value: p.value, key: p.key, status: p.status, confidence: p.confidence, group: p.group,
    cardIndex: typeof p.cardIndex === 'number' ? p.cardIndex : -1,
    blockedReason: p.blockedReason || '',
    __qaBank: p.__qaBank || [],
  });

  function rescan() {
    if (!state) return;
    proposals = NS.match.build(NS.detect.scan(document), state.profile || {}, state.learned || {},
      scope(), { file: state.file, eeoOptIn: state.eeoOptIn });
    const bank = state.qaBank || [];
    for (const p of proposals) {
      p.__qaBank = bank;   // the panel matches saved answers against this bank
      const e = edits.get(p.field.fp);
      if (e) {
        if (e.key !== undefined) p.key = e.key;
        if (e.value !== undefined) p.value = e.value;
      }
    }
    pushJD();
  }

  const push = () => { chrome.runtime.sendMessage({
    type: 'RA:PROPOSALS', host: host(), proposals: proposals.map(serialize),
  }).catch(() => {}); };

  // P3: the job description is page content, not profile data. Extract it here (ISOLATED) and push
  // the plain text to the panel, which holds the skill dictionary and does the gap diff. Only push
  // when the text changes, so SPA re-scans do not spam the panel.
  let lastJD = '';
  const pushJD = () => {
    if (!NS.jd) return;
    const text = NS.jd.extractText(document);
    if (!text || text === lastJD) return;
    lastJD = text;
    chrome.runtime.sendMessage({ type: 'RA:JD', text }).catch(() => {});
  };

  function startWatch() {
    if (watching || !NS.scan) return;
    watching = true;
    NS.scan.watch(document, () => {
      // Filling types into the page, which fires the observer; ignore mutations shortly after a
      // fill so re-scan cannot clobber the user's edits mid-review.
      if (Date.now() - lastFillAt < 2500) return;
      const before = JSON.stringify(proposals.map(serialize));
      rescan();
      if (JSON.stringify(proposals.map(serialize)) !== before) push();
    });
  }

  // One fill path for both UIs. Blocked/EEO rows are re-checked here, before anything is applied.
  // P0-2: every kind except drop zones is applied in ISOLATED — native prototype setters and
  // DataTransfer work there in Chromium — so only the approved pair ever crosses into the page realm.
  async function fillOne(item) {
    if (!state || !proposals.length) return { ok: false, status: 'needs-manual' };
    const p = proposals.find((x) => x.field.fp === item.fp);
    if (!p) return { ok: false, status: 'needs-manual' };
    if (p.status === 'blocked' && (p.hardBlocked || !state.eeoOptIn)) return { ok: true, status: 'blocked' };
    lastFillAt = Date.now();
    if (item.kind === 'dropzone') {
      // The one kind needing MAIN: a page drop handler reads the dataTransfer property defined on
      // the page-realm event wrapper, which an ISOLATED-world defineProperty cannot reach.
      const reqId = uuid();
      window.postMessage({ [CH]: 'fill', from: 'raf-bridge', nonce: NONCE, reqId,
        items: [{ fp: item.fp, value: item.value, key: item.key, kind: item.kind }],
        eeo: !!state.eeoOptIn, file: state.file || null }, location.origin);
      return await new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(reqId);
          resolve({ ok: false, status: 'needs-manual' });
        }, 8000);
        pending.set(reqId, (results) => {
          clearTimeout(timer);
          const r = (results && results[0]) || { status: 'needs-manual' };
          p.status = r.status;
          if (r.added !== undefined) { p.added = r.added; p.want = r.want; }
          push();
          resolve({ ok: true, status: r.status });
        });
      });
    }
    const field = (NS.detect.scan(document) || []).find((f) => f.fp === item.fp);
    if (!field) return { ok: false, status: 'needs-manual' };
    const stats = {};
    try {
      const out = NS.fill.fillField(field, item.value,
        { file: state.file || null, eeoOptIn: !!state.eeoOptIn, key: item.key, stats });
      const status = out && typeof out.then === 'function' ? await out : out;
      p.status = status;
      if (stats.added !== undefined) { p.added = stats.added; p.want = stats.want; }
      push();
      return { ok: true, status };
    } catch (e) {
      return { ok: false, status: 'needs-manual' };
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    (async () => {
      if (msg.type === 'RA:STATE') {
        state = msg.state;
        startWatch();
        if (helloPending) helloPending = false;
        rescan();   // state may have changed since the last scan (e.g. EEO toggled)
        if (proposals.length) push();
        sendResponse({ ok: true });
      } else if (msg.type === 'RA:PANEL_HELLO') {
        if (!state) helloPending = true;
        else { rescan(); startWatch(); push(); }
        sendResponse({ ok: true });
      } else if (msg.type === 'RA:EDIT') {
        const p = proposals.find((x) => x.field.fp === msg.fp);
        if (!p) { sendResponse({ ok: false }); return; }
        // P0-3: never store a learned answer for a hard-blocked field (blocklist), and never let a
        // remap un-block a soft-blocked row while the EEO opt-in is off.
        if (p.hardBlocked) {
          console.warn(`Resume Autofill: refusing to learn a remap for blocked field "${p.field.label}" (${p.blockedReason}).`);
          sendResponse({ ok: false, blocked: true });
          return;
        }
        if (p.blocked && !state.eeoOptIn) { sendResponse({ ok: false, blocked: true }); return; }
        if (msg.key !== undefined) {
          p.key = msg.key;
          p.status = msg.key ? 'ready' : 'skip';
          if (msg.key) {
            edits.set(p.field.fp, { ...(edits.get(p.field.fp) || {}), key: msg.key });
            // P0-3 will screen the learned answer against the sensitive-field blocklist first.
            chrome.runtime.sendMessage({ type: 'RA:LEARN', scope: scope(), fp: p.field.fp, key: msg.key }).catch(() => {});
          }
        }
        if (msg.value !== undefined) {
          p.value = msg.value;
          edits.set(p.field.fp, { ...(edits.get(p.field.fp) || {}), value: msg.value });
        }
        sendResponse({ ok: true });
      } else if (msg.type === 'RA:FILL') {
        sendResponse(await fillOne(msg.item || {}));
      } else if (msg.type === 'RA:UNDO') {
        const n = NS.fill && NS.fill.undoAll ? NS.fill.undoAll() : 0;
        sendResponse({ ok: true, undone: n });
      } else if (msg.type === 'RA:OPEN') {
        rescan();
        startWatch();
        window.postMessage({ [CH]: 'open', from: 'raf-bridge', nonce: NONCE,
          proposals: proposals.map(serialize), versions: (state && state.versions) || [] }, location.origin);
        sendResponse({ ok: true });
      } else if (msg.type === 'RA:CLOSE') {
        window.postMessage({ [CH]: 'close', from: 'raf-bridge', nonce: NONCE }, location.origin);
        sendResponse({ ok: true });
      }
    })();
    return true;   // async response
  });

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.from !== 'raf-main' || !d[CH]) return;
    if (d[CH] === 'ready') {
      // Handshake: MAIN has no nonce yet, so this one message cannot carry it. It requests nothing
      // and changes nothing; answering it once with the nonce is the whole exposure.
      if (!nonceSent) {
        nonceSent = true;
        window.postMessage({ [CH]: 'nonce', from: 'raf-bridge', nonce: NONCE }, location.origin);
      }
      return;
    }
    if (d.nonce !== NONCE) return;   // forged, replayed, or from a stale instance: drop
    if (d[CH] === 'filled') {
      const done = pending.get(d.reqId);
      if (done) { pending.delete(d.reqId); done(d.results); }
    } else if (d[CH] === 'learn') {
      chrome.runtime.sendMessage({ type: 'RA:LEARN', scope: d.scope, fp: d.fp, key: d.key }).catch(() => {});
    } else if (d[CH] === 'fill-req') {
      // Overlay-initiated fill (fallback mode): run it here and answer MAIN so its row updates.
      (async () => {
        const reqId = d.reqId || uuid();
        const item = d.item || {};
        const out = await fillOne(item);
        const p = proposals.find((x) => x.field.fp === item.fp);
        window.postMessage({ [CH]: 'filled', from: 'raf-bridge', nonce: NONCE, reqId,
          results: [{ fp: item.fp, status: out.status,
            added: p ? p.added : undefined, want: p ? p.want : undefined }] }, location.origin);
      })();
    } else if (d[CH] === 'undo-req') {
      // Overlay-initiated undo (fallback mode): revert fills here, where the snapshots live.
      if (NS.fill && NS.fill.undoAll) NS.fill.undoAll();
    } else if (d[CH] === 'load-version') {
      // Overlay-initiated version switch (fallback mode): make it active via the service worker, then
      // re-render the overlay with the new resume's proposals. The SW re-primes this bridge too
      // (RA:STATE); that re-scan is harmless — the re-post below is what refreshes the overlay.
      (async () => {
        const out = await chrome.runtime.sendMessage({ type: 'RA:LOAD_VERSION', id: d.id }).catch(() => null);
        if (out && out.ok && out.state) {
          state = out.state;
          rescan();
          window.postMessage({ [CH]: 'open', from: 'raf-bridge', nonce: NONCE,
            proposals: proposals.map(serialize), versions: state.versions || [] }, location.origin);
        }
      })();
    }
  });
})();
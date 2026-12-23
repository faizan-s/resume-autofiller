// Fill appliers. Pure DOM, no chrome.* calls. Injected into BOTH worlds: ISOLATED applies every kind
// except drop zones (native setters and DataTransfer work there in Chromium); MAIN applies only drop
// zones, whose page-realm drop handler reads the dataTransfer defined on the page-realm event.
(() => {
  const NS = (globalThis.RAF ??= {});

  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const view = (el) => el.ownerDocument.defaultView;

  function fire(el, type) {
    el.dispatchEvent(new (view(el)).Event(type, { bubbles: true, cancelable: true }));
  }

  // React redefines `value` on the instance and keeps its tracker in sync, so `el.value = v` leaves
  // React convinced nothing changed and onChange never fires. Writing through the prototype
  // descriptor bypasses that override; the input event we dispatch then lands as a real change.
  function nativeSet(el, value) {
    const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;   // non-HTML realm fallback
  }

  function nativeSetChecked(el, checked) {
    const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'checked');
    if (desc && desc.set) desc.set.call(el, checked);
    else el.checked = checked;
  }

  function nativeToggle(el) {
    nativeSetChecked(el, !el.checked);
    el.dispatchEvent(new (view(el)).MouseEvent('click', { bubbles: true, cancelable: true }));
  }

  function applyText(el, value) {
    const v = String(value);
    nativeSet(el, v);
    fire(el, 'input'); fire(el, 'change'); fire(el, 'blur');
    return clean(el.value) === clean(v) ? 'filled' : 'needs-manual';
  }

  function applySelect(el, value) {
    const want = norm(value);
    const opts = Array.from(el.options);
    const pick = opts.find((o) => norm(o.value) === want)
      || opts.find((o) => norm(o.textContent) === want)
      || opts.find((o) => norm(o.textContent).startsWith(want) && want.length > 2)
      || opts.find((o) => want.includes(norm(o.textContent)) && norm(o.textContent).length > 2);
    if (!pick) return 'needs-manual';   // the site's list has no matching option
    nativeSet(el, pick.value);
    fire(el, 'input'); fire(el, 'change'); fire(el, 'blur');
    return el.value === pick.value ? 'filled' : 'needs-manual';
  }

  function applyRadio(field, value) {
    const want = norm(value);
    const radios = field.radios && field.radios.length ? field.radios : [field.el];
    for (const r of radios) {
      const label = clean((r.labels[0] && r.labels[0].textContent) || '');
      if (norm(r.value) === want || norm(label) === want) {
        for (const other of radios) if (other.checked && other !== r) nativeToggle(other);
        if (!r.checked) nativeToggle(r);
        fire(r, 'change');
        return r.checked ? 'filled' : 'needs-manual';
      }
    }
    return 'needs-manual';
  }

  function applyCheckbox(el, value) {
    const want = ['yes', 'true', '1', 'checked', 'on', 'y'].includes(norm(value));
    if (el.checked !== want) {
      // A dispatched click runs activation behavior, which toggles. Pre-set the opposite so the
      // toggle lands on the target, and React's tracker sees the flip as a real change.
      nativeSetChecked(el, !want);
      el.dispatchEvent(new (view(el)).MouseEvent('click', { bubbles: true, cancelable: true }));
    }
    fire(el, 'change'); fire(el, 'blur');
    return el.checked === want ? 'filled' : 'needs-manual';
  }

  function bytesOf(file, w) {
    if (file.bytes) return file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes);
    const b64 = (file.dataUrl || '').split(',')[1] || '';   // options.js stores base64; a JSON trip loses typed arrays
    const s = w.atob(b64);
    const u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  }

  function makeFile(w, file) {
    return new w.File([bytesOf(file, w)], file.name, { type: file.mime || 'application/octet-stream' });
  }

  function applyFile(el, file) {
    const w = view(el);
    if (typeof w.DataTransfer !== 'function' || typeof w.File !== 'function') return 'needs-manual';
    const dt = new w.DataTransfer();
    dt.items.add(makeFile(w, file));
    try { el.files = dt.files; } catch (e) { return 'needs-manual'; }   // file inputs apply in ISOLATED on Chromium; catch is the safety net
    fire(el, 'change');
    return el.files.length > 0 ? 'filled' : 'needs-manual';
  }

  function applyDropzone(el, file) {
    const w = view(el);
    if (typeof w.DataTransfer !== 'function' || typeof w.File !== 'function') return 'needs-manual';
    const dt = new w.DataTransfer();
    dt.items.add(makeFile(w, file));
    for (const t of ['dragenter', 'dragover', 'drop']) {
      const ev = new w.Event(t, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'dataTransfer', { value: dt });
      el.dispatchEvent(ev);
    }
    return 'needs-verify';   // drop-zone uploaders give nothing to read back; the reviewer confirms in the page
  }

  // Collect every rendered option (aria-controls box, the widget's own listbox, and body-level
  // portals) and classify the typed value against them. Only an exact match or a single
  // high-confidence containment match is safe to click; anything else must not be guessed.
  function pickOption(el, value) {
    const d = el.ownerDocument;
    const want = norm(value);
    if (!want) return { option: null, kind: 'none' };
    const seen = new Set();
    const opts = [];
    const push = (o) => { if (o !== el && !seen.has(o)) { seen.add(o); opts.push(o); } };
    const ctl = el.getAttribute('aria-controls');
    if (ctl) { const b = d.getElementById(ctl); if (b) b.querySelectorAll('[role=option], [role=menuitem]').forEach(push); }
    const wrap = el.closest('[role=combobox]') || el.parentElement;
    if (wrap) { const b = wrap.querySelector('[role=listbox], [role=menu], [role=list]'); if (b) b.querySelectorAll('[role=option], [role=menuitem]').forEach(push); }
    d.body.querySelectorAll('[role=option], [role=menuitem]').forEach(push);
    if (!opts.length) return { option: null, kind: 'none' };
    const exact = opts.filter((o) => norm(o.textContent) === want
      || norm(o.getAttribute('data-value') || o.getAttribute('value') || '') === want);
    if (exact.length === 1) return { option: exact[0], kind: 'exact' };
    if (exact.length > 1) return { option: null, kind: 'ambiguous' };
    const contains = opts.filter((o) => {
      const t = norm(o.textContent);
      return (t.length > 2 && t.includes(want)) || (want.length > 2 && want.includes(t));
    });
    if (contains.length === 1) return { option: contains[0], kind: 'unique' };
    if (contains.length > 1) return { option: null, kind: 'ambiguous' };
    return { option: null, kind: 'nomatch' };
  }

  const landed = (el, value) => clean('value' in el ? el.value : el.textContent) === clean(String(value));

  // focus -> type -> click the option the widget renders, but only when exactly one option matches
  // with confidence. After the click the selection is verified (visible text plus the widget's own
  // selection state); when nothing matches, or several do, the typed text itself is the evidence.
  function applyCombobox(el, value, timeoutMs = 1200) {
    if (el.focus) el.focus();
    if ('value' in el) nativeSet(el, String(value));
    else el.textContent = String(value);
    fire(el, 'input');
    const w = view(el);
    const typed = () => (landed(el, value) ? 'filled' : 'needs-manual');
    const pick = pickOption(el, value);
    if (pick.kind === 'exact' || pick.kind === 'unique') return Promise.resolve(finishClick(el, pick.option));
    if (pick.kind === 'ambiguous' || pick.kind === 'nomatch') return Promise.resolve(typed());
    // 'none': the widget may render its option list later (typeahead / portal) — wait for it
    return new Promise((resolve) => {
      const finish = (status) => { clearTimeout(timer); mo.disconnect(); resolve(status); };
      const mo = new w.MutationObserver(() => {
        const p = pickOption(el, value);
        if (p.kind === 'exact' || p.kind === 'unique') finish(finishClick(el, p.option));
        else if (p.kind === 'ambiguous' || p.kind === 'nomatch') finish(typed());
      });
      const timer = setTimeout(() => finish(typed()), timeoutMs);
      mo.observe(w.document.body, { childList: true, subtree: true, attributes: true });
    });
  }

  function clickOption(el, opt) {
    opt.dispatchEvent(new (view(el)).MouseEvent('click', { bubbles: true, cancelable: true }));
    fire(el, 'change');
  }

  // The click only counts if the widget actually registered the pick: the option's value landed in
  // the box AND the widget reports a selection (aria-selected / aria-activedescendant / hidden input).
  function selectionLanded(el, opt) {
    const optText = clean(opt.textContent);
    const dv = clean(opt.getAttribute('data-value') || opt.getAttribute('value') || '');
    if (!(landed(el, optText) || (dv && landed(el, dv)))) return false;
    let stateOk = opt.getAttribute('aria-selected') === 'true';
    if (!stateOk) {
      const ad = el.getAttribute('aria-activedescendant');
      if (ad && opt.id && ad === opt.id) stateOk = true;
    }
    if (!stateOk) {
      const want = norm(dv || optText);
      const scope = el.form || el.closest('form') || el.ownerDocument;
      for (const h of scope.querySelectorAll('input[type=hidden]')) {
        if (norm(h.value) === want) { stateOk = true; break; }
      }
    }
    return stateOk;
  }

  function finishClick(el, opt) {
    clickOption(el, opt);
    return selectionLanded(el, opt) ? 'filled' : 'needs-manual';
  }

  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // A skill picker's own box is cleared when it commits a skill, so the typed text is not the
  // evidence. The chip appearing inside the widget is.
  function chipSeen(el, skill) {
    const box = el.closest('[role=combobox]');
    // an input that is itself a combobox: the chips live in its wrapper, not in the input
    const scope = (box && box !== el ? box : el.parentElement) || el.ownerDocument.body;
    const want = norm(skill);
    const re = new RegExp(`(^|[^a-z0-9])${escapeRe(want)}(?![a-z0-9])`, 'i');
    for (const n of scope.querySelectorAll('[role=option], [role=button], li, span, div, button')) {
      if (n === el) continue;   // the input's own typed text is not a committed chip
      const t = clean(n.textContent);
      if (t && re.test(norm(t))) return true;
    }
    return false;
  }

  // Free-typing pickers (LinkedIn style) commit on Enter, not on an option click.
  function pressEnter(el) {
    const w = view(el);
    for (const t of ['keydown', 'keyup']) {
      el.dispatchEvent(new w.KeyboardEvent(t, { key: 'Enter', bubbles: true, cancelable: true }));
    }
  }

  // One skill at a time: focus, type, click the option the widget renders. The picker's own box is
  // cleared when it commits, so the chip landing — not the typed text — is the evidence. If no option
  // ever appears, the widget is free-typing: press Enter and check the chip landed.
  function addSkillOne(el, skill, timeoutMs) {
    if (el.focus) el.focus();
    nativeSet(el, String(skill));
    fire(el, 'input');
    const w = view(el);
    const commit = (opt) => { clickOption(el, opt); return chipSeen(el, skill) ? 'filled' : 'needs-manual'; };
    const pick = pickOption(el, skill);
    if (pick.kind === 'exact' || pick.kind === 'unique') return Promise.resolve(commit(pick.option));
    return new Promise((resolve) => {
      const mo = new w.MutationObserver(() => {
        const p = pickOption(el, skill);
        if (p.kind === 'exact' || p.kind === 'unique') { clearTimeout(timer); mo.disconnect(); resolve(commit(p.option)); }
      });
      const timer = setTimeout(() => {
        mo.disconnect();
        pressEnter(el);
        resolve(chipSeen(el, skill) ? 'filled' : 'needs-manual');   // the site does not offer this skill
      }, timeoutMs);
      mo.observe(w.document.body, { childList: true, subtree: true, attributes: true });
    });
  }

  // Fans a skills list out into a skill-picker widget, and counts what landed so a partial fill
  // reports "needs-verify · 2/3 skills" instead of a blanket "filled".
  async function applySkills(el, list, ctx = {}) {
    const timeoutMs = ctx.timeoutMs || 1200;
    let added = 0;
    for (const skill of list) {
      const st = await addSkillOne(el, skill, timeoutMs);
      if (st === 'filled') added++;
      nativeSet(el, '');   // clear the box before the next skill
      fire(el, 'input');
    }
    const status = added === list.length ? 'filled' : added ? 'needs-verify' : 'needs-manual';
    if (ctx.stats) { ctx.stats.added = added; ctx.stats.want = list.length; }
    return status;
  }

  // A multi-select list of skills: select every offered option, count what is missing.
  function applySkillsSelect(el, list, ctx = {}) {
    let picked = 0;
    for (const skill of list) {
      const want = norm(skill);
      const o = Array.from(el.options).find((x) => norm(x.textContent) === want)
        || Array.from(el.options).find((x) => want.length > 2 && norm(x.textContent).includes(want));
      if (!o) continue;
      if (!o.selected) { o.selected = true; picked++; }
      else picked++;   // already selected counts as present
    }
    fire(el, 'change');
    const status = picked === list.length ? 'filled' : picked ? 'needs-verify' : 'needs-manual';
    if (ctx.stats) { ctx.stats.added = picked; ctx.stats.want = list.length; }
    return status;
  }

  // The skills fan-out only applies when this field is the skills field AND there is more than one
  // skill to add; a single skill stays on the normal combobox path.
  function skillsOf(value, ctx) {
    return ctx.key === 'skills' && NS.skills ? NS.skills.parse(value) : [];
  }

  function applyContentEditable(el, value) {
    const d = el.ownerDocument;
    const v = String(value);
    if (el.focus) el.focus();
    if (typeof d.execCommand === 'function' && (d.queryCommandSupported ? d.queryCommandSupported('insertText') : true)) {
      d.execCommand('insertText', false, v);   // keeps the rich-text editor's own bookkeeping
    }
    if (clean(el.textContent) !== clean(v)) el.textContent = v;   // no execCommand (jsdom, some editors)
    fire(el, 'input'); fire(el, 'blur');
    return clean(el.textContent) === clean(v) ? 'filled' : 'needs-manual';
  }

  // blocked lives in the schema, not in the field descriptor: ask the matcher what this field maps to.
  // A hard block (P0-3 blocklist) refuses the fill even with the EEO opt-in; a soft block
  // (EEO/demographic) only refuses while the opt-in is off.
  function blockInfo(field) {
    const p = (NS.match && NS.schema) ? NS.match.build([field], {}, {}, '')[0] : null;
    return { blocked: !!(field.blocked || (p && p.blocked)), hard: !!(p && p.hardBlocked) };
  }

  // Undo: snapshot each target's prior state before a fill mutates it, so one click reverts a bad
  // fill. Keyed by field fingerprint; file/dropzone fills are not snapshotted (a file input cannot
  // be un-set without DataTransfer). The panel's Undo button drains the stack via the bridge.
  const undoStack = new Map();   // fp -> record

  function snapshot(field) {
    const el = field.el, kind = field.kind;
    if (kind === 'radio') {
      const radios = (field.radios && field.radios.length ? field.radios : [el]);
      return { kind, radios: radios.map((r) => ({ el: r, checked: r.checked })) };
    }
    if (kind === 'checkbox') return { kind, el, checked: el.checked };
    if (kind === 'select') return { kind, el, selectedIndex: el.selectedIndex };
    if (kind === 'contenteditable') return { kind, el, text: el.textContent };
    return { kind, el, value: 'value' in el ? el.value : el.textContent };
  }

  function applyUndo(rec) {
    const { kind, el } = rec;
    if (kind === 'radio') {
      for (const r of rec.radios)
        if (r.el.checked !== r.checked) { nativeSetChecked(r.el, r.checked); fire(r.el, 'change'); }
      return;
    }
    if (kind === 'checkbox') {
      if (el.checked !== rec.checked) { nativeSetChecked(el, rec.checked); fire(el, 'change'); }
      return;
    }
    if (kind === 'select') {
      const opt = el.options[rec.selectedIndex];
      if (opt && el.selectedIndex !== rec.selectedIndex) { nativeSet(el, opt.value); fire(el, 'input'); fire(el, 'change'); }
      return;
    }
    if (kind === 'contenteditable') {
      if (el.textContent !== rec.text) { el.textContent = rec.text; fire(el, 'input'); }
      return;
    }
    const cur = 'value' in el ? el.value : el.textContent;
    if (cur !== rec.value) {
      if ('value' in el) nativeSet(el, rec.value); else el.textContent = rec.value;
      fire(el, 'input'); fire(el, 'change');
    }
  }

  function undoAll() {
    let n = 0;
    for (const rec of undoStack.values()) { try { applyUndo(rec); n++; } catch (e) { /* keep going */ } }
    undoStack.clear();
    return n;
  }

  function undoFp(fp) {
    const rec = undoStack.get(fp);
    if (!rec) return false;
    undoStack.delete(fp);
    try { applyUndo(rec); return true; } catch (e) { return false; }
  }

  // Returns a status string, or a Promise of one for comboboxes.
  function fillField(field, value, ctx = {}) {
    // The matcher already formatted the proposal; re-apply so a hand-edited value is normalized too.
    // Idempotent, and skipped when there is no schema key to hint from.
    if (ctx.key && NS.format) value = NS.format.apply(value, NS.format.hintFor(ctx.key));
    const bi = blockInfo(field);
    if (bi.hard) return 'blocked';
    if (bi.blocked && !ctx.eeoOptIn) return 'blocked';
    if (field.kind === 'file' || field.kind === 'dropzone') {
      if (!ctx.file) return 'needs-manual';   // no resume loaded, nothing to attach
      return field.kind === 'file' ? applyFile(field.el, ctx.file) : applyDropzone(field.el, ctx.file);
    }
    if (value === '' || value == null) return 'skip';
    undoStack.set(field.fp, snapshot(field));   // remember the prior state so Undo can revert this fill
    switch (field.kind) {
      case 'text': case 'textarea': return applyText(field.el, value);
      case 'select': return applySelect(field.el, value);
      case 'radio': return applyRadio(field, value);
      case 'checkbox': return applyCheckbox(field.el, value);
      case 'combobox': {
        // the skills field always fans out, one skill at a time, so a single skill is verified by the
        // chip landing too — typed text alone is never counted as a picked skill
        const list = skillsOf(value, ctx);
        if (list.length) {
          if (field.el.tagName === 'SELECT' && field.el.multiple) return applySkillsSelect(field.el, list, ctx);
          return applySkills(field.el, list, ctx);
        }
        return applyCombobox(field.el, value);
      }
      case 'contenteditable': return applyContentEditable(field.el, value);
      default: return 'needs-manual';
    }
  }

  NS.fill = { fillField, applyText, applySelect, applyRadio, applyCheckbox, applyFile, applyDropzone,
    applyCombobox, applyContentEditable, applySkills, applySkillsSelect, addSkillOne, chipSeen, skillsOf,
    pickOption, nativeSet, nativeToggle, bytesOf, fire, undoAll, undoFp };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS;
})();


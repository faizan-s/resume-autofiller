// Detect form fields, including open shadow roots. Pure DOM, no chrome.* calls, so test/run.js can
// run it under jsdom. Injected into BOTH worlds (see background.js): the ISOLATED copy drives the
// bridge's scan/match, the MAIN copy backs the executor's field index and the overlay fallback.
(() => {
  const NS = (globalThis.RAF ??= {});
  if (NS.detect) return;

  const MAX_LABEL = 90;
  const MAX_NEAR = 160;
  const SKIP_TYPES = ['hidden', 'submit', 'button', 'reset', 'image', 'password'];
  const TEXT_TYPES = ['text', 'email', 'tel', 'url', 'number', 'date', 'time', 'datetime-local', 'month', 'search', ''];

  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const strip = (s) => s.replace(/\s*[:*]\s*$/, '').trim();
  const humanize = (s) => strip(clean(s.replace(/[_-]+/g, ' ').replace(/\d+/g, ' ')));
  const view = (el) => el.ownerDocument.defaultView;
  const textOf = (el) => clean(el.textContent);

  function hash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h) ^ s.charCodeAt(i);
    return (h >>> 0).toString(36);
  }

  // Company scope for learned mappings. Shared ATS hosts serve many employers, so a remap learned on
  // one company's form must not leak to another's. Workday puts the company in the first subdomain
  // (acme.wd12.myworkdayjobs.com); Greenhouse/Lever/Ashby put it in the first path segment. Returns
  // "host/slug" when a company is recognized, else the bare host (site-level scope).
  function scopeOf(url) {
    let host, path;
    try { const u = new URL(url); host = u.hostname; path = u.pathname; } catch (e) { return ''; }
    if (/\.myworkdayjobs\.com$|\.myworkday\.com$/.test(host)) {
      const parts = host.split('.');
      return parts.length >= 3 && parts[0] ? `${host}/${parts[0]}` : host;
    }
    if (/\.greenhouse\.io$|\.lever\.co$|\.ashbyhq\.com$/.test(host)) {
      const seg = path.split('/').filter(Boolean)[0] || '';
      return seg ? `${host}/${seg}` : host;
    }
    return host;
  }

  function visible(el) {
    // shortcut: jsdom has no layout, so getClientRects() is always empty and computed style is the
    // only usable signal. Chrome reaches the same verdict from display/visibility alone.
    const w = view(el);
    if (!w || typeof w.getComputedStyle !== 'function') return true;
    let n = el;
    for (let i = 0; n && i < 8; i++, n = n.parentElement) {
      const s = w.getComputedStyle(n);
      if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse') return false;
    }
    return true;
  }

  // P0-3: hidden-style honeypot detection beyond display/visibility — opacity 0 and offscreen
  // positioning (left:-9999px & friends) are the classic hidden-trap shapes. Returns the reason
  // so the matcher can log which rule fired; '' means the field looks visible.
  function styleHidden(el) {
    const w = view(el);
    if (!w || typeof w.getComputedStyle !== 'function') return '';
    let n = el;
    for (let i = 0; n && i < 8; i++, n = n.parentElement) {
      const s = w.getComputedStyle(n);
      if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse') return 'display';
      if (s.opacity === '0') return 'opacity';
      if ([s.left, s.top, s.right, s.bottom].some((v) => /^-\d{4,}px$/.test(v || ''))) return 'offscreen';
    }
    return '';
  }

  function labelOf(el) {
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const parts = by.split(/\s+/)
        .map((id) => { const n = el.ownerDocument.getElementById(id); return n ? textOf(n) : ''; })
        .filter(Boolean);
      if (parts.length) return strip(parts.join(' '));
    }
    const al = el.getAttribute('aria-label');
    if (al) return strip(al);
    const own = Array.from(el.labels || []).map((l) => strip(textOf(l))).filter((t) => t && t.length <= MAX_LABEL);
    if (own.length) return own.sort((a, b) => a.length - b.length)[0];
    const wrap = el.closest('label');
    if (wrap) {
      const t = strip(textOf(wrap));
      if (t && t.length <= MAX_LABEL) return t;   // wrapping label, which .labels misses in some engines
    }
    const title = el.getAttribute('title');
    if (title) return strip(title);
    const prev = el.previousElementSibling;
    if (prev && prev.tagName === 'LABEL') {
      const t = strip(textOf(prev));
      if (t && t.length <= MAX_LABEL) return t;   // colon labels: <label>First Name:</label><input>
    }
    return '';
  }

  function legendOf(el) {
    const fs = el.closest('fieldset');
    const lg = fs && fs.querySelector('legend');
    return lg ? strip(textOf(lg)) : '';
  }

  function nearOf(el) {
    const prev = el.previousElementSibling;
    if (prev && /^(P|LABEL|H\d|B|SPAN|DIV)$/.test(prev.tagName)) {
      const t = strip(textOf(prev));
      if (t && t.length <= MAX_NEAR) return t;
    }
    let n = el.parentElement;
    for (let i = 0; i < 3 && n; i++, n = n.parentElement) {
      const t = textOf(n);
      if (!t) continue;
      return t.length <= MAX_NEAR ? t : '';
    }
    return '';
  }

  function contextOf(el) {
    let n = el.parentElement;
    for (let i = 0; i < 6 && n; i++, n = n.parentElement) {
      const h = n.querySelector('h1, h2, h3, h4, h5, h6, legend, caption, th');
      if (!h) continue;
      const t = strip(textOf(h));
      if (t && t.length <= 80) return t;
    }
    return '';
  }

  // P1-2: which repeatable card does this field belong to? ATS forms render N identical job/education
  // cards as N same-tag, same-class siblings; the field's card is the nearest such ancestor. Returns
  // the sibling's 0-based index, or -1 when the field sits in a one-off container (the common case).
  // Conservative on two counts: siblings must share tag AND class (decorative repeated rows and
  // unrelated same-tag divs never qualify), and at least two siblings must themselves hold a field.
  function cardIndexOf(el) {
    let n = el.parentElement;
    for (let depth = 0; n && depth < 8; depth++, n = n.parentElement) {
      const parent = n.parentElement;
      if (!parent) return -1;
      const cls = n.getAttribute('class') || '';
      const sibs = Array.from(parent.children)
        .filter((c) => c.tagName === n.tagName && (c.getAttribute('class') || '') === cls);
      if (sibs.length < 2) continue;
      const withField = sibs.filter((s) => s.querySelector('input, select, textarea, [contenteditable=true]'));
      if (withField.length < 2) continue;
      return sibs.indexOf(n);
    }
    return -1;
  }

  function listboxFor(el) {
    const ctl = el.getAttribute('aria-controls');
    const doc = el.ownerDocument;
    const direct = ctl ? doc.getElementById(ctl) : null;
    if (direct && (direct.getAttribute('role') === 'listbox' || direct.querySelector('[role=option]'))) return direct;
    const wrap = el.closest('[role=combobox]') || el.parentElement;
    return (wrap && wrap.querySelector('[role=listbox], [role=menu], [role=list]')) || null;
  }

  function isCombobox(el) {
    if (el.getAttribute('role') === 'combobox') return true;
    const wrap = el.closest('[role=combobox]');
    return !!wrap && wrap.hasAttribute('aria-expanded');
  }

  function isDropzone(el) {
    if (['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(el.tagName)) return false;
    const lb = el.getAttribute('aria-labelledby');
    const hint = norm([el.id, el.className, el.getAttribute('aria-label') || '',
      lb ? textOf(el.ownerDocument.getElementById(lb)) : ''].join(' '));
    return /(drop.?zone|dropzone|upload)/.test(hint) && /(resume|cv|curriculum|file|attach|drag)/.test(hint);
  }

  function kindOf(el) {
    // A widget container that wraps the real control is not a field; the control inside is.
    if (el.querySelector('input,select,textarea,[contenteditable=true]')) return '';
    if (el.tagName === 'INPUT') {
      const t = (el.type || 'text').toLowerCase();
      if (t === 'file') return 'file';
      if (t === 'radio') return 'radio';
      if (t === 'checkbox') return 'checkbox';
      if (SKIP_TYPES.includes(t)) return '';
      if (isCombobox(el)) return 'combobox';
      return TEXT_TYPES.includes(t) ? 'text' : '';
    }
    if (el.tagName === 'SELECT') return el.multiple ? 'combobox' : 'select';
    if (el.tagName === 'TEXTAREA') return 'textarea';
    if (el.isContentEditable || el.getAttribute('contenteditable') === 'true') return 'contenteditable';
    if (el.getAttribute('role') === 'combobox') return 'combobox';
    if (isDropzone(el)) return 'dropzone';
    return '';
  }

  function optionsOf(el, kind) {
    if (el.tagName === 'SELECT') return Array.from(el.options).map((o) => ({ text: clean(o.textContent), value: o.value }));
    const box = listboxFor(el);
    if (box) {
      return Array.from(box.querySelectorAll('[role=option], [role=menuitem], li'))
        .map((o) => ({ text: clean(o.textContent), value: o.getAttribute('data-value') || clean(o.textContent) }));
    }
    if (kind === 'radio') {
      const sel = `input[type=radio][name="${el.name.replace(/["\\]/g, '\\$&')}"]`;
      return Array.from(el.ownerDocument.querySelectorAll(sel))
        .map((r) => ({ text: clean((r.labels[0] && r.labels[0].textContent) || r.value), value: r.value }));
    }
    return [];
  }

  function current(el, kind) {
    if (kind === 'radio') return el.checked ? el.value : '';
    if (kind === 'checkbox') return el.checked ? 'yes' : '';
    if (kind === 'file') return el.files && el.files.length ? el.files[0].name : '';
    if (kind === 'contenteditable') return clean(el.textContent);
    if (kind === 'select') return el.selectedIndex > 0 ? el.options[el.selectedIndex].value : '';
    return el.value || '';
  }

  function describe(el, kind) {
    const label = (kind === 'radio' ? legendOf(el) : '') || labelOf(el);
    const id = el.id || '';
    const name = el.getAttribute('name') || '';
    return {
      el, kind, type: (el.type || 'text').toLowerCase(), id, name,
      ac: el.getAttribute('autocomplete') || '',
      ariaHidden: el.getAttribute('aria-hidden') === 'true',
      tabindex: el.getAttribute('tabindex') || '',
      styleHidden: styleHidden(el),
      label: label || humanize(name || id),
      legend: legendOf(el),
      near: nearOf(el),
      context: contextOf(el),
      placeholder: el.getAttribute('placeholder') || '',
      options: optionsOf(el, kind),
      required: !!(el.required || el.getAttribute('aria-required') === 'true'),
      value: current(el, kind),
      maxLength: el.maxLength > 0 ? el.maxLength : 0,
      cardIndex: cardIndexOf(el),
      fp: hash([kind, norm(name), norm(id), norm(label)].join('|')),
    };
  }

  function collect(root, out) {
    for (const el of root.querySelectorAll('input, select, textarea, [contenteditable], [role=combobox], div, section')) out.push(el);
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) collect(el.shadowRoot, out);
  }

  // Pre-collapsed sections: ATS forms hide education/experience behind <details> or aria-expanded
  // accordions, and the visible() gate in scan() would skip their fields. Reveal only the containers
  // that actually hold a field, so the page is not needlessly mutated and honeypot detection (which
  // relies on display/opacity, untouched here) still works. Idempotent, so SPA re-scans are safe.
  function revealCollapsed(root) {
    let n = 0;
    const hasField = (el) => !!el && !!el.querySelector('input, select, textarea, [contenteditable=true]');
    const findById = (r, id) => (r.getElementById ? r.getElementById(id) : r.querySelector(`[id="${id}"]`));
    const walk = (r) => {
      for (const d of r.querySelectorAll('details')) {
        if (!d.open && hasField(d)) { d.open = true; n++; }
      }
      for (const b of r.querySelectorAll('[aria-expanded="false"]')) {
        if (b.getAttribute('role') === 'combobox') continue;
        const ctl = b.getAttribute('aria-controls');
        const panel = ctl ? findById(r, ctl) : null;
        if (!hasField(panel) && !hasField(b)) continue;
        b.setAttribute('aria-expanded', 'true');
        if (panel) { panel.hidden = false; panel.style.display = ''; n++; }
      }
      for (const el of r.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
    };
    walk(root.nodeType ? root : root.ownerDocument.documentElement);
    return n;
  }

  function scan(root) {
    const start = root.nodeType ? root : root.ownerDocument.documentElement;
    revealCollapsed(start);
    const nodes = [];
    collect(start, nodes);
    const groups = new Map();
    const out = [];
    for (const el of nodes) {
      const kind = kindOf(el);
      if (!kind) continue;
      if (kind !== 'file' && kind !== 'dropzone' && !visible(el)) continue;
      if (kind === 'radio') {
        // One row per radio group (name within the nearest fieldset/form), not one per option.
        const g = el.closest('fieldset') || el.form || start;
        const gk = `${g} | ${el.name}`;
        if (!groups.has(gk)) { const d = describe(el, 'radio'); d.radios = []; groups.set(gk, d); out.push(d); }
        groups.get(gk).radios.push(el);
        continue;
      }
      out.push(describe(el, kind));
    }
    return out;
  }

  NS.detect = { scan, visible, styleHidden, hash, scopeOf, labelOf, describe, norm, clean, cardIndexOf, revealCollapsed };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS;
})();


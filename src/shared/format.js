// Pure value normalizers: turn profile values into the shapes ATS fields expect (phone, date,
// location, compensation, notice period). Every converter is idempotent and returns the input
// unchanged when it does not match the expected shape, so a value is never mangled. No DOM, no
// chrome.*, no network — safe to load in either realm.
(() => {
  const NS = (globalThis.RAF ??= {});
  if (NS.format) return;

  const str = (v) => (v == null ? '' : String(v));
  const digits = (s) => s.replace(/\D/g, '');

  // US: (415) 555-0123. India: +91 98765 43210. The region hint wins; a +91 prefix or a 12-digit
  // number starting 91 is treated as India even without the hint. Anything else is left alone.
  function phone(value, region) {
    const raw = str(value).trim();
    if (!raw) return raw;
    let d = digits(raw);
    if (region === 'in91' || /^\+91/.test(raw) || (d.length === 12 && d.startsWith('91'))) {
      if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
      if (/^[6-9]\d{9}$/.test(d)) return `+91 ${d.slice(0, 5)} ${d.slice(5)}`;
      return raw;
    }
    if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
    if (/^[2-9]\d{9}$/.test(d)) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
    return raw;
  }

  // National number for a form that carries its own dial-code control: the prefix is dropped and the
  // remainder is formatted the way that country writes it locally (India: 98765 43210, US: (415) 555-0123).
  // Anything else is returned unchanged, so a value is never mangled.
  function national(value) {
    const raw = str(value).trim();
    if (!raw) return raw;
    let d = digits(raw);
    if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
    else if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
    if (/^[6-9]\d{9}$/.test(d)) return `${d.slice(0, 5)} ${d.slice(5)}`;
    if (/^[2-9]\d{9}$/.test(d)) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
    return raw;
  }

  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  function parseDate(raw) {
    let m = raw.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?/);
    if (m) return { year: +m[1], month: m[2] ? +m[2] : null, day: m[3] ? +m[3] : null };
    m = raw.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
    // DD/MM/YYYY when the first part can only be a day (>12); otherwise month-first (MM/DD/YYYY).
    if (m) return { year: +m[3], month: +m[1] > 12 ? +m[2] : +m[1], day: +m[1] > 12 ? +m[1] : +m[2] };
    m = raw.match(/^(\d{1,2})[-/.](\d{4})/);
    if (m) return { year: +m[2], month: +m[1], day: null };
    m = raw.match(/^([A-Za-z]{3,9})\.?,?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/);
    if (m) { const mo = MONTHS[m[1].slice(0, 3).toLowerCase()]; if (mo) return { year: +m[3], month: mo, day: +m[2] }; }
    m = raw.match(/^([A-Za-z]{3,9})\.?,?\s+(\d{4})/);
    if (m) { const mo = MONTHS[m[1].slice(0, 3).toLowerCase()]; if (mo) return { year: +m[2], month: mo, day: null }; }
    m = raw.match(/^(\d{4})$/);
    if (m) return { year: +m[1], month: null, day: null };
    return null;
  }
  // fmt: YYYY | YYYY-MM | YYYY-MM-DD | MM/YYYY. A bare year stays a bare year — 2016 never becomes 01/01/2016.
  function date(value, fmt) {
    const raw = str(value).trim();
    if (!raw) return raw;
    const p = parseDate(raw);
    if (!p) return raw;
    const y = String(p.year);
    if (fmt === 'YYYY-MM-DD') {
      if (p.day) return `${y}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
      return p.month ? `${y}-${String(p.month).padStart(2, '0')}` : y;   // no day: best-effort; a native date input rejects YYYY-MM
    }
    if (fmt === 'YYYY-MM') return p.month ? `${y}-${String(p.month).padStart(2, '0')}` : y;
    if (fmt === 'MM/YYYY') return p.month ? `${String(p.month).padStart(2, '0')}/${y}` : y;
    return y;   // YYYY (and the default)
  }

  // "San Francisco, CA 94105" -> { city, state, postalCode }. Best-effort; empty when absent.
  function splitLocation(value) {
    const raw = str(value).trim();
    const out = { city: '', state: '', postalCode: '' };
    if (!raw) return out;
    const zip = raw.match(/\b(\d{5})(?:-\d{4})?\b/);
    if (zip) out.postalCode = zip[1];
    const parts = raw.split(/,\s*/);
    if (parts.length >= 2) {
      out.city = parts[0].trim();
      const st = parts.slice(1).join(', ').trim();
      const stM = st.match(/^([A-Za-z]{2})\b/);
      out.state = stM ? stM[1].toUpperCase() : st;
    } else {
      out.city = raw.replace(/,?\s*\d{5}(-\d{4})?$/, '').trim();
    }
    return out;
  }

  // Bare "location" tidies whitespace only; never re-cases, so "San Francisco" is untouched. With a
  // part (location:city / :state / :postalCode) it pulls that piece out of a combined "City, ST ZIP"
  // value, so a hand-edited blob still lands the right fragment in each field. Falls back to the
  // whole value when the part is empty, so a single-value field is never blanked.
  function location(value, part) {
    const raw = str(value).replace(/\s+/g, ' ').trim();
    if (!part) return raw;
    const s = splitLocation(raw);
    return s[part] || raw;
  }

  // Pull the amount out of text like "$120,000" or "12 LPA". mode 'lpa' reports lakhs per annum,
  // 'annual' a plain yearly figure. Non-numeric input is left alone.
  function compensation(value, mode) {
    const raw = str(value).trim();
    if (!raw) return raw;
    const m = raw.replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
    if (!m) return raw;
    const n = parseFloat(m[1]);
    if (!isFinite(n) || n <= 0) return raw;
    if (mode === 'lpa') {
      if (n >= 100000) { const l = n / 100000; return `${Number.isInteger(l) ? l : l.toFixed(1)} LPA`; }
      return `${n} LPA`;
    }
    return String(Math.round(n));
  }

  // mode 'numeric' keeps just the number ("2 months" -> "2"); 'text' keeps the phrase.
  function notice(value, mode) {
    const raw = str(value).trim();
    if (!raw) return raw;
    if (mode === 'numeric') { const m = raw.match(/\d+/); return m ? m[0] : raw; }
    return raw;
  }

  // Per-field format hint, read from the schema's `format` field — the schema is the single source
  // of truth. '' (or a format with no converter, like 'text') means "leave the value as-is".
  function hintFor(key) {
    const def = NS.schema && NS.schema.byKey && NS.schema.byKey[key];
    return def && def.format ? def.format : '';
  }

  function apply(value, hint) {
    const raw = str(value);
    if (!hint) return raw;
    const [kind, arg] = hint.split(':');
    switch (kind) {
      case 'phone': return phone(raw, arg);
      case 'date': return date(raw, arg);
      case 'location': return location(raw, arg);
      case 'comp': return compensation(raw, arg);
      case 'notice': return notice(raw, arg);
      default: return raw;
    }
  }

  NS.format = { hintFor, apply, phone, date, location, splitLocation, compensation, notice, national };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS;
})();
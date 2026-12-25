// Score field descriptors against the schema (alias ontology) plus learned per-host overrides.
// Pure functions, no chrome.* calls.
(() => {
  const NS = (globalThis.RAF ??= {});
  if (NS.match) return;

  const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  // autocomplete tokens are the strongest signal when a site emits them.
  const AC = {
    'given-name': 'firstName', 'additional-name': 'middleName', 'family-name': 'lastName',
    name: 'fullName', email: 'email', tel: 'phone', 'tel-national': 'phone', 'tel-mobile': 'phone',
    'street-address': 'addressLine1', 'address-line1': 'addressLine1', 'address-line2': 'addressLine2',
    'address-level2': 'city', 'address-level1': 'state', 'postal-code': 'postalCode',
    country: 'country', 'country-name': 'country', organization: 'currentCompany',
    'organization-title': 'currentTitle', url: 'website',
  };

  const EDU = /educat|academic|school|degree|qualification/;
  const WORK = /experience|employment|work history|professional|job/;
  const EDU_KEYS = ['highestEducation', 'school', 'degree', 'major', 'graduationYear', 'skills'];
  const WORK_KEYS = ['currentTitle', 'currentCompany', 'totalYearsExperience', 'desiredSalary',
    'noticePeriod', 'workAuthorization', 'requiresSponsorship', 'currentCompensation'];

  function acKey(ac) {
    const token = (ac || '').toLowerCase().split(/\s+/).pop();
    return AC[token] || '';
  }

  // P0-3: hard-coded sensitive-field blocklist, evaluated BEFORE the ontology and BEFORE any
  // learned remap is applied or stored. Hard-blocked fields are never presented for filling, even
  // with the EEO opt-in (that is the separate, softer schema-level block in shared/schema.js).
  // Each entry: reason + test on the field descriptor from detect.describe.
  const SENSITIVE = [
    { reason: 'password', test: (f) => f.type === 'password' },
    { reason: 'honeypot-name', test: (f) => /\b(honeypot|trap|anti.?bot|do.?not.?fill)\b/.test(norm(`${f.name} ${f.id}`)) },
    { reason: 'honeypot-hidden', test: (f) => !!(f.styleHidden || f.ariaHidden || f.tabindex === '-1') },
    { reason: 'otp', test: (f) => /one-time-code|otp|one-time|2fa|two-factor|passcode|pin code|verification code|security code|auth(?:entication)? code|confirm(?:ation)? code/.test(
      `${f.ac} ${norm(f.name)} ${norm(f.id)} ${norm(f.label)} ${norm(f.placeholder)}`) },
    { reason: 'payment', test: (f) => {
      const ac = (f.ac || '').toLowerCase();
      if (/(^|\s)cc-(number|exp|csc|extra|oname)(\s|$)|card-(number|expiry|cvc|code)|cc-add/.test(ac)) return true;
      return /card number|credit card|debit card|card expiry|expiration date|cvv|cvc|card code|iban|routing number|sort code|bank account/.test(
        `${norm(f.label)} ${norm(f.name)} ${norm(f.id)} ${norm(f.placeholder)}`);
    } },
    { reason: 'national-id', test: (f) => /\b(ssn|social security|aadhaar|aadhar|(?:^|\s)pan(?:\s|$)|passport|national (?:id|identity)|tax id|itin|ein)\b/.test(
      `${norm(f.label)} ${norm(f.name)} ${norm(f.id)} ${norm(f.placeholder)}`) },
  ];

  function sensitiveReason(f) {
    const hit = SENSITIVE.find((s) => s.test(f));
    return hit ? hit.reason : '';
  }

  // Warn once per field so the list can be tuned without flooding the console on every SPA re-scan.
  const warned = new Set();
  function warnBlocked(f, reason) {
    const key = `${f.fp}:${reason}`;
    if (warned.has(key)) return;
    warned.add(key);
    console.warn(`Resume Autofill: blocking "${f.label || f.name || f.id}" (${reason}) — never filled, never learned.`);
  }

  function scoreField(f, def) {
    if (def.kind === 'file') { if (f.kind !== 'file' && f.kind !== 'dropzone') return 0; }
    else if (f.kind === 'file' || f.kind === 'dropzone') return 0;
    if ((f.kind === 'radio' || f.kind === 'checkbox') && def.kind !== 'choice') return 0;

    const label = norm(f.label), ident = norm(`${f.name} ${f.id}`), near = norm(f.near);
    const placeholder = norm(f.placeholder), context = norm(f.context);
    const all = [label, ident, near, placeholder, context, norm(f.ac)].join(' ');
    if (def.reject && def.reject.some((re) => re.test(all))) return 0;

    const ac = acKey(f.ac);
    if (ac && def.ac && def.ac.includes(ac)) return 1;

    let best = 0;
    for (const [text, weight] of [[label, 1], [ident, 0.8], [placeholder, 0.7], [near, 0.55], [context, 0.35]]) {
      if (!text) continue;
      for (const re of def.match) if (re.test(text)) { best = Math.max(best, weight); break; }
    }

    // A Yes/No option list corroborates a choice key (the sponsorship question, etc.)
    if (best && f.options.length && def.kind === 'choice' && def.options) {
      const texts = f.options.map((o) => norm(o.text));
      const yesno = ['yes', 'no'].every((t) => texts.includes(t));
      const hits = texts.some((t) => def.options.map(norm).includes(t));
      if (yesno) best = Math.min(1, best + 0.15);
      else if (hits) best = Math.min(1, best + 0.1);
    }
    if (!best) return 0;

    const section = `${f.context} ${f.near} ${f.legend || ''}`;
    if (EDU.test(section)) best += EDU_KEYS.includes(def.key) ? 0.1 : WORK_KEYS.includes(def.key) ? -0.05 : 0;
    if (WORK.test(section)) best += WORK_KEYS.includes(def.key) ? 0.05 : EDU_KEYS.includes(def.key) ? -0.05 : 0;
    return Math.max(0, Math.min(1, best));
  }

  // P1-2: per-card keys read from the repeatable arrays. A field inside card #i of a job/education
  // section maps to experience[i] / education[i]; when there is no such entry (or the field is not in
  // a repeated card) we fall back to the flat value, so single-card forms behave exactly as before.
  const CARD_KEYS = {
    currentTitle: { arr: 'experience', prop: 'title' },
    currentCompany: { arr: 'experience', prop: 'company' },
    school: { arr: 'education', prop: 'school' },
    degree: { arr: 'education', prop: 'degree' },
    major: { arr: 'education', prop: 'major' },
    graduationYear: { arr: 'education', prop: 'graduationYear' },
  };

  function cardValueFor(key, profile, cardIndex) {
    const spec = CARD_KEYS[key];
    if (!spec || cardIndex == null || cardIndex < 0) return null;
    const list = profile[spec.arr];
    if (!Array.isArray(list) || !list[cardIndex]) return null;
    const v = list[cardIndex][spec.prop];
    return v == null ? null : String(v);
  }

  function valueFor(key, profile, cardIndex) {
    if (key === 'fullName') {
      const full = [profile.firstName, profile.middleName, profile.lastName].filter(Boolean).join(' ');
      return full || profile.fullName || '';
    }
    const card = cardValueFor(key, profile, cardIndex);
    if (card != null) return card;
    let v = profile[key];
    if (v == null || v === '') {
      // Localized name fields fall back to the Latin-script name; choice fields fall back to their schema default.
      if (key === 'localFirstName') v = profile.firstName;
      else if (key === 'localLastName') v = profile.lastName;
      else if (key === 'phoneCountryCode' && profile.phone) {
        // Derive the dial code from the profile phone's +XX prefix so a code select gets filled even
        // when the profile carries no explicit phoneCountryCode.
        const m = String(profile.phone).match(/^\+(\d{1,3})\b/);
        if (m) v = `+${m[1]}`;
      }
      else {
        const def = NS.schema.byKey[key];
        if (def && def.default != null) return String(def.default);
      }
    }
    return v == null ? '' : String(v);
  }

  // learned[scope][fp] is checked before the ontology, so a remap you make once sticks. scope is
  // "host/company" for shared ATS boards (see detect.scopeOf) or a bare host; a host-level entry is
  // the fallback, so legacy per-host remaps keep working.
  function build(fields, profile, learned, scope, opts = {}) {
    const saved = (learned || {})[scope] || (learned || {})[String(scope).split('/')[0]] || {};
    const threshold = opts.threshold || 0.45;

    const out = fields.map((f) => {
      // P0-3: the blocklist runs before the learned override, so a remap can never un-block a
      // sensitive field, and hard-blocked fields are never presented for filling at all.
      const sens = sensitiveReason(f);
      if (sens) {
        warnBlocked(f, sens);
        return {
          field: f, key: '', value: '', score: 0, source: 'blocked', def: null,
          candidates: [], blocked: true, hardBlocked: true, blockedReason: sens,
          group: 'Blocked', status: 'blocked', confidence: 'none', prefilled: !!f.value,
        };
      }
      const savedKey = saved[f.fp];
      const cands = [];
      let key = '', score = 0, source = 'guess';

      if (savedKey) { key = savedKey; score = 1; source = 'learned'; }
      else {
        cands.push(...NS.schema.fields
          .map((def) => ({ key: def.key, score: scoreField(f, def) }))
          .filter((c) => c.score >= threshold)
          .sort((a, b) => b.score - a.score)
          .slice(0, 5));
        if (cands[0]) { key = cands[0].key; score = cands[0].score; }
      }

      const def = NS.schema.byKey[key];
      const rawValue = key ? valueFor(key, profile, f.cardIndex) : '';
      // Normalize the proposed value (phone/date/comp/...) so the field gets a shape ATS expects.
      // Idempotent and a no-op when the key has no hint or the value does not match.
      const value = key && NS.format ? NS.format.apply(rawValue, NS.format.hintFor(key)) : rawValue;
      const blocked = !!(def && def.blocked);
      const isFile = f.kind === 'file' || f.kind === 'dropzone';

      return {
        field: f, key, value, score, source, def, candidates: cands, blocked,
        cardIndex: f.cardIndex,
        group: def ? def.group : 'Unmatched',
        status: !key ? 'unmatched'
          : blocked && !opts.eeoOptIn ? 'blocked'
          : isFile ? (opts.file ? 'ready' : 'needs-manual')
          : !value ? 'missing'
          : 'ready',
        confidence: source === 'learned' ? 'learned' : score >= 0.85 ? 'high' : score >= 0.6 ? 'medium' : score ? 'low' : 'none',
        prefilled: !!f.value,
      };
    });

    // Country-code-aware phone: when the form carries its own dial-code control, the phone input gets
    // the national number only — the code control carries the prefix. Without a code control the full
    // international format stands, so single-phone forms behave exactly as before.
    const phoneP = out.find((p) => p.key === 'phone' && p.value && !p.blocked);
    const codeP = out.find((p) => p.key === 'phoneCountryCode');
    if (phoneP && codeP && NS.format) phoneP.value = NS.format.national(phoneP.value);

    return out;
  }

  NS.match = { build, valueFor, scoreField, sensitiveReason, SENSITIVE, AC, norm };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS;
})();

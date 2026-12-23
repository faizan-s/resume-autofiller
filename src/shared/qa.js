// Custom question bank: the reviewer's own answers to the questions ATS forms keep asking
// (sponsorship, visa, relocation, start date, salary, ...). Stored in chrome.storage.local as a plain
// array of { id, question, answer }. Pure matching logic lives here so it is testable without a DOM;
// the options page edits the bank and the review panel offers the bank's answers as suggestions.
(() => {
  const NS = (globalThis.RAF ??= {});

  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const keyOf = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  const STOP = new Set(['are', 'you', 'the', 'a', 'an', 'of', 'to', 'in', 'for', 'do', 'your',
    'if', 'any', 'have', 'has', 'will', 'be', 'this', 'that', 'with', 'or', 'and', 'not', 'yes', 'no']);

  // Distinctive keywords of a question: normalized words minus stopwords and short words.
  const keywords = (question) => norm(question).split(' ').filter((w) => w.length > 2 && !STOP.has(w));

  // A field is "about" a question when it shares at least one distinctive keyword. The field's
  // label is usually short ("Work authorization"), so a full-sentence question can never be a
  // substring of it — keyword overlap is the robust signal.
  const about = (fieldText, question) => {
    const hay = norm(fieldText);
    if (!hay) return false;
    return keywords(question).some((k) => hay.includes(k));
  };

  // Best bank entry for a field: exact question match wins, then keyword overlap. Returns the entry
  // or null. Used by the panel to suggest a saved answer.
  function matchFor(field, bank) {
    const list = Array.isArray(bank) ? bank : [];
    if (!list.length || !field) return null;
    const fp = field.fp;
    const exact = list.find((e) => e.fp && e.fp === fp);
    if (exact) return exact;
    const hay = `${field.label || ''} ${field.name || ''}`;
    // Score each entry by how many of its keywords the field mentions; require a clear winner.
    let best = null;
    let bestScore = 0;
    let tie = false;
    for (const e of list) {
      const ks = keywords(e.question);
      const score = ks.filter((k) => norm(hay).includes(k)).length;
      if (score > bestScore) { best = e; bestScore = score; tie = false; }
      else if (score === bestScore && score > 0) tie = true;
    }
    if (!best || bestScore === 0 || tie) return null;   // no match, or ambiguous: do not guess
    return best;
  }

  // Suggest bank entries whose question shares a topic with what the reviewer is typing.
  function suggest(query, bank, limit = 5) {
    const list = Array.isArray(bank) ? bank : [];
    const q = norm(query);
    if (!q) return [];
    const words = q.split(' ').filter((w) => w.length > 2);
    return list
      .filter((e) => e.question && (norm(e.question).includes(q) || words.some((w) => norm(e.question).includes(w))))
      .slice(0, limit);
  }

  // Normalize a raw bank array: drop empties, assign ids, keep question+answer.
  function normalize(list) {
    const out = [];
    for (const e of (Array.isArray(list) ? list : [])) {
      const question = String((e && e.question) || '').trim();
      const answer = String((e && e.answer) || '').trim();
      if (!question || !answer) continue;
      out.push({ id: (e && e.id) || keyOf(question) || String(out.length), question, answer, fp: (e && e.fp) || '' });
    }
    return out;
  }

  NS.qa = { normalize, matchFor, suggest, norm, keyOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS;
})();
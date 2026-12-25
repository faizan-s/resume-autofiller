// Job-description skill gap (P3): pure DOM + dictionary diff, no chrome.*, no network. The ISOLATED
// bridge extracts the JD text from the page; the side panel holds the skill dictionary and does the
// diff, so the JD (page content) never mixes with profile data in either realm.
(() => {
  const NS = (globalThis.RAF ??= {});
  if (NS.jd) return;

  // ld+json JobPosting description first (ATS pages embed it as structured data), else the main
  // article container. HTML is stripped to plain text; skill matching only needs the words.
  function extractText(doc) {
    for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
      let data;
      try { data = JSON.parse(s.textContent); } catch (e) { continue; }
      for (const it of (Array.isArray(data) ? data : [data])) {
        if (!it || typeof it !== 'object') continue;
        const t = it['@type'];
        const isJob = t === 'JobPosting' || (Array.isArray(t) && t.includes('JobPosting'));
        if (!isJob) continue;
        if (typeof it.description === 'string' && it.description.trim()) return stripHtml(it.description);
      }
    }
    const art = doc.querySelector('article') || doc.querySelector('main') || doc.querySelector('[itemprop="description"]');
    return art ? (art.textContent || '').replace(/\s+/g, ' ').trim() : '';
  }

  function stripHtml(html) {
    return String(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  }

  // Diff the JD's dictionary skills against the resume's skills: matched = already covered,
  // missing = the gap. Both sides go through skills.keyOf, so spelling variants collapse.
  // coverage is the fraction of JD skills the resume already has; verdict is a short label the
  // panel renders as a match card. An empty JD yields verdict 'none' (nothing to compare).
  // A JD that yields only a couple of recognized skills is too small to score honestly: calling
  // that a match overstates it, so below MIN_SAMPLE (with some overlap) the verdict is 'limited'.
  const MIN_SAMPLE = 3;

  function gap(jdText, resumeSkills) {
    const jd = NS.skills ? NS.skills.scan(jdText) : [];
    const have = new Set((NS.skills ? NS.skills.parse(resumeSkills) : []).map((s) => NS.skills.keyOf(s)));
    const matched = [], missing = [];
    for (const s of jd) (have.has(NS.skills.keyOf(s)) ? matched : missing).push(s);
    const coverage = jd.length ? matched.length / jd.length : 0;
    let verdict = 'none';
    if (jd.length) {
      if (jd.length < MIN_SAMPLE && matched.length > 0) verdict = 'limited';
      else verdict = coverage >= 0.8 ? 'strong' : coverage >= 0.5 ? 'good' : coverage > 0 ? 'partial' : 'gap';
    }
    return { matched, missing, coverage, verdict, jdCount: jd.length };
  }

  NS.jd = { extractText, gap };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS;
})();
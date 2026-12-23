// Application log: a local record of every application the reviewer submits, so they can track status
// and avoid double-applying. Stored in chrome.storage.local under 'applications' as an array of
// { id, company, role, url, status, appliedAt, notes }. Pure logic here; the options page renders it.
(() => {
  const NS = (globalThis.RAF ??= {});

  const STATUSES = ['applied', 'interview', 'offer', 'rejected', 'withdrawn'];

  // add(list, entry) -> a new list with the entry appended (id + appliedAt assigned). Does not mutate.
  function add(list, entry) {
    const rows = Array.isArray(list) ? list.slice() : [];
    const row = {
      id: String((entry && entry.id) || Date.now() + '-' + Math.random().toString(36).slice(2, 8)),
      company: String((entry && entry.company) || '').trim(),
      role: String((entry && entry.role) || '').trim(),
      url: String((entry && entry.url) || '').trim(),
      status: STATUSES.includes(entry && entry.status) ? entry.status : 'applied',
      appliedAt: (entry && entry.appliedAt) || Date.now(),
      notes: String((entry && entry.notes) || '').trim(),
    };
    rows.push(row);
    return rows;
  }

  // setStatus(list, id, status) -> a new list with that row's status changed; no-op if unknown.
  function setStatus(list, id, status) {
    if (!STATUSES.includes(status)) return Array.isArray(list) ? list.slice() : [];
    return (Array.isArray(list) ? list : []).map((r) => (r.id === id ? { ...r, status } : r));
  }

  // remove(list, id) -> a new list without that row.
  function remove(list, id) {
    return (Array.isArray(list) ? list : []).filter((r) => r.id !== id);
  }

  // counts(list) -> { applied, interview, offer, rejected, withdrawn, total }.
  function counts(list) {
    const rows = Array.isArray(list) ? list : [];
    const out = { total: rows.length };
    for (const s of STATUSES) out[s] = rows.filter((r) => r.status === s).length;
    return out;
  }

  NS.applog = { add, setStatus, remove, counts, STATUSES };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS;
})();
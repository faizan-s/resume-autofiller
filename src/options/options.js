// Options: import + parse, the dedicated skills adder, editable profile, learned-mapping table, wipe.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Sentinel for the free-text choice; it is never stored as a field value.
const CUSTOM = '__custom__';

const EXT_MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain', md: 'text/markdown', rtf: 'application/rtf',
};

let pendingFile = null;
let lastResumeText = '';
let skillsCtl = null;
let qaBank = [];
let appLog = [];

function skillsCount() {
  const tags = skillsCtl.tags();
  $('#skillsCount').textContent = tags.length
    ? `${tags.length} skills: ${RAF.skills.join(tags)}`
    : 'No skills added.';
}

// The dedicated adder: one chip per skill, a search box that adds a single skill at a time from the
// bundled dictionary, a paste box for comma-separated lists, and "add all from the resume".
function mountSkills(value) {
  if (!skillsCtl) skillsCtl = RAF.skills.mount($('#skillsAdder'), value || '', skillsCount);
  else skillsCtl.set(value || '');
  skillsCount();
}

function addSkills(list) {
  const before = skillsCtl.tags().length;
  skillsCtl.addMany(list);
  return skillsCtl.tags().length - before;
}

function commitSkillsText() {
  const list = RAF.skills.parse($('#skillsText').value);
  const added = addSkills(list);
  $('#skillsText').value = '';
  $('#msg').textContent = list.length
    ? `Pasted ${list.length} skills, ${added} new (${skillsCtl.tags().length} chips total).`
    : 'Nothing to add.';
}

function renderEditor(profile) {
  const html = [];
  for (const g of RAF.schema.groups) {
    html.push(`<h3>${g}</h3>`);
    for (const f of RAF.schema.fields) {
      // skills live in the dedicated adder, not in a plain text input
      if (f.group !== g || f.derived || f.kind === 'file' || f.key === 'skills') continue;
      const v = profile[f.key] == null || profile[f.key] === '' ? String(f.default || '') : String(profile[f.key]);
      html.push(`<label class="fld"><span>${esc(f.label)}${f.blocked ? ' (EEO, opt-in only)' : ''}</span>`);
      if (f.options) {
        // A stored value outside the presets keeps its text: Custom is selected and prefilled.
        const preset = f.options.includes(v);
        const opts = [`<option value=""${v === '' ? ' selected' : ''}></option>`]
          .concat(f.options.map((o) => `<option value="${esc(o)}"${o === v ? ' selected' : ''}>${esc(o)}</option>`))
          .concat(`<option value="${CUSTOM}"${!preset && v !== '' ? ' selected' : ''}>Custom…</option>`);
        html.push(`<select data-key="${f.key}">${opts.join('')}</select>`
          + `<input data-custom-key="${f.key}" value="${preset || v === '' ? '' : esc(v)}"${preset || v === '' ? ' hidden' : ''} />`);
      } else {
        html.push(`<input data-key="${f.key}" value="${esc(v)}" />`);
      }
      html.push('</label>');
    }
  }
  $('#editor').innerHTML = html.join('');
}

$('#editor').addEventListener('change', (e) => {
  if (!e.target || e.target.tagName !== 'SELECT') return;
  const box = e.target.closest('.fld').querySelector('input[data-custom-key]');
  if (box) box.hidden = e.target.value !== CUSTOM;
});

function readEditor() {
  const out = {};
  for (const i of document.querySelectorAll('#editor input[data-key]')) {
    const v = i.value.trim();
    if (v) out[i.dataset.key] = v;
  }
  for (const s of document.querySelectorAll('#editor select[data-key]')) {
    if (s.value === CUSTOM) {
      const box = s.closest('.fld').querySelector('input[data-custom-key]');
      const v = box ? box.value.trim() : '';
      if (v) out[s.dataset.key] = v;
    } else if (s.value.trim()) {
      out[s.dataset.key] = s.value.trim();
    }
  }
  const skills = RAF.skills.join(skillsCtl.tags());
  if (skills) out.skills = skills;
  return out;
}

function toDataUrl(bytes, mime) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return `data:${mime};base64,${btoa(bin)}`;
}

async function textOf(file, bytes) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (ext === 'pdf') return RAF.parse.pdfToText(bytes);
  if (ext === 'docx') return RAF.parse.docxToText(bytes);
  return new TextDecoder().decode(bytes);
}

async function renderLearned(learned) {
  const rows = [];
  for (const scope of Object.keys(learned)) {
    for (const fp of Object.keys(learned[scope])) {
      rows.push(`<tr><td>${esc(scope)}</td><td><code>${fp}</code></td><td>${esc(learned[scope][fp])}</td>`
        + `<td><button data-scope="${esc(scope)}" data-fp="${fp}">remove</button></td></tr>`);
    }
  }
  $('#learned tbody').innerHTML = rows.join('') || '<tr><td colspan="4" class="note">Nothing learned yet.</td></tr>';
}

$('#skillsText').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commitSkillsText(); } });
$('#skillsText').addEventListener('blur', commitSkillsText);

$('#skillsFromResume').addEventListener('click', () => {
  if (!lastResumeText) { $('#msg').textContent = 'Import your resume first — the skills come from its text.'; return; }
  const found = RAF.skills.extract(lastResumeText);
  const added = addSkills(found);
  $('#msg').textContent = `${found.length} skills in the resume, ${added} new (${skillsCtl.tags().length} chips total).`;
});

$('#skillsClear').addEventListener('click', () => { skillsCtl.set([]); $('#msg').textContent = 'Skills cleared.'; });

$('#file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  $('#msg').textContent = `Reading ${file.name}…`;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  let text = '';
  try { text = await textOf(file, bytes); } catch (err) { $('#msg').textContent = `Could not read ${file.name}: ${err.message}`; return; }
  const profile = RAF.parse.resume(text);
  lastResumeText = text;
  renderEditor(profile);
  mountSkills(profile.skills);
  pendingFile = { name: file.name, mime: EXT_MIME[ext] || file.type || 'application/octet-stream', dataUrl: toDataUrl(bytes, EXT_MIME[ext] || file.type) };
  const skills = RAF.skills.parse(profile.skills || '').length;
  $('#msg').textContent = `Parsed ${Object.keys(profile).length} fields, ${skills} skills. `
    + 'Check every field, then Save. Press "Add all skills from the resume" to pull in skills written inside bullets.';
});

$('#save').addEventListener('click', async () => {
  const set = { profile: readEditor() };
  if (pendingFile) set.resumeFile = pendingFile;
  await chrome.storage.local.set(set);
  $('#msg').textContent = `Saved ${Object.keys(set.profile).length} fields${pendingFile ? ' + resume file' : ''}.`;
  pendingFile = null;
});

$('#learned').addEventListener('click', async (e) => {
  if (e.target.tagName !== 'BUTTON') return;
  const s = await chrome.storage.local.get(['learned']);
  const learned = s.learned || {};
  const scope = e.target.dataset.scope;
  if (learned[scope]) {
    delete learned[scope][e.target.dataset.fp];
    if (!Object.keys(learned[scope]).length) delete learned[scope];
  }
  await chrome.storage.local.set({ learned });
  renderLearned(learned);
});

$('#wipe').addEventListener('click', async () => {
  if (!confirm('Delete your profile, stored resume file, and all learned mappings?')) return;
  await chrome.storage.local.clear();
  renderEditor({});
  mountSkills('');
  renderLearned({});
  qaBank = []; renderQa();
  appLog = []; renderLog();
  $('#msg').textContent = 'All local data deleted.';
});

// --- 5. Custom question bank -------------------------------------------------------------
function renderQa() {
  const rows = qaBank.map((e) => `<tr><td>${esc(e.question)}</td><td>${esc(e.answer)}</td>`
    + `<td><button data-id="${esc(e.id)}" class="danger">remove</button></td></tr>`);
  $('#qaBank tbody').innerHTML = rows.join('') || '<tr><td colspan="3" class="note">No saved answers yet.</td></tr>';
}

$('#qaAdd').addEventListener('click', async () => {
  const question = $('#qaQuestion').value.trim();
  const answer = $('#qaAnswer').value.trim();
  if (!question || !answer) { $('#msg').textContent = 'Both a question and an answer are needed.'; return; }
  qaBank = RAF.qa.normalize(qaBank.concat([{ question, answer }]));
  await chrome.storage.local.set({ qaBank });
  $('#qaQuestion').value = ''; $('#qaAnswer').value = '';
  renderQa();
});

$('#qaBank').addEventListener('click', async (e) => {
  if (e.target.tagName !== 'BUTTON') return;
  qaBank = qaBank.filter((x) => x.id !== e.target.dataset.id);
  await chrome.storage.local.set({ qaBank });
  renderQa();
});

// --- 6. Application log ------------------------------------------------------------------
function renderLog() {
  const rows = appLog.map((r) => `<tr><td>${esc(r.company)}</td><td>${esc(r.role)}</td>`
    + `<td><select data-id="${esc(r.id)}">${RAF.applog.STATUSES.map((s) => `<option${s === r.status ? ' selected' : ''}>${s}</option>`).join('')}</select></td>`
    + `<td>${new Date(r.appliedAt).toLocaleDateString()}</td>`
    + `<td><button data-id="${esc(r.id)}" class="danger">remove</button></td></tr>`);
  $('#logTable tbody').innerHTML = rows.join('') || '<tr><td colspan="5" class="note">No applications logged.</td></tr>';
  const c = RAF.applog.counts(appLog);
  $('#logCounts').textContent = c.total ? `${c.total} logged: ${c.applied} applied, ${c.interview} interview, ${c.offer} offer, ${c.rejected} rejected, ${c.withdrawn} withdrawn.` : '';
}

$('#logAdd').addEventListener('click', async () => {
  const company = $('#logCompany').value.trim();
  if (!company) { $('#msg').textContent = 'A company name is needed to log an application.'; return; }
  appLog = RAF.applog.add(appLog, { company, role: $('#logRole').value, url: $('#logUrl').value });
  await chrome.storage.local.set({ applications: appLog });
  $('#logCompany').value = ''; $('#logRole').value = ''; $('#logUrl').value = '';
  renderLog();
});

$('#logTable').addEventListener('change', async (e) => {
  if (e.target.tagName !== 'SELECT') return;
  appLog = RAF.applog.setStatus(appLog, e.target.dataset.id, e.target.value);
  await chrome.storage.local.set({ applications: appLog });
  renderLog();
});

$('#logTable').addEventListener('click', async (e) => {
  if (e.target.tagName !== 'BUTTON') return;
  appLog = RAF.applog.remove(appLog, e.target.dataset.id);
  await chrome.storage.local.set({ applications: appLog });
  renderLog();
});

// --- 7. Resume versions (IndexedDB) ------------------------------------------------------
async function renderVersions() {
  let rows = [];
  try { rows = await RAF.store.list(); } catch (e) { rows = []; }
  $('#verTable tbody').innerHTML = rows.map((r) => `<tr><td>${esc(r.name)}${r.file ? ' <span class="badge">file</span>' : ''}</td>`
    + `<td>${new Date(r.savedAt).toLocaleString()}</td>`
    + `<td><button data-id="${r.id}" data-load="1">load</button> <button data-id="${r.id}" class="danger">delete</button></td></tr>`).join('')
    || '<tr><td colspan="3" class="note">No saved versions.</td></tr>';
}

$('#verSave').addEventListener('click', async () => {
  if (!lastResumeText) { $('#msg').textContent = 'Import a resume first — the version stores its parsed text.'; return; }
  const name = $('#verName').value.trim() || `Resume ${new Date().toLocaleDateString()}`;
  // Store the resume file with the version so loading it later also restores the upload field.
  // pendingFile is the just-imported file; a profile save clears it, so fall back to the file in storage.
  const s = await chrome.storage.local.get(['resumeFile']);
  const file = pendingFile || s.resumeFile || null;
  await RAF.store.save({ name, text: lastResumeText, profile: readEditor(), file });
  await chrome.storage.local.set({ profile: readEditor() });
  $('#verName').value = '';
  renderVersions();
  $('#msg').textContent = `Saved version "${name}"${file ? ' with its file' : ''} and made it the active resume.`;
});

$('#verTable').addEventListener('click', async (e) => {
  if (e.target.tagName !== 'BUTTON') return;
  const id = Number(e.target.dataset.id);
  if (e.target.dataset.load) {
    const rows = await RAF.store.list();
    const row = rows.find((r) => r.id === id);
    if (!row) return;
    lastResumeText = row.text;
    renderEditor(row.profile || {});
    mountSkills((row.profile || {}).skills);
    // Loading a version makes it the active resume: profile AND its stored file (null if none), so the
    // resume-upload field attaches the right file. An open panel picks this up on its next refresh.
    await chrome.storage.local.set({ profile: row.profile || {}, resumeFile: row.file || null });
    $('#msg').textContent = `Loaded version "${row.name}" - it is now the active resume${row.file ? ' with its file' : ''}.`;
  } else {
    await RAF.store.remove(id);
    renderVersions();
  }
});

// --- 8. Encrypted backup -----------------------------------------------------------------
$('#backupExport').addEventListener('click', async () => {
  const pass = $('#backupPass').value;
  if (!pass) { $('#backupMsg').textContent = 'Choose a passphrase first.'; return; }
  const s = await chrome.storage.local.get(['profile', 'learned', 'qaBank', 'applications']);
  const blob = await RAF.crypto.encrypt({ profile: s.profile || {}, learned: s.learned || {}, qaBank: s.qaBank || [], applications: s.applications || [] }, pass);
  const url = URL.createObjectURL(new Blob([JSON.stringify(blob, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = 'resume-autofill-backup.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $('#backupMsg').textContent = 'Encrypted backup downloaded.';
});

$('#backupImport').addEventListener('click', () => $('#backupFile').click());

$('#backupFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const pass = $('#backupPass').value;
  if (!pass) { $('#backupMsg').textContent = 'Enter the passphrase the backup was encrypted with.'; return; }
  try {
    const blob = JSON.parse(await file.text());
    const data = await RAF.crypto.decrypt(blob, pass);
    await chrome.storage.local.set({ profile: data.profile || {}, learned: data.learned || {}, qaBank: data.qaBank || [], applications: data.applications || [] });
    qaBank = RAF.qa.normalize(data.qaBank || []);
    appLog = data.applications || [];
    renderEditor(data.profile || {});
    mountSkills((data.profile || {}).skills);
    renderLearned(data.learned || {});
    renderQa(); renderLog();
    $('#backupMsg').textContent = 'Backup restored.';
  } catch (err) {
    $('#backupMsg').textContent = `Restore failed: ${err.message} (wrong passphrase or corrupt file?)`;
  }
  e.target.value = '';
});

// mount the adder immediately: the search box, chips, and paste bar must work before storage resolves
mountSkills('');

chrome.storage.local.get(['profile', 'resumeFile', 'learned', 'qaBank', 'applications']).then((s) => {
  renderEditor(s.profile || {});
  mountSkills((s.profile || {}).skills);
  renderLearned(s.learned || {});
  qaBank = RAF.qa.normalize(s.qaBank || []); renderQa();
  appLog = s.applications || []; renderLog();
  renderVersions();
  if (s.resumeFile) $('#msg').textContent = `Stored resume: ${s.resumeFile.name}`;
});

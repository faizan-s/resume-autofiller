// Options: import + parse, the dedicated skills adder, editable profile, learned-mapping table, wipe.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const EXT_MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain', md: 'text/markdown', rtf: 'application/rtf',
};

let pendingFile = null;
let lastResumeText = '';
let skillsCtl = null;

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
      const v = profile[f.key] == null ? '' : String(profile[f.key]);
      html.push(`<label class="fld"><span>${esc(f.label)}${f.blocked ? ' (EEO, opt-in only)' : ''}</span>`
        + `<input data-key="${f.key}" value="${esc(v)}" /></label>`);
    }
  }
  $('#editor').innerHTML = html.join('');
}

function readEditor() {
  const out = {};
  for (const i of document.querySelectorAll('#editor input[data-key]')) {
    const v = i.value.trim();
    if (v) out[i.dataset.key] = v;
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
  for (const host of Object.keys(learned)) {
    for (const fp of Object.keys(learned[host])) {
      rows.push(`<tr><td>${esc(host)}</td><td><code>${fp}</code></td><td>${esc(learned[host][fp])}</td>`
        + `<td><button data-host="${esc(host)}" data-fp="${fp}">remove</button></td></tr>`);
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
  delete learned[e.target.dataset.host][e.target.dataset.fp];
  if (!Object.keys(learned[e.target.dataset.host]).length) delete learned[e.target.dataset.host];
  await chrome.storage.local.set({ learned });
  renderLearned(learned);
});

$('#wipe').addEventListener('click', async () => {
  if (!confirm('Delete your profile, stored resume file, and all learned mappings?')) return;
  await chrome.storage.local.clear();
  renderEditor({});
  mountSkills('');
  renderLearned({});
  $('#msg').textContent = 'All local data deleted.';
});

// mount the adder immediately: the search box, chips, and paste bar must work before storage resolves
mountSkills('');

chrome.storage.local.get(['profile', 'resumeFile', 'learned']).then((s) => {
  renderEditor(s.profile || {});
  mountSkills((s.profile || {}).skills);
  renderLearned(s.learned || {});
  if (s.resumeFile) $('#msg').textContent = `Stored resume: ${s.resumeFile.name}`;
});

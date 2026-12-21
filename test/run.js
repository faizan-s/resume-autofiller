// No test framework. detect/match/fill/parse are pure functions, so jsdom drives them.
// DataTransfer-based file attach is impossible in jsdom (no DataTransfer) — that path is proven by
// test/spike-browser.html in real Chrome with the extension loaded.
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const SRC = (p) => path.join(__dirname, '..', 'src', p);
const FIX = (n) => path.join(__dirname, 'fixtures', n);

let pass = 0, fail = 0;
const eq = (a, b, msg) => a === b
  ? (pass++, console.log(`  PASS ${msg}`))
  : (fail++, console.log(`  FAIL ${msg}\n    got:  ${JSON.stringify(a)}\n    want: ${JSON.stringify(b)}`));
const ok = (c, msg) => c ? (pass++, console.log(`  PASS ${msg}`)) : (fail++, console.log(`  FAIL ${msg}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fixture(name, host) {
  const html = fs.readFileSync(FIX(name), 'utf8');
  return new JSDOM(html, { runScripts: 'dangerously', pretendToBeVisual: true, url: host || 'https://greenhouse.example.com/job/42' });
}

require(SRC('shared/schema.js'));
require(SRC('shared/parse.js'));
require(SRC('shared/skills.js'));
require(SRC('content/detect.js'));
require(SRC('content/match.js'));
require(SRC('content/fill.js'));
require(SRC('content/scan.js'));
require(SRC('content/panel.js'));
const RAF = globalThis.RAF;

async function main() {
  console.log('\n=== Resume Autofiller test suite ===\n');

  console.log('--- manifest ---');
  const mf = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
  eq(mf.manifest_version, 3, 'manifest is MV3');
  for (const r of [mf.background.service_worker, mf.action.default_popup, mf.options_ui.page])
    ok(fs.existsSync(path.join(__dirname, '..', r)), `manifest path exists: ${r}`);
  const bg = fs.readFileSync(SRC('background.js'), 'utf8');
  const files = bg.match(/src\/content\/[^']+/g) || [];
  ok(files.length > 0, 'background declares injectable content files');
  ok(/src\/shared\/schema\.js/.test(bg), 'MAIN-world injection includes shared/schema.js (the page realm needs the field ontology)');
  ok(/src\/shared\/skills\.js/.test(bg), 'MAIN-world injection includes shared/skills.js (the panel skill widget and the one-by-one fill live in the page realm)');
  for (const f of files)
    ok(fs.existsSync(path.join(__dirname, '..', f)), `injected file exists: ${f}`);

  console.log('--- realm split (isolated bridge + pure MAIN-world modules) ---');
  ok(fs.existsSync(path.join(__dirname, 'spike-browser.html')),
    'browser spike page exists (the DataTransfer path is proven there, not in jsdom)');
  ok(/world:\s*'ISOLATED'/.test(bg) && /world:\s*'MAIN'/.test(bg), 'background injects both worlds per frame');
  const stripComments = (s) => s.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const contentDir = path.join(__dirname, '..', 'src', 'content');
  const talkers = fs.readdirSync(contentDir).filter((f) => f.endsWith('.js'))
    .filter((f) => /\bchrome\./.test(stripComments(fs.readFileSync(path.join(contentDir, f), 'utf8'))));
  eq(JSON.stringify(talkers), '["bridge.js"]', 'only bridge.js touches chrome.* in content code');

  console.log('--- bridge relay (state crosses realms as JSON text) ---');
  const w3 = new JSDOM('<p>x', { url: 'https://a.example.com/' }).window;
  const relayed = [], posted = [];
  globalThis.window = w3;
  globalThis.location = w3.location;
  globalThis.chrome = { runtime: { onMessage: { addListener: (l) => relayed.push(l) }, sendMessage: (m) => posted.push(m) } };
  w3.postMessage = (m, o) => posted.push([m, o]);   // spy: jsdom postMessage never delivers, so record what is sent
  const bridgeSrc = fs.readFileSync(SRC('content/bridge.js'), 'utf8');
  eval(bridgeSrc); eval(bridgeSrc);   // simulate re-injection
  eq(relayed.length, 1, 're-injection does not stack the bridge listener');
  relayed[0]({ type: 'RA:STATE', state: { profile: { firstName: 'Faizan' } } }, {}, () => {});
  eq(posted[0][0]['raf-bridge'], 'state', 'state is relayed into the page realm');
  eq(JSON.parse(posted[0][0].state).profile.firstName, 'Faizan', 'state crosses as JSON text, not a live object');
  w3.dispatchEvent(new w3.MessageEvent('message', {
    data: { 'raf-bridge': 'learn', from: 'raf-main', host: 'greenhouse.example.com', fp: 'abc', key: 'city' },
  }));
  eq(JSON.stringify(posted[posted.length - 1]),
    JSON.stringify({ type: 'RA:LEARN', host: 'greenhouse.example.com', fp: 'abc', key: 'city' }),
    'a learned remap travels out through the bridge');
  delete globalThis.chrome; delete globalThis.window; delete globalThis.location;

  console.log('--- parser (single-column txt) ---');
  const p1 = RAF.parse.resume(fs.readFileSync(FIX('resume.txt'), 'utf8'));
  eq(p1.firstName, 'Faizan', 'first name');
  eq(p1.middleName, 'A.', 'middle name');
  eq(p1.lastName, 'Khan', 'last name');
  eq(p1.fullName, 'Faizan A. Khan', 'full name');
  eq(p1.email, 'faizan.khan@example.com', 'email');
  ok(/\(?415\)?/.test(p1.phone || ''), 'phone');
  eq(p1.city, 'San Francisco', 'city');
  eq(p1.state, 'CA', 'state');
  eq(p1.postalCode, '94105', 'postal code');
  eq(p1.linkedin, 'https://linkedin.com/in/faizankhan', 'linkedin url');
  eq(p1.github, 'https://github.com/faizankhan', 'github url');
  eq(p1.currentTitle, 'Senior Software Engineer', 'current title');
  eq(p1.currentCompany, 'Acme Technologies, Inc.', 'current company');
  eq(p1.highestEducation, "Bachelor's", 'highest education level');
  eq(p1.school, 'University of California, Berkeley', 'school');
  eq(p1.major, 'Computer Science', 'major');
  eq(p1.graduationYear, '2016', 'graduation year');
  eq(p1.totalYearsExperience, '10', 'years of experience (Present clamps to today)');

  console.log('--- parser (markdown) ---');
  const p2 = RAF.parse.resume(fs.readFileSync(FIX('resume_2col.md'), 'utf8'));
  eq(p2.firstName, 'Nadia', 'md first name');
  eq(p2.lastName, 'Patel', 'md last name');
  eq(p2.currentCompany, 'Contoso Analytics', 'md current company');
  eq(p2.highestEducation, "Master's", 'md education level');
  eq(p2.school, 'Texas State University', 'md school');
  eq(p2.city, 'Austin', 'md city');

  console.log('--- parser (years from experience-section ranges) ---');
  const p3 = RAF.parse.resume(fs.readFileSync(FIX('resume_years.txt'), 'utf8'));
  eq(p3.totalYearsExperience, '7', 'years are the union of job ranges, not the earliest year in the resume');

  console.log('--- spike: React-controlled inputs ---');
  const gh = fixture('greenhouse_mock.html');
  const d = gh.window.document;
  const first = d.getElementById('first_name');
  first.value = 'PlaceholderText';   // React-sim instance setter keeps the tracker fresh -> onChange skipped
  first.dispatchEvent(new gh.window.Event('input', { bubbles: true }));
  eq(gh.window.__reactState.first_name || '', '', 'plain el.value = silently fails on React input');
  eq(RAF.fill.applyText(first, 'Faizan'), 'filled', 'native-setter applier reports filled');
  eq(gh.window.__reactState.first_name, 'Faizan', 'native setter + input event fires React onChange');

  console.log('--- detect (Greenhouse shape) ---');
  const fields = RAF.detect.scan(d);
  const byLabel = (t) => fields.find((f) => (f.label || '').toLowerCase().includes(t));
  eq(byLabel('first name').name, 'first_name', 'label[for] resolved');
  eq(byLabel('phone number').kind, 'text', 'wrapped label + tel input');
  eq(byLabel('phone number').name, 'phone', 'wrapped label resolves name');
  eq(byLabel('work authorization').kind, 'radio', 'radio group captioned by fieldset legend');
  eq(byLabel('work authorization').radios.length, 2, 'radio group collapses to one descriptor');
  eq(byLabel('sponsorship').kind, 'select', 'select detected');
  eq(byLabel('resume').kind, 'file', 'file input detected');
  eq(byLabel('relocate').kind, 'combobox', 'aria combobox detected');
  eq(byLabel('comments').kind, 'textarea', 'textarea detected');
  ok(!fields.some((f) => f.name === 'csrf' || f.name === 'req_id'), 'hidden inputs skipped');
  eq(byLabel('gender').kind, 'select', 'EEO fields are detected (then blocked)');
  eq(fields.filter((f) => f.kind === 'radio').length, 1, 'one row per radio group');

  console.log('--- detect (shadow DOM, drop zone, Workday table, iCIMS, Lever) ---');
  const af = RAF.detect.scan(fixture('ashby_mock.html', 'https://ashbyhq.example.com/j/1').window.document);
  ok(af.some((f) => f.id === 'sh-email'), 'open shadow root pierced (email)');
  ok(af.some((f) => f.id === 'sh-resume' && f.kind === 'file'), 'file input inside shadow root');

  const sf = RAF.detect.scan(fixture('smartrecruiters_mock.html', 'https://smartrecruiters.example.com/x').window.document);
  ok(sf.some((f) => f.kind === 'dropzone'), 'drop-zone uploader found with no input[type=file]');
  ok(sf.some((f) => f.kind === 'contenteditable'), 'contenteditable detected');
  ok(sf.some((f) => f.label.toLowerCase().includes('full name')), 'aria-label resolves');

  const wf = RAF.detect.scan(fixture('workday_mock.html', 'https://workday.example.com/app').window.document);
  ok(wf.some((f) => f.kind === 'combobox' && f.label.toLowerCase().includes('country')), 'table-cell combobox detected');

  const lf = RAF.detect.scan(fixture('lever_mock.html', 'https://lever.example.com/jobs/9').window.document);
  ok(lf.some((f) => f.label.toLowerCase().includes('full name') && f.id === 'f'), 'aria-labelledby resolves');
  ok(lf.some((f) => f.kind === 'radio' && f.legend.toLowerCase().includes('authorized')), 'legend captions the radio group');

  const ic = RAF.detect.scan(fixture('icims_mock.html', 'https://icims.example.com/a/3').window.document);
  ok(ic.some((f) => f.label.toLowerCase().includes('first name')), 'iCIMS colon labels resolve');

  console.log('--- scan.js (SPA step change) ---');
  const sp = fixture('greenhouse_mock.html');
  let fired = false;
  const stop = RAF.scan.watch(sp.window.document, () => { fired = true; }, 10);
  const added = sp.window.document.createElement('input');
  added.name = 'desired_salary';
  sp.window.document.body.appendChild(added);
  await sleep(150);
  ok(fired, 'MutationObserver re-scan fires on DOM change');
  stop();


  console.log('--- matcher (Greenhouse, real profile) ---');
  const proposals = RAF.match.build(fields, p1, {}, 'greenhouse.example.com');
  const keyOf = (t) => { const p = proposals.find((x) => (x.field.label || '').toLowerCase().includes(t)); return p && p.key; };
  eq(keyOf('first name'), 'firstName', 'first name -> firstName');
  eq(keyOf('last name'), 'lastName', 'last name -> lastName');
  eq(keyOf('email address'), 'email', 'email -> email');
  eq(keyOf('phone number'), 'phone', 'phone -> phone');
  eq(keyOf('resume'), 'resumeFile', 'resume upload -> resumeFile');
  eq(keyOf('linkedin'), 'linkedin', 'LinkedIn URL');
  eq(keyOf('work authorization'), 'workAuthorization', 'work authorization (radio group legend)');
  eq(keyOf('sponsorship'), 'requiresSponsorship', 'sponsorship question');
  eq(keyOf('city'), 'city', 'city (autocomplete)');
  eq(keyOf('comments'), 'coverLetter', 'comments -> coverLetter');
  eq(keyOf('current title'), 'currentTitle', 'current title');
  eq(keyOf('current employer'), 'currentCompany', 'current employer');
  eq(keyOf('gender'), 'gender', 'EEO gender matched for display');
  eq(proposals.find((p) => p.key === 'gender').status, 'blocked', 'EEO field is blocked by default');
  eq(proposals.find((p) => p.key === 'gender').value, '', 'profile has no gender to leak');
  eq(proposals.find((p) => p.field.label === 'First Name').value, 'Faizan', 'first name value from profile');
  ok(proposals.filter((p) => p.status === 'ready').length >= 12, 'most fields ready to fill');
  eq(proposals.filter((p) => p.field.name === 'csrf' || p.field.name === 'req_id').length, 0, 'hidden fields never proposed');

  console.log('--- matcher (other ATS shapes) ---');
  const mp = RAF.match.build(lf, p2, {}, 'lever.example.com');
  eq(mp.find((p) => p.field.id === 'f').key, 'fullName', 'Full Name -> fullName');
  eq(mp.find((p) => p.field.id === 'e').key, 'email', 'aria-labelledby email');
  eq(mp.find((p) => p.field.kind === 'radio').key, 'workAuthorization', 'legend-captioned radio group');

  const wp = RAF.match.build(wf, p1, {}, 'workday.example.com');
  eq(wp.find((p) => p.field.id === 'da-first-name').key, 'firstName', 'table-cell first name');
  eq(wp.find((p) => p.field.id === 'da-resume-file').key, 'resumeFile', 'Workday resume drop zone');

  const ip = RAF.match.build(ic, p1, {}, 'icims.example.com');
  eq(ip.find((p) => p.field.id === 'first_name').key, 'firstName', 'iCIMS colon label');
  eq(ip.find((p) => p.field.id === 'first_name').value, 'Faizan', 'iCIMS first name value');

  const ap = RAF.match.build(af, p2, {}, 'ashbyhq.example.com');
  eq(ap.find((p) => p.field.id === 'sh-resume').key, 'resumeFile', 'file input in shadow root -> resumeFile');

  const sfp = RAF.match.build(sf, p1, {}, 'smartrecruiters.example.com');
  eq(sfp.find((p) => p.field.kind === 'dropzone').key, 'resumeFile', 'drop zone -> resumeFile');

  console.log('--- matcher: guards and learned overrides ---');
  const genderRow = RAF.match.build([{ fp: 'x', kind: 'select', label: 'Gender', name: '', id: '',
    options: [{ text: 'Male' }, { text: 'Female' }], context: '', near: '', placeholder: '', ac: '',
    value: '', required: false, el: null }], p1, {}, 'x.example.com');
  eq(genderRow[0].key, 'gender', 'Gender select is not firstName');

  const learned = { 'greenhouse.example.com': {} };
  learned['greenhouse.example.com'][proposals.find((p) => p.key === 'firstName').field.fp] = 'middleName';
  const second = RAF.match.build(fields, p1, learned, 'greenhouse.example.com');
  eq(second.find((p) => p.source === 'learned').key, 'middleName', 'learned override wins over ontology');
  eq(second.find((p) => p.source === 'learned').confidence, 'learned', 'confidence reported as learned');


  console.log('--- fillers (Greenhouse, verified status) ---');
  const ctx = { eeoOptIn: false };
  const fill = (label, value) => RAF.fill.fillField(byLabel(label), value, ctx);

  eq(fill('first name', 'Faizan'), 'filled', 'first name fills and is verified');
  eq(first.value, 'Faizan', 'first name value landed');
  eq(fill('last name', 'Khan'), 'filled', 'last name fills');
  eq(d.getElementById('email').value, '', 'email untouched until we fill it');
  eq(fill('email address', 'faizan.khan@example.com'), 'filled', 'email fills');
  eq(d.getElementById('email').value, 'faizan.khan@example.com', 'email value landed');
  eq(fill('phone number', '(415) 555-0123'), 'filled', 'phone fills');

  eq(fill('sponsorship', 'Yes'), 'filled', 'select: option text match');
  eq(d.getElementById('sponsorship').value, 'yes', 'select value set to the option value');
  eq(fill('sponsorship', 'No'), 'filled', 'select: re-fill to No');
  eq(fill('sponsorship', 'Maybe'), 'needs-manual', 'select: unmatched option reports needs-manual');

  eq(fill('work authorization', 'Yes'), 'filled', 'radio group: legend label + Yes/No label match');
  const auth = byLabel('work authorization').radios;
  eq(auth.filter((r) => r.checked).length, 1, 'radio: exactly one checked');
  eq(d.querySelector('input[name=work_auth][value=yes]').checked, true, 'radio: the Yes option is checked');
  eq(fill('work authorization', 'No'), 'filled', 'radio group switches to No');
  eq(d.querySelector('input[name=work_auth][value=no]').checked, true, 'radio: No checked, Yes unchecked');
  eq(auth.filter((r) => r.checked).length, 1, 'radio: still exactly one checked');

  eq(fill('gender', 'Male'), 'blocked', 'EEO field stays blocked without opt-in');
  eq(d.getElementById('gender').selectedIndex, 0, 'EEO select untouched while blocked');
  eq(RAF.fill.fillField(byLabel('gender'), 'Male', { eeoOptIn: true }), 'filled', 'EEO fills once opted in');
  d.getElementById('gender').selectedIndex = 0;   // reset, so the panel test below proves Fill leaves EEO alone

  eq(fill('comments', 'My cover letter text'), 'filled', 'textarea fills');
  eq(d.getElementById('comments').value, 'My cover letter text', 'textarea value landed');
  eq(fill('first name', ''), 'skip', 'empty value reports skip');

  const comboStatus = await RAF.fill.fillField(byLabel('relocate'), 'Austin', ctx);
  const comboInput = d.querySelector('[name=work_location]');
  eq(comboStatus, 'filled', 'combobox typed value lands');
  eq(comboInput.value || comboInput.textContent, 'Austin', 'combobox shows the typed value (no fake option click)');

  console.log('--- skills adder (every skill from the resume, as single canonical skills) ---');
  eq(RAF.skills.parse(p1.skills).join(', '), 'Go, Python, TypeScript, PostgreSQL, Kubernetes, gRPC, GitHub',
    'the skills section becomes single canonical skills, in resume order');
  eq(RAF.skills.parse(p2.skills).join(', '), 'SQL, Tableau, Excel, Python', 'the markdown skills section too');

  const p4 = RAF.parse.resume(fs.readFileSync(FIX('resume_skills.txt'), 'utf8'));
  eq(RAF.skills.parse(p4.skills).join(', '),
    'Node.js, React, PostgreSQL, Kubernetes, Python, TypeScript, Docker, AWS, CI/CD, Terraform, Grafana, Redis, '
    + 'Communication, Mentoring, Code Review, GraphQL, Kafka, gRPC, Go',
    'short forms canonicalize (node.js, postgres, k8s, CI/CD), filler words are dropped, and skills used '
    + 'inside bullets (Kubernetes, gRPC, GraphQL, Kafka, Go) count as skills too');
  eq(RAF.skills.parse('react, React, react').length, 1, 'one skill per entry, case-insensitive dedupe');
  eq(RAF.skills.canonical('node'), 'Node.js', 'bare "node" canonicalizes');
  eq(RAF.skills.canonical('k8s'), 'Kubernetes', 'k8s canonicalizes');
  eq(RAF.skills.canonical('zzznotaskill'), '', 'an unknown word is not forced into the dictionary');

  console.log('--- skills adder widget (search one skill, pick it, repeat) ---');
  const wdom = new JSDOM('<!doctype html><html><body><div id="adder"></div></body></html>', { pretendToBeVisual: true });
  const wd = wdom.window.document;
  const wwin = wdom.window;
  const chipText = (c) => c.textContent.replace(/\u00d7/g, '').trim();
  const chips = () => Array.from(wd.querySelectorAll('.raf-chip'));
  const ctl = RAF.skills.mount(wd.getElementById('adder'), 'react, k8s', () => {});
  const ctlInput = ctl.input;
  const typed = (v) => { ctlInput.value = v; ctlInput.dispatchEvent(new wwin.Event('input', { bubbles: true })); };
  const press = (key) => ctlInput.dispatchEvent(new wwin.KeyboardEvent('keydown', { key, bubbles: true }));
  const sug = (label) => Array.from(wd.querySelectorAll('.raf-suggest button')).find((b) => b.textContent === label);

  eq(chips().map(chipText).join(', '), 'React, Kubernetes', 'stored skills come back as chips, canonicalized');
  typed('Pos');
  ok(sug('PostgreSQL'), 'typing a few letters suggests the matching skill from the bundled dictionary');
  ok(wd.querySelector('.raf-suggest button').textContent.startsWith('+ '),
    'the typed word itself is offered, so a skill outside the dictionary can be added too');
  typed('re');
  ok(!sug('React'), 'a skill already added is not offered again');
  ok(sug('REST APIs'), 'the list keeps matching skills that fit what was typed');
  typed('PostgreSQL');
  sug('PostgreSQL').click();
  eq(chips().length, 3, 'picking one suggestion adds exactly one skill');
  typed('Postman');
  ok(sug('Postman'), 'the list filters as more letters are typed');
  typed('react');
  press('Enter');
  eq(chips().length, 3, 'Enter commits a single skill, canonicalized, no duplicate of an existing chip');
  typed('terraform, figma, aws');
  press('Enter');
  eq(chips().map(chipText).join(', '),
    'React, Kubernetes, PostgreSQL, Terraform, Figma, AWS',
    'a comma-separated paste becomes one chip per skill, canonicalized');
  typed('flare8');
  sug('+ flare8').click();
  eq(chipText(chips()[6]), 'flare8', 'a skill outside the dictionary lands as typed');
  chips()[6].querySelector('.raf-x').click();
  eq(chips().length, 6, 'the chip remove button takes that skill off the list');
  ctlInput.value = 'ts';
  press('Enter');
  eq(chipText(chips()[6]), 'TypeScript', 'short forms land as canonical chips (ts -> TypeScript)');
  ctlInput.value = 'docker';
  ctlInput.dispatchEvent(new wwin.Event('blur'));
  ok(chips().some((c) => chipText(c) === 'Docker'), 'blurring the search box commits what was typed');
  ctl.set('postgres, react, node');
  eq(chips().map(chipText).join(', '), 'PostgreSQL, React, Node.js', 're-importing a resume replaces the whole list');
  eq(ctl.tags().join(', '), 'PostgreSQL, React, Node.js', 'the widget hands the list back to the caller');

  console.log('--- skills fill (typing them into the site picker, one at a time) ---');
  const sw = fixture('skills_widget_mock.html');
  const swd = sw.window.document;
  const swFields = RAF.detect.scan(swd);
  const skillsF = swFields.find((f) => f.name === 'skills_widget');
  const multiF = swFields.find((f) => f.name === 'skills_multi');
  eq(skillsF && skillsF.kind, 'combobox', 'the typeahead skill picker is detected as a combobox');
  eq(multiF && multiF.kind, 'combobox', 'select[multiple] counts as a combobox, so it fans out instead of taking the first option');

  const sstats = {};
  const sst = await RAF.fill.fillField(skillsF, 'React, Go, Tableau, Docker', { key: 'skills', stats: sstats, timeoutMs: 250 });
  eq(sst, 'needs-verify', '3 of 4 skills landed, so the row says needs-verify, never a blanket filled');
  eq(JSON.stringify([sstats.added, sstats.want]), JSON.stringify([3, 4]),
    'the skills that landed are counted, so the panel can show 3/4');
  eq(sw.window.__picked().join(', '), 'React, Go, Docker',
    'skills go in one at a time, in profile order; Tableau is skipped because the site does not offer it');
  eq(swd.getElementById('skills_widget').value, '', 'the search box is cleared before the next skill is typed');

  const mstats = {};
  const mst = await RAF.fill.fillField(multiF, 'React, Go, Tableau, Docker', { key: 'skills', stats: mstats, timeoutMs: 250 });
  eq(Array.from(swd.querySelectorAll('#skills_multi option')).filter((o) => o.selected).map((o) => o.textContent.trim()).join(', '),
    'React, Go, Docker', 'a multi-select skill question has every matching option picked, one by one');
  eq(mst, 'needs-verify', 'the multi-select reports the missing skill honestly too');

  eq(await RAF.fill.fillField(skillsF, 'React', { key: 'skills', stats: {}, timeoutMs: 250 }), 'filled',
    'one skill on its own is typed and confirmed by the committed chip, not by typed text');
  eq(await RAF.fill.fillField(skillsF, 'Kubernetes', { key: 'skills', stats: {}, timeoutMs: 250 }), 'needs-manual',
    'a skill the site does not offer is reported needs-manual, not faked as filled');
  eq(RAF.fill.skillsOf('React, Go', { key: 'city' }).length, 0, 'only the skills field fans out, other fields never do');

  console.log('--- fillers (Workday combobox, shadow DOM, contenteditable, checkbox) ---');
  const wEl = wf.find((f) => f.id === 'da-country');
  eq(await RAF.fill.fillField(wEl, 'San Francisco', ctx), 'filled', 'Workday combobox typed value lands');
  eq(wEl.el.value, 'San Francisco', 'Workday combobox shows typed value');

  eq(RAF.fill.fillField(ic.find((f) => f.id === 'first_name'), 'Faizan', ctx), 'filled', 'iCIMS first name fills');
  eq(RAF.fill.fillField(lf.find((f) => f.id === 'f'), 'Nadia Patel', ctx), 'filled', 'Lever full name fills');
  const shEmail = af.find((f) => f.id === 'sh-email');
  eq(RAF.fill.applyText(shEmail.el, 'nadia@example.com'), 'filled', 'shadow-root input fills');
  eq(shEmail.el.value, 'nadia@example.com', 'shadow-root value landed');
  const ce = sf.find((f) => f.kind === 'contenteditable');
  eq(RAF.fill.fillField(ce, 'Dear hiring manager', ctx), 'filled', 'contenteditable fills');
  eq(ce.el.textContent, 'Dear hiring manager', 'contenteditable text landed');
  const consent = sf.find((f) => f.kind === 'checkbox');
  eq(RAF.fill.fillField(consent, 'yes', ctx), 'filled', 'checkbox opt-in fills');
  eq(consent.el.checked, true, 'checkbox becomes checked');
  eq(RAF.fill.fillField(consent, 'no', ctx), 'filled', 'checkbox un-checks');
  eq(consent.el.checked, false, 'checkbox unchecked again');

  console.log('--- fillers (file attach degrades honestly) ---');
  const fileField = fields.find((f) => f.kind === 'file');
  const stored = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n').toString('base64');
  eq(Buffer.from(RAF.fill.bytesOf({ dataUrl: stored }, gh.window)).toString('utf8'), '%PDF-1.4\n',
    'bytesOf decodes the base64 resume the options page stores');
  eq(RAF.fill.fillField(fileField, '', { file: null }), 'needs-manual', 'no resume loaded -> needs-manual');
  eq(RAF.fill.fillField(fileField, '', { file: { name: 'resume.pdf', mime: 'application/pdf', bytes: new Uint8Array([1, 2, 3]) } }),
    'needs-manual', 'jsdom has no DataTransfer -> needs-manual, never a fake filled');


  console.log('--- panel (review-before-fill, Shadow DOM) ---');
  const panel = RAF.panel.render(d, proposals, {
    keys: RAF.schema.fields,
    onKey: () => {}, onValue: () => {},
    onFill: (p) => RAF.fill.fillField(p.field, p.value, ctx),
  });
  const shadow = d.getElementById('raf-panel-host').shadowRoot;
  ok(shadow, 'panel lives in a Shadow DOM (page CSS cannot touch it)');
  ok(panel.querySelector('.note').textContent.includes('Nothing fills until you press Fill'), 'review-first note present');
  const blockedRow = panel.querySelector('.row[data-status=blocked]');
  ok(blockedRow && blockedRow.textContent.includes('Gender'), 'blocked EEO row shown in the panel');
  ok(panel.querySelector(`.row[data-fp="${proposals.find((p) => p.key === 'firstName').field.fp}"] .val`).value === 'Faizan',
    'panel shows the proposed value for first name');
  ok(panel.querySelector('.go'), 'Fill button exists');

  panel.querySelector('.go').dispatchEvent(new (shadow.ownerDocument.defaultView).MouseEvent('click', { bubbles: true }));
  await sleep(120);
  eq(d.getElementById('last_name').value, 'Khan', 'Fill pressed: last name filled');
  eq(d.getElementById('email').value, 'faizan.khan@example.com', 'Fill pressed: email filled');
  const eeoSel = d.getElementById('gender');
  ok(eeoSel.selectedIndex === 0 || eeoSel.value === '', 'Fill never touches the blocked EEO select');

  const mapSelect = panel.querySelector('.row[data-status=blocked] .map');
  mapSelect.value = 'skip';
  mapSelect.dispatchEvent(new (shadow.ownerDocument.defaultView).Event('change', { bubbles: true }));
  eq(panel.querySelector('.row[data-status=skip]').dataset.status, 'skip', 'dropdown can skip a field');

  const skillsProp = proposals.find((p) => p.key === 'skills');
  ok(skillsProp, 'the skills field is proposed to the panel');
  const skillsRow = panel.querySelector(`.row[data-fp="${skillsProp.field.fp}"]`);
  ok(skillsRow.querySelector('.skillbox .raf-tag-input'), 'the skills row carries its own single-skill search box');
  eq(skillsRow.querySelectorAll('.raf-chip').length, 7, 'every skill from the resume shows as a chip in that row');
  const si = skillsRow.querySelector('.raf-tag-input');
  si.value = 'mysql';
  si.dispatchEvent(new (shadow.ownerDocument.defaultView).Event('input', { bubbles: true }));
  const msug = Array.from(skillsRow.querySelectorAll('.raf-suggest button')).find((b) => b.textContent === 'MySQL');
  ok(msug, 'the row suggests the matching skill, to add one at a time');
  msug.click();
  eq(skillsProp.value, 'Go, Python, TypeScript, PostgreSQL, Kubernetes, gRPC, GitHub, MySQL',
    'adding one skill in the panel row updates the proposal value');
  skillsProp.status = 'needs-verify'; skillsProp.added = 7; skillsProp.want = 8;
  RAF.panel.render(d, proposals, { keys: RAF.schema.fields, onKey: () => {}, onValue: () => {}, onFill: () => 'filled' });
  const skillsRow2 = panel.querySelector(`.row[data-fp="${skillsProp.field.fp}"]`);
  eq(skillsRow2.querySelector('.count').textContent, '7/8 skills', 'the row shows how many skills landed after Fill');
  eq(skillsRow2.querySelector('.st').textContent, 'needs-verify', 'the status string stays clean, the count lives in its own badge');

  RAF.panel.unmount(d);
  eq(d.getElementById('raf-panel-host'), null, 'panel unmounts cleanly');

  console.log('--- content wiring (bridge relays state, panel opens in the page realm) ---');
  const gh2 = fixture('greenhouse_mock.html');
  const w2 = gh2.window;
  const MAIN_WORLD = ['shared/schema.js', 'shared/skills.js', 'content/detect.js', 'content/match.js',
    'content/fill.js', 'content/panel.js', 'content/scan.js', 'content/main.js'];
  for (const f of MAIN_WORLD)
    w2.eval(fs.readFileSync(SRC(f), 'utf8'));   // the MAIN-world files, in the page realm
  const post = (data) => w2.dispatchEvent(new w2.MessageEvent('message', { data }));
  post({ 'raf-bridge': 'open', from: 'raf-bridge' });
  eq(w2.document.getElementById('raf-panel-host'), null, 'open before state is a no-op (no chrome access in this realm)');
  post({ 'raf-bridge': 'state', from: 'raf-bridge',
    state: JSON.stringify({ profile: p1, file: null, learned: {}, eeoOptIn: false, host: 'greenhouse.example.com' }) });
  post({ 'raf-bridge': 'open', from: 'raf-bridge' });
  const host2 = w2.document.getElementById('raf-panel-host');
  ok(host2, 'panel opens from bridge messages');
  ok(host2.shadowRoot.querySelectorAll('.row').length >= 10, 'bridge-opened panel lists the fields');
  post({ 'raf-bridge': 'close', from: 'raf-bridge' });
  eq(w2.document.getElementById('raf-panel-host'), null, 'panel closes from a bridge message');

  console.log('--- content wiring (page-realm failure is visible, never silent) ---');
  const w4 = fixture('greenhouse_mock.html').window;
  for (const f of MAIN_WORLD.filter((f) => f !== 'shared/schema.js'))   // the realm background.js used to inject
    w4.eval(fs.readFileSync(SRC(f), 'utf8'));
  const post4 = (data) => w4.dispatchEvent(new w4.MessageEvent('message', { data }));
  post4({ 'raf-bridge': 'state', from: 'raf-bridge',
    state: JSON.stringify({ profile: p1, file: null, learned: {}, eeoOptIn: false, host: 'greenhouse.example.com' }) });
  post4({ 'raf-bridge': 'open', from: 'raf-bridge' });
  const host3 = w4.document.getElementById('raf-panel-host');
  ok(host3 && host3.shadowRoot.querySelector('.note').textContent.includes('Panel failed'),
    'a page-realm crash reports itself in the panel instead of leaving nothing on screen');

  console.log('--- options page (dedicated skills adder) ---');
  const ohtml = fs.readFileSync(path.join(__dirname, '..', 'src', 'options', 'options.html'), 'utf8');
  const ojs = fs.readFileSync(SRC('options/options.js'), 'utf8');
  const ocss = fs.readFileSync(SRC('options/options.css'), 'utf8');
  ok(/id="skillsAdder"/.test(ohtml), 'the options page has the skills adder panel');
  ok(/id="skillsText"/.test(ohtml), 'with a box for comma-separated skill lists');
  ok(/id="skillsFromResume"/.test(ohtml), 'and one button that pulls every skill out of the resume');
  ok(/id="skillsClear"/.test(ohtml), 'and a clear-all button');
  ok(/src="\.\.\/shared\/skills\.js"/.test(ohtml), 'the options page loads the skills module');
  ok(/RAF\.skills\.mount\(\$\('#skillsAdder'\)/.test(ojs), 'the adder is mounted from the saved profile');
  ok(/RAF\.skills\.extract\(lastResumeText\)/.test(ojs), '"add all from the resume" extracts from the parsed resume text');
  ok(/RAF\.skills\.parse\(\$\('#skillsText'\)\.value\)/.test(ojs), 'the paste box splits comma-separated values into single skills');
  ok(/keydown.*Enter/.test(ojs), 'Enter commits what is typed in the adder');
  ok(/RAF\.skills\.join\(skillsCtl\.tags\(\)\)/.test(ojs), 'Save writes the chips back as single skills in profile.skills');
  ok(/f\.key === 'skills'/.test(ojs), 'skills are edited in the adder, not as one text blob');
  ok(/\.[\w-]*\[hidden\]\s*\{\s*display:\s*none/.test(ocss), 'the suggestion list hides properly, since display:flex overrides the default [hidden] rule');

  // run the options page for real, in a simulated page with stubbed chrome.storage
  const runOptions = async () => {
    const ow = new JSDOM(ohtml.replace(/<script src="[^"]+"><\/script>/g, ''), { pretendToBeVisual: true });
    const saved = [];
    globalThis.window = ow.window;
    globalThis.document = ow.window.document;
    globalThis.chrome = { storage: { local: {
      get: () => Promise.resolve({ profile: { skills: 'react, k8s' } }),
      set: (o) => { saved.push(o); return Promise.resolve(); },
      clear: () => Promise.resolve(),
    } } };
    eval(fs.readFileSync(SRC('shared/schema.js'), 'utf8'));
    eval(fs.readFileSync(SRC('shared/parse.js'), 'utf8'));
    eval(fs.readFileSync(SRC('shared/skills.js'), 'utf8'));
    eval(fs.readFileSync(SRC('options/options.js'), 'utf8'));
    const od = ow.window.document;
    const ochip = (c) => c.textContent.replace(/\u00d7/g, '').trim();
    const ochips = () => Array.from(od.querySelectorAll('#skillsAdder .raf-chip')).map(ochip);
    const otype = (el, v) => { el.value = v; el.dispatchEvent(new ow.window.Event('input', { bubbles: true })); };
    const okey = (el, k) => el.dispatchEvent(new ow.window.KeyboardEvent('keydown', { key: k, bubbles: true }));
    const osug = (label) => Array.from(od.querySelectorAll('#skillsAdder .raf-suggest button')).find((b) => b.textContent === label);
    await sleep(0);
    eq(ochips().join(', '), 'React, Kubernetes', 'saved skills come back as chips on the options page');
    const obox = od.querySelector('#skillsText');
    otype(obox, 'python, docker');
    okey(obox, 'Enter');
    eq(ochips().join(', '), 'React, Kubernetes, Python, Docker',
      'a comma-separated paste in the adder box becomes one chip per skill');
    const oinput = od.querySelector('#skillsAdder .raf-tag-input');
    otype(oinput, 'gr');
    ok(osug('Grafana'), 'the single-skill search box suggests skills that fit what was typed');
    ok(od.querySelector('#skillsAdder .raf-suggest button').textContent.startsWith('+ '),
      'and offers the typed word itself, for skills outside the dictionary');
    osug('Grafana').click();
    eq(ochips().length, 5, 'picking a suggestion adds exactly one skill');
    eq(oinput.value, '', 'the search box is cleared after each pick, ready for the next skill');
    ok(/5 skills/.test(od.querySelector('#skillsCount').textContent), 'the panel shows how many skills are set');
    od.querySelector('#save').click();
    await sleep(0);
    eq(saved[0].profile.skills, 'React, Kubernetes, Python, Docker, Grafana',
      'Save writes the chips back into the profile as single skills');
    ok(!Array.from(od.querySelectorAll('#editor input')).some((i) => i.dataset.key === 'skills'),
      'skills are edited in the adder, not as one text blob in the profile editor');
    globalThis.window = null;
    globalThis.document = null;
  };
  await runOptions();

  console.log('--- no network calls anywhere ---');
  const allFiles = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }))
      allFiles.push(e.isDirectory() ? path.join(dir, e.name) : path.join(dir, e.name));
  })(path.join(__dirname, '..', 'src'));
  const text = allFiles.filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(f, 'utf8')).join(' ');
  const net = text.match(/\bfetch\(|XMLHttpRequest|navigator\.sendBeacon|new WebSocket\(|\bhttp:\/\//g) || [];
  eq(net.length, 0, 'zero network calls in the source');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.log('CRASH', (e && e.stack) || e); process.exit(1); });


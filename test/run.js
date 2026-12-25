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
require(SRC('shared/jd.js'));
require(SRC('shared/format.js'));
require(SRC('shared/qa.js'));
require(SRC('shared/applog.js'));
require(SRC('shared/crypto.js'));
require(SRC('shared/store.js'));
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
  ok(mf.permissions.includes('sidePanel'), 'sidePanel permission declared (review UI is extension-owned)');
  for (const r of [mf.background.service_worker, mf.action.default_popup, mf.options_ui.page,
    mf.side_panel.default_path, 'src/panel/review.js'])
    ok(fs.existsSync(path.join(__dirname, '..', r)), `manifest path exists: ${r}`);
  const popupJs = fs.readFileSync(SRC('popup/popup.js'), 'utf8');
  ok(/chrome\.sidePanel\.open\(\{\s*tabId/.test(popupJs),
    'popup opens the side panel directly — the click gesture does not survive a runtime hop to the service worker');
  ok(/origins\.join/.test(popupJs), 'the popup lists each blocked frame origin, not just a count');
  const bg = fs.readFileSync(SRC('background.js'), 'utf8');
  const files = bg.match(/src\/content\/[^']+/g) || [];
  ok(files.length > 0, 'background declares injectable content files');
  ok(/src\/shared\/schema\.js/.test(bg), 'injection includes shared/schema.js (both realms need the field ontology)');
  ok(/src\/shared\/skills\.js/.test(bg), 'injection includes shared/skills.js (the fill of a skills field happens in the page realm)');
  ok(/src\/shared\/format\.js/.test(bg), 'injection includes shared/format.js (value normalizers run in both realms)');
  ok(/src\/shared\/jd\.js/.test(bg), 'injection includes shared/jd.js (the ISOLATED bridge extracts the job description)');
  ok(/RA:UNDO/.test(bg), 'the service worker routes RA:UNDO to the tab bridge (Undo reaches the fills)');
  for (const f of files)
    ok(fs.existsSync(path.join(__dirname, '..', f)), `injected file exists: ${f}`);

  console.log('--- Firefox MV2 build (manifest transform) ---');
  const { buildManifest } = require(path.join(__dirname, '..', 'scripts', 'build-firefox.js'));
  const ff = buildManifest(mf);
  eq(ff.manifest_version, 2, 'the Firefox build emits an MV2 manifest');
  ok(!ff.permissions.includes('sidePanel'), 'the Firefox build drops the Chrome-only sidePanel permission');
  ok(ff.browser_action && ff.browser_action.default_popup === mf.action.default_popup, 'action becomes browser_action with the same popup');
  ok(!ff.side_panel && !ff.minimum_chrome_version, 'side_panel and minimum_chrome_version are dropped');
  eq(ff.background.scripts[0], 'src/background.js', 'the service worker becomes a background script');
  eq(typeof ff.content_security_policy, 'string', 'MV2 CSP is a string, not the MV3 object');
  ok(ff.browser_specific_settings && ff.browser_specific_settings.gecko && ff.browser_specific_settings.gecko.id,
    'a gecko id is set for Firefox');
  ok(ff.permissions.includes('http://localhost/*'), 'host_permissions are merged into permissions for MV2');

  console.log('--- realm split (isolated bridge + pure MAIN-world modules) ---');
  ok(fs.existsSync(path.join(__dirname, 'spike-browser.html')),
    'browser spike page exists (the DataTransfer path is proven there, not in jsdom)');
  ok(/world:\s*'ISOLATED'/.test(bg) && /world:\s*'MAIN'/.test(bg), 'background injects both worlds per frame');
  const stripComments = (s) => s.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const contentDir = path.join(__dirname, '..', 'src', 'content');
  const talkers = fs.readdirSync(contentDir).filter((f) => f.endsWith('.js'))
    .filter((f) => /\bchrome\./.test(stripComments(fs.readFileSync(path.join(contentDir, f), 'utf8'))));
  eq(JSON.stringify(talkers), '["bridge.js"]', 'only bridge.js touches chrome.* in content code');

  console.log('--- bridge (ISOLATED brain: state never crosses into the page realm) ---');
  const w3 = fixture('greenhouse_mock.html').window;
  const relayed = [], posted = [];
  globalThis.window = w3;
  globalThis.document = w3.document;
  globalThis.location = w3.location;
  globalThis.chrome = { runtime: { onMessage: { addListener: (l) => relayed.push(l) }, sendMessage: (m) => { posted.push(m); return Promise.resolve(); } } };
  w3.postMessage = (m, o) => posted.push([m, o]);   // spy: jsdom postMessage never delivers, so record what is sent
  const bridgeSrc = fs.readFileSync(SRC('content/bridge.js'), 'utf8');
  eval(bridgeSrc); eval(bridgeSrc);   // simulate re-injection
  eq(relayed.length, 1, 're-injection does not stack the bridge listener');
  const ack = [];
  const P3 = { firstName: 'Faizan', lastName: 'Khan-Lastname', email: 'secret@x.example' };
  const dispatch = (msg) => new Promise((resolve) => { relayed[0](msg, {}, (r) => { ack.push(r); resolve(r); }); });
  await dispatch({ type: 'RA:STATE', state: { profile: P3, file: null, learned: {}, eeoOptIn: false, host: 'greenhouse.example.com' } });
  const pageMsgs = posted.filter((x) => Array.isArray(x)).map((x) => JSON.stringify(x[0]));
  ok(!pageMsgs.some((s) => s.includes('Khan-Lastname') || s.includes('secret@x.example')),
    'no profile data is posted into the page realm');
  const push3 = posted.find((m) => !Array.isArray(m) && m.type === 'RA:PROPOSALS');
  ok(push3 && push3.proposals.length >= 10, 'scan+match run in ISOLATED and proposals are pushed to the panel');
  ok(push3 && !JSON.stringify(push3.proposals).includes('"el"'),
    'pushed proposals carry display data only, never DOM references');
  // Fill: only the approved (fp, value) pair crosses into MAIN — never the rest of the profile.
  const fn3 = push3.proposals.find((p) => p.key === 'firstName');
  const fnAck = await dispatch({ type: 'RA:FILL', tabId: 1, item: { fp: fn3.field.fp, value: fn3.value, key: fn3.key, kind: fn3.field.kind } });
  const fillMsg = posted.filter((x) => Array.isArray(x)).map((x) => x[0]).find((m) => m['raf-bridge'] === 'fill');
  ok(!fillMsg, 'a text fill is applied in ISOLATED; MAIN is never asked');
  ok(fnAck && fnAck.ok, 'the ISOLATED fill of a text row succeeds');
  const resume3 = w3.document.getElementById('resume');
  if (!resume3) throw new Error('greenhouse_mock.html lost its file input');
  // Stub the file input with a FileList so the bridge sees the file field as ready.
  const fakeFile = new w3.File(['%PDF-1.4 test bytes'], 'fake.pdf', { type: 'application/pdf' });
  Object.defineProperty(resume3, 'files', {
    configurable: true,
    get() { return { length: 1, item: (i) => i === 0 ? fakeFile : null, 0: fakeFile }; },
  });
  // The resume arrives as base64 from chrome.storage, exactly like options.js stores it.
  const storedFile = { name: 'fake.pdf', mime: 'application/pdf',
    dataUrl: 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 test bytes').toString('base64') };
  await dispatch({ type: 'RA:STATE', state: { profile: P3, file: storedFile, learned: {}, eeoOptIn: false, host: 'greenhouse.example.com' } });
  await sleep(10);
  const filePush = posted.filter((m) => !Array.isArray(m) && m.type === 'RA:PROPOSALS').pop();
  const drop3 = filePush && filePush.proposals.find((p) => p.field.kind === 'file');
  if (!drop3) throw new Error('no file-field proposal after files was stubbed');
  await dispatch({ type: 'RA:FILL', tabId: 1, item: { fp: drop3.field.fp, value: drop3.value, key: drop3.key, kind: 'dropzone' } });
  await sleep(20);
  const dropMsg = posted.filter((x) => Array.isArray(x)).map((x) => x[0]).find((m) => m['raf-bridge'] === 'fill');
  ok(dropMsg && dropMsg.items.length === 1, 'a drop-zone fill routes to MAIN carrying one pair');
  ok(dropMsg && dropMsg.nonce, 'every message to MAIN carries the session nonce');
  ok(dropMsg && dropMsg.file, 'resume bytes ride the message only for a file field');
  ok(!JSON.stringify(dropMsg).includes('Khan-Lastname') && !JSON.stringify(dropMsg).includes('secret@x.example'),
    'the fill message carries only the approved pair, not the profile');
  // Handshake: MAIN posts 'ready' on load; the bridge answers exactly once with the nonce.
  w3.dispatchEvent(new w3.MessageEvent('message', {
    data: { 'raf-bridge': 'ready', from: 'raf-main' }, source: w3,
  }));
  await sleep(5);
  const nonceMsg = posted.filter((x) => Array.isArray(x)).map((x) => x[0]).find((m) => m['raf-bridge'] === 'nonce');
  ok(nonceMsg && typeof nonceMsg.nonce === 'string' && nonceMsg.nonce.length > 0,
    'the bridge hands the nonce to the executor exactly once');
  // Blocked EEO: answered in ISOLATED without MAIN ever being asked.
  const gen3 = push3.proposals.find((p) => p.status === 'blocked');
  const blockAck = await dispatch({ type: 'RA:FILL', tabId: 1, item: { fp: gen3.field.fp, value: 'Male', key: 'gender', kind: gen3.field.kind } });
  ok(blockAck && blockAck.status === 'blocked', 'a blocked EEO row is answered blocked without reaching MAIN');
  // P0-3: a learned remap for a hard-blocked field is never stored, and the row stays blocked.
  const otpP = push3.proposals.find((p) => p.field.name === 'otp');
  ok(otpP && otpP.status === 'blocked' && otpP.blockedReason === 'otp', 'the OTP field arrives at the bridge hard-blocked');
  const editAck = await dispatch({ type: 'RA:EDIT', fp: otpP.field.fp, key: 'firstName' });
  ok(editAck && editAck.ok === false && editAck.blocked === true, 'the bridge refuses to learn a remap for a blocked field');
  ok(!posted.filter((m) => !Array.isArray(m) && m.type === 'RA:LEARN').some((m) => m.fp === otpP.field.fp),
    'no RA:LEARN is sent for the blocked field');
  // A learned remap from the overlay must carry the nonce; without it the bridge drops the message.
  // source must be passed explicitly: jsdom leaves it null on dispatched events, but the real
  // postMessage always sets it — and the bridge's e.source === window check depends on it.
  w3.dispatchEvent(new w3.MessageEvent('message', {
    data: { 'raf-bridge': 'learn', from: 'raf-main', fp: 'forged', key: 'city' }, source: w3,
  }));
  ok(!JSON.stringify(posted.slice(-3)).includes('forged'), 'a learn message without the nonce is dropped');
  w3.dispatchEvent(new w3.MessageEvent('message', {
    data: { 'raf-bridge': 'learn', from: 'raf-main', nonce: nonceMsg.nonce, scope: 'greenhouse.example.com', fp: 'abc', key: 'city' },
    source: w3,
  }));
  eq(JSON.stringify(posted[posted.length - 1]),
    JSON.stringify({ type: 'RA:LEARN', scope: 'greenhouse.example.com', fp: 'abc', key: 'city' }),
    'a learned remap with the matching nonce travels out through the bridge');
  delete globalThis.chrome; delete globalThis.window; delete globalThis.location; delete globalThis.document;

  console.log('--- job-description extraction (ISOLATED bridge pushes RA:JD) ---');
  const wJd = fixture('jd_mock.html').window;
  const relayedJd = [], postedJd = [];
  globalThis.window = wJd;
  globalThis.document = wJd.document;
  globalThis.location = wJd.location;
  globalThis.chrome = { runtime: { onMessage: { addListener: (l) => relayedJd.push(l) }, sendMessage: (m) => { postedJd.push(m); return Promise.resolve(); } } };
  wJd.postMessage = (m, o) => postedJd.push([m, o]);
  delete globalThis.__rafBridge;   // fresh injection into a new page: the re-injection guard must not block it
  eval(bridgeSrc);
  eq(relayedJd.length, 1, 'the bridge registers one listener on the JD page');
  await new Promise((resolve) => relayedJd[0]({ type: 'RA:STATE', state: { profile: {}, file: null, learned: {}, eeoOptIn: false, host: 'jd.example.com' } }, {}, () => resolve()));
  const jdMsg = postedJd.find((m) => !Array.isArray(m) && m.type === 'RA:JD');
  ok(jdMsg && /Kubernetes/.test(jdMsg.text) && /Terraform/.test(jdMsg.text), 'the bridge extracts the ld+json JobPosting description and pushes RA:JD');
  ok(jdMsg && !/<[a-z]/i.test(jdMsg.text), 'the pushed JD text is plain text with HTML stripped');
  delete globalThis.chrome; delete globalThis.window; delete globalThis.location; delete globalThis.document;

  console.log('--- job-description skill gap (P3, zero network) ---');
  const jdw = fixture('jd_mock.html').window;
  const jdText = RAF.jd.extractText(jdw.document);
  ok(/Kubernetes/.test(jdText) && /Terraform/.test(jdText) && /Salesforce/.test(jdText), 'extractText reads the ld+json JobPosting description');
  ok(!/<[a-z]/i.test(jdText), 'extractText strips HTML from the description');
  const artDoc = new JSDOM('<article><p>We need Go and Docker.</p></article>', { url: 'https://x.example' }).window.document;
  eq(RAF.jd.extractText(artDoc), 'We need Go and Docker.', 'extractText falls back to the article container');
  const g1 = RAF.jd.gap('We need React, Kubernetes, Terraform and Docker.', 'React, Python');
  eq(JSON.stringify(g1.matched), '["React"]', 'gap: skills the resume already has are matched');
  eq(JSON.stringify(g1.missing), '["Kubernetes","Terraform","Docker"]', 'gap: skills the resume lacks are missing, longest-first');
  eq(g1.coverage, 0.25, 'gap: coverage is the matched fraction of JD skills');
  eq(g1.verdict, 'partial', 'gap: 25% coverage is a partial match');
  const g2 = RAF.jd.gap('', 'React');
  eq(JSON.stringify(g2), '{"matched":[],"missing":[],"coverage":0,"verdict":"none","jdCount":0}', 'gap: empty JD text yields empty lists and a none verdict');
  const g3 = RAF.jd.gap('kubernetes, KUBERNETES and k8s', 'Kubernetes');
  eq(JSON.stringify(g3.matched), '["Kubernetes"]', 'gap: matching is case-insensitive and dedupes');
  eq(g3.coverage, 1, 'gap: full coverage is 1');
  eq(g3.verdict, 'limited', 'gap: a 1-skill JD is too small to call a match, so it is a limited comparison');
  const g4 = RAF.jd.gap('React and Kubernetes', 'React');
  eq(g4.verdict, 'limited', 'gap: a 2-skill JD is too small to call a match, so it is a limited comparison');
  const g5 = RAF.jd.gap('Kubernetes', 'React');
  eq(g5.verdict, 'gap', 'gap: zero coverage with a non-empty JD is a skill gap');
  const g6 = RAF.jd.gap('We need React, Kubernetes, Terraform and Docker.', 'React, Kubernetes, Terraform, Docker');
  eq(g6.verdict, 'strong', 'gap: a real sample (4 JD skills) with full coverage is still a strong match');
  eq(g6.jdCount, 4, 'gap: jdCount reports how many JD skills were recognized');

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


  console.log('--- format normalizers (idempotent, no-op on non-matching input) ---');
  eq(RAF.format.apply('2016', 'date:YYYY'), '2016', 'a bare graduation year stays a year, never becomes 01/01/2016');
  eq(RAF.format.apply('2016-05-01', 'date:YYYY'), '2016', 'a full date reduces to the year for date:YYYY');
  eq(RAF.format.apply('2016-05', 'date:YYYY-MM'), '2016-05', 'YYYY-MM keeps year and month');
  eq(RAF.format.apply('05/2016', 'date:MM/YYYY'), '05/2016', 'MM/YYYY is already in shape');
  eq(RAF.format.apply('(415) 555-0123', 'phone:us'), '(415) 555-0123', 'a US phone is idempotent');
  eq(RAF.format.apply('4155550123', 'phone:us'), '(415) 555-0123', 'a bare US number is formatted');
  eq(RAF.format.apply('+91 98765 43210', 'phone:in91'), '+91 98765 43210', 'an Indian phone is idempotent');
  eq(RAF.format.apply('919876543210', 'phone:in91'), '+91 98765 43210', 'a bare Indian number is formatted');
  eq(RAF.format.apply('not a phone', 'phone:us'), 'not a phone', 'a non-phone value is left alone');
  eq(RAF.format.apply('San Francisco', 'location'), 'San Francisco', 'location trims but never re-cases');
  eq(RAF.format.apply('', 'date:YYYY'), '', 'empty stays empty');
  eq(RAF.format.hintFor('graduationYear'), 'date:YYYY', 'graduationYear hint comes from the schema');
  eq(RAF.format.hintFor('phone'), 'phone:us', 'phone hint comes from the schema');
  eq(RAF.format.hintFor('firstName'), 'text', 'firstName hints text, a no-op format');
  eq(RAF.format.apply('15/07/2016', 'date:MM/YYYY'), '07/2016', 'DD/MM/YYYY is read day-first, not month-first');
  eq(RAF.format.apply('07/15/2016', 'date:MM/YYYY'), '07/2016', 'MM/DD/YYYY is read month-first');
  eq(RAF.format.apply('San Francisco, CA 94105', 'location:city'), 'San Francisco', 'location:city pulls the city out of a combined value');
  eq(RAF.format.apply('San Francisco, CA 94105', 'location:state'), 'CA', 'location:state pulls the state');
  eq(RAF.format.apply('San Francisco, CA 94105', 'location:postalCode'), '94105', 'location:postalCode pulls the postal code');
  eq(RAF.format.apply('CA', 'location:state'), 'CA', 'a single-value state falls back to the whole value');
  eq(RAF.format.hintFor('city'), 'location:city', 'the city hint carries the location part');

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

  console.log('--- P1-2 repeatable cards (experience[]/education[] per card) ---');
  // The parser emits one entry per job/education line, so a repeated-card form can fill each card.
  ok(Array.isArray(p1.experience) && p1.experience.length >= 2, 'parser emits an experience[] array');
  eq(p1.experience[0].title, 'Senior Software Engineer', 'experience[0] is the most recent job');
  eq(p1.experience[0].company, 'Acme Technologies, Inc.', 'experience[0] company');
  ok(Array.isArray(p1.education) && p1.education.length >= 1, 'parser emits an education[] array');
  eq(p1.education[0].school, 'University of California, Berkeley', 'education[0] school');
  eq(p1.education[0].graduationYear, '2016', 'education[0] graduation year');

  const rc = fixture('repeat_cards_mock.html');
  const rcFields = RAF.detect.scan(rc.window.document);
  const cardOf = (id) => rcFields.find((f) => f.id === id);
  eq(cardOf('jt0').cardIndex, 0, 'first job card is card 0');
  eq(cardOf('jt1').cardIndex, 1, 'second job card is card 1');
  eq(cardOf('emp').cardIndex, -1, 'a one-off field is not in a repeated card');
  const rcP = RAF.match.build(rcFields, p1, {}, 'repeat.example.com');
  const rcVal = (id) => rcP.find((p) => p.field.id === id).value;
  eq(rcVal('jt0'), 'Senior Software Engineer', 'card 0 title comes from experience[0]');
  eq(rcVal('jc0'), 'Acme Technologies, Inc.', 'card 0 company comes from experience[0]');
  eq(rcVal('jt1'), 'Software Engineer', 'card 1 title comes from experience[1]');
  eq(rcVal('jc1'), 'Globex LLC', 'card 1 company comes from experience[1]');
  eq(rcVal('emp'), 'Acme Technologies, Inc.', 'a one-off field keeps the flat currentCompany value');

  console.log('--- per-card fill buttons (fill one repeated card at a time) ---');
  const cdom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
  const cardPanel = RAF.panel.render(cdom.window.document, rcP, {
    keys: RAF.schema.fields, onKey: () => {}, onValue: () => {}, onFill: () => 'filled',
  });
  const cardBtns = Array.from(cardPanel.querySelectorAll('.card-fill'));
  eq(cardBtns.length, 2, 'two repeated job cards get two per-card fill buttons');
  eq(cardBtns.map((b) => b.textContent).join(' | '), 'Fill experience #1 | Fill experience #2',
    'the buttons are labelled per card, from the card group');
  eq(cardBtns.map((b) => b.dataset.card).join(','), '0,1', 'each button carries its card index');
  ok(cardPanel.querySelector('.undo'), 'the footer carries an Undo fill button');
  RAF.panel.unmount(cdom.window.document);

  console.log('--- matcher: guards and learned overrides ---');
  const genderRow = RAF.match.build([{ fp: 'x', kind: 'select', label: 'Gender', name: '', id: '',
    options: [{ text: 'Male' }, { text: 'Female' }], context: '', near: '', placeholder: '', ac: '',
    value: '', required: false, el: null }], p1, {}, 'x.example.com');
  eq(genderRow[0].key, 'gender', 'Gender select is not firstName');

  console.log('--- matcher: common ATS application questions ---');
  const mkQ = (fp, label, kind, options) => ({ fp, kind, label, name: '', id: fp,
    options: (options || []).map((t) => ({ text: t })), context: '', near: '', placeholder: '', ac: '',
    value: '', required: false, el: null });
  const qp = RAF.match.build([
    mkQ('q-elig', 'Are you legally eligible to work in this country?', 'select', ['Yes', 'No']),
    mkQ('q-related', 'Are you related to anyone working at Acme at present?', 'select', ['Yes', 'No']),
    mkQ('q-worked', 'Have you worked for Acme before?', 'select', ['Yes', 'No']),
    mkQ('q-heard', 'How did you hear about us?', 'select', ['LinkedIn', 'Indeed', 'Other']),
    mkQ('q-localgiven', 'Local Given Name(s)', 'text'),
    mkQ('q-localfamily', 'Local Family Name', 'text'),
    mkQ('q-devtype', 'Phone Device Type', 'select', ['Mobile', 'Home', 'Work']),
    mkQ('q-code', 'Country Phone Code', 'select', ['+1', '+91']),
  ], p1, {}, 'questions.example.com');
  const qk = (fp) => qp.find((p) => p.field.fp === fp);
  eq(qk('q-elig').key, 'workAuthorization', 'legally eligible to work -> workAuthorization');
  eq(qk('q-elig').value, 'Yes', 'work authorization falls back to its Yes default');
  eq(qk('q-related').key, 'relatedToEmployee', 'related to anyone working -> relatedToEmployee');
  eq(qk('q-related').value, 'No', 'related-to-employee falls back to its No default');
  eq(qk('q-worked').key, 'previouslyEmployed', 'worked before -> previouslyEmployed');
  eq(qk('q-worked').value, 'No', 'previously-employed falls back to its No default');
  eq(qk('q-heard').key, 'heardAbout', 'how did you hear about us -> heardAbout');
  eq(qk('q-heard').status, 'missing', 'heard-about has no default, so it waits for the reviewer');
  eq(qk('q-localgiven').key, 'localFirstName', 'local given name -> localFirstName, not firstName');
  eq(qk('q-localgiven').value, p1.firstName, 'local given name falls back to the profile first name');
  eq(qk('q-localfamily').key, 'localLastName', 'local family name -> localLastName, not lastName');
  eq(qk('q-localfamily').value, p1.lastName, 'local family name falls back to the profile last name');
  eq(qk('q-devtype').key, 'phoneDeviceType', 'phone device type -> phoneDeviceType, not phone');
  eq(qk('q-code').key, 'phoneCountryCode', 'country phone code -> phoneCountryCode, not phone or country');

  const learned = { 'greenhouse.example.com': {} };
  learned['greenhouse.example.com'][proposals.find((p) => p.key === 'firstName').field.fp] = 'middleName';
  const second = RAF.match.build(fields, p1, learned, 'greenhouse.example.com');
  eq(second.find((p) => p.source === 'learned').key, 'middleName', 'learned override wins over ontology');
  eq(second.find((p) => p.source === 'learned').confidence, 'learned', 'confidence reported as learned');

  console.log('--- company-scoped learned mappings (shared ATS boards do not leak across employers) ---');
  eq(RAF.detect.scopeOf('https://boards.greenhouse.io/acme/jobs/1'), 'boards.greenhouse.io/acme', 'greenhouse: company is the first path segment');
  eq(RAF.detect.scopeOf('https://jobs.lever.co/acme/5t5'), 'jobs.lever.co/acme', 'lever: company is the first path segment');
  eq(RAF.detect.scopeOf('https://jobs.ashbyhq.com/acme/123'), 'jobs.ashbyhq.com/acme', 'ashby: company is the first path segment');
  eq(RAF.detect.scopeOf('https://acme.wd12.myworkdayjobs.com/careers'), 'acme.wd12.myworkdayjobs.com/acme', 'workday: company is the first subdomain');
  eq(RAF.detect.scopeOf('https://example.com/job'), 'example.com', 'a non-ATS host scopes to the bare host');
  // Two employers on one shared board get separate learned maps: a remap for one never applies to the other.
  const ghFields2 = RAF.detect.scan(fixture('greenhouse_mock.html').window.document);
  const fpFirst = ghFields2.find((f) => f.name === 'first_name').fp;
  const scoped = { 'boards.greenhouse.io/acme': { [fpFirst]: 'middleName' }, 'boards.greenhouse.io/globex': {} };
  eq(RAF.match.build(ghFields2, p1, scoped, 'boards.greenhouse.io/acme').find((p) => p.field.name === 'first_name').key,
    'middleName', 'company A learns first_name -> middleName');
  eq(RAF.match.build(ghFields2, p1, scoped, 'boards.greenhouse.io/globex').find((p) => p.field.name === 'first_name').key,
    'firstName', 'company B on the same board is NOT affected by company A\'s remap');
  // A host-level entry (legacy, pre-scoping) still applies when no company-scoped entry exists.
  const legacy = { 'boards.greenhouse.io': { [fpFirst]: 'lastName' } };
  eq(RAF.match.build(ghFields2, p1, legacy, 'boards.greenhouse.io/acme').find((p) => p.field.name === 'first_name').key,
    'lastName', 'a host-level legacy remap still applies as the fallback');

  console.log('--- P0-3 sensitive-field blocklist (never filled, never learned) ---');
  const ghP = RAF.match.build(fields, p1, {}, 'greenhouse.example.com');
  const sensOf = (id) => ghP.find((p) => p.field.id === id);
  eq(sensOf('otp').status, 'blocked', 'OTP field (autocomplete one-time-code) is hard-blocked');
  eq(sensOf('otp').blockedReason, 'otp', 'OTP block reason reported for tuning');
  eq(sensOf('cc').blockedReason, 'payment', 'card field (cc-number) is hard-blocked as payment');
  eq(sensOf('ssn').blockedReason, 'national-id', 'SSN field is hard-blocked as a national id');
  ok(sensOf('hn').hardBlocked, 'do_not_fill honeypot is hard-blocked');
  eq(sensOf('trap').blockedReason, 'honeypot-name', 'opacity:0 trap field is hard-blocked');
  const optIn = RAF.match.build(fields, p1, {}, 'greenhouse.example.com', { eeoOptIn: true });
  eq(optIn.find((p) => p.field.id === 'otp').status, 'blocked', 'the hard block survives the EEO opt-in');
  eq(optIn.find((p) => p.field.id === 'cc').value, '', 'no value is ever proposed for a blocked field');
  const learnedSsn = { 'greenhouse.example.com': {} };
  learnedSsn['greenhouse.example.com'][sensOf('ssn').field.fp] = 'fullName';
  eq(RAF.match.build(fields, p1, learnedSsn, 'greenhouse.example.com').find((p) => p.field.id === 'ssn').status,
    'blocked', 'a learned remap cannot un-block a sensitive field');
  eq(RAF.fill.fillField(sensOf('otp').field, '123456', { eeoOptIn: true }), 'blocked',
    'the filler refuses an OTP field even with opt-in');
  ok(sensOf('zip').status !== 'blocked', 'Postal Code is not mistaken for an OTP field');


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

  console.log('--- verified combobox option selection (portal options, hidden input + aria-selected) ---');
  const cb = fixture('combobox_portal_mock.html');
  const cbd = cb.window.document;
  const cbFields = RAF.detect.scan(cbd);
  const cbCountry = cbFields.find((f) => f.id === 'cb-country');
  const cbCity = cbFields.find((f) => f.id === 'cb-city');
  eq(cbCountry && cbCountry.kind, 'combobox', 'the portal combobox is detected');

  // exact match: the option is clicked and the selection is verified by the hidden input + aria-selected
  let cbStatus = await RAF.fill.applyCombobox(cbCountry.el, 'India', 400);
  eq(cbStatus, 'filled', 'an exact option is clicked and the selection is verified, not assumed');
  eq(cbd.getElementById('cb-country-val').value, 'India', 'the committed value lands in the hidden input');
  eq(cbd.getElementById('cb-country').value, 'India', 'the visible input shows the committed value');

  // ambiguous: two options contain the typed word, so nothing is clicked and the typed value stands
  cbd.getElementById('cb-country-val').value = '';
  cbStatus = await RAF.fill.applyCombobox(cbCountry.el, 'United', 400);
  eq(cbStatus, 'filled', 'ambiguous options are not guessed; the typed value lands');
  eq(cbd.getElementById('cb-country-val').value, '', 'no option was clicked, so the hidden input stays empty');

  // unique containment: one option contains the typed prefix, so it is clicked and verified
  cbStatus = await RAF.fill.applyCombobox(cbCity.el, 'San Fran', 400);
  eq(cbStatus, 'filled', 'a unique containment match is clicked and the selection is verified');
  eq(cbd.getElementById('cb-city-val').value, 'San Francisco', 'the containment match committed its value');

  // zero match: no option matches, so nothing is clicked and the typed value stands
  cbd.getElementById('cb-city-val').value = '';
  cbStatus = await RAF.fill.applyCombobox(cbCity.el, 'Nowhere', 400);
  eq(cbStatus, 'filled', 'no matching option leaves the typed value in place');
  eq(cbd.getElementById('cb-city-val').value, '', 'nothing was clicked, so the hidden input stays empty');

  console.log('--- skills adder (every skill from the resume, as single canonical skills) ---');
  eq(RAF.skills.parse(p1.skills).join(', '), 'Go, Python, TypeScript, PostgreSQL, Kubernetes, gRPC, GitHub',
    'the skills section becomes single canonical skills, in resume order');
  eq(RAF.skills.parse(p2.skills).join(', '), 'SQL, Tableau, Excel, Python', 'the markdown skills section too');

  const p4 = RAF.parse.resume(fs.readFileSync(FIX('resume_skills.txt'), 'utf8'));
  eq(RAF.skills.parse(p4.skills).join(', '),
    'Node.js, React, PostgreSQL, Kubernetes, Python, TypeScript, Docker, AWS, CI/CD, Terraform, Grafana, Redis, '
    + 'Go, gRPC, GraphQL, Kafka, Communication, Mentoring, Code Review',
    'short forms canonicalize (node.js, postgres, k8s, CI/CD), filler words are dropped, skills used inside '
    + 'bullets count too, and technical skills sort ahead of soft skills');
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
  ctl.set('communication, react, docker');
  eq(chips().map(chipText).join(', '), 'React, Docker, Communication',
    'the widget sorts technical skills ahead of soft skills on every change');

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

  // A saved answer from the question bank surfaces as a suggestion on a matching unmatched field.
  const qaBank = RAF.qa.normalize([{ question: 'Are you willing to relocate?', answer: 'Yes' }]);
  const qaProp = {
    field: { fp: 'qa-relocate', label: 'Willing to relocate?', kind: 'text', name: 'relocate', required: false },
    value: '', key: '', status: 'unmatched', confidence: 'low', group: 'other', cardIndex: -1,
    __qaBank: qaBank,
  };
  RAF.panel.render(d, [qaProp], { keys: RAF.schema.fields, onKey: () => {}, onValue: () => {}, onFill: () => 'filled' });
  const qaRow = panel.querySelector('.row[data-fp="qa-relocate"]');
  const qaBtn = qaRow && qaRow.querySelector('.qa-use');
  ok(qaBtn, 'a field matching a saved question gets a "use saved answer" button');
  if (qaBtn) {
    qaBtn.dispatchEvent(new (shadow.ownerDocument.defaultView).MouseEvent('click', { bubbles: true }));
    eq(qaProp.value, 'Yes', 'clicking the suggestion fills the saved answer into the proposal');
    eq(qaProp.status, 'ready', 'the suggestion moves the row to ready so Fill can apply it');
  }

  RAF.panel.unmount(d);
  eq(d.getElementById('raf-panel-host'), null, 'panel unmounts cleanly');

  console.log('--- content wiring (MAIN world is a minimal executor) ---');
  const gh2 = fixture('greenhouse_mock.html');
  const w2 = gh2.window;
  const MAIN_WORLD = ['shared/schema.js', 'shared/skills.js', 'content/detect.js', 'content/match.js',
    'content/fill.js', 'content/panel.js', 'content/main.js'];
  // source is set explicitly because the executor rejects events whose source is not its own window
  const post = (data) => w2.dispatchEvent(new w2.MessageEvent('message', { data, source: w2 }));
  const toPage = [];
  w2.postMessage = (m, o) => toPage.push([m, o]);   // spy installed BEFORE eval: 'ready' fires on load
  for (const f of MAIN_WORLD)
    w2.eval(fs.readFileSync(SRC(f), 'utf8'));   // the MAIN-world files, in the page realm
  ok(toPage.map((x) => x[0]).some((m) => m['raf-bridge'] === 'ready'),
    'the executor asks for the session nonce on load');

  // P0-2 handshake: a stand-in bridge answers with a nonce, then commands carry it.
  const NONCE = 'test-nonce';
  post({ 'raf-bridge': 'nonce', from: 'raf-bridge', nonce: NONCE });
  const fnProp = proposals.find((p) => p.key === 'firstName');
  post({ 'raf-bridge': 'fill', from: 'raf-bridge', reqId: 'req-x',
    items: [{ fp: fnProp.field.fp, value: 'HACKED', key: 'firstName', kind: 'text' }], eeo: false, file: null });
  eq(w2.document.getElementById('first_name').value, '', 'a fill without the matching nonce is dropped');

  // Fill command: only approved (fp, value) pairs, no profile.
  post({ 'raf-bridge': 'fill', from: 'raf-bridge', nonce: NONCE, reqId: 'req-1',
    items: [{ fp: fnProp.field.fp, value: 'Faizan', key: 'firstName', kind: 'text' }], eeo: false, file: null });
  await sleep(50);
  eq(w2.document.getElementById('first_name').value, 'Faizan', 'MAIN fills the approved pair by fingerprint');
  const back = toPage.map((x) => x[0]).find((m) => m['raf-bridge'] === 'filled');
  ok(back && back.reqId === 'req-1', 'MAIN answers with the request id');
  ok(back && back.nonce === NONCE, 'the answer carries the session nonce');
  ok(back && back.results.some((r) => r.fp === fnProp.field.fp && r.status === 'filled'),
    'the fill status returns per field');

  // Overlay fallback: rendered only from an 'open' carrying serialized proposals.
  const ser = proposals.map((p) => ({
    field: { fp: p.field.fp, label: p.field.label, kind: p.field.kind, name: p.field.name, required: !!p.field.required },
    value: p.value, key: p.key, status: p.status, confidence: p.confidence, group: p.group,
  }));
  post({ 'raf-bridge': 'open', from: 'raf-bridge', nonce: NONCE, proposals: ser });
  const host2 = w2.document.getElementById('raf-panel-host');
  ok(host2, 'overlay fallback opens from the bridge open message');
  ok(host2 && host2.shadowRoot.querySelectorAll('.row').length >= 10, 'fallback overlay lists the fields');
  post({ 'raf-bridge': 'close', from: 'raf-bridge', nonce: NONCE });
  eq(w2.document.getElementById('raf-panel-host'), null, 'overlay closes from a bridge message');

  console.log('--- content wiring (page-realm failure is visible, never silent) ---');
  const w4 = fixture('greenhouse_mock.html').window;
  for (const f of MAIN_WORLD.filter((f) => f !== 'shared/schema.js'))   // break it on purpose
    w4.eval(fs.readFileSync(SRC(f), 'utf8'));
  const post4 = (data) => w4.dispatchEvent(new w4.MessageEvent('message', { data, source: w4 }));
  post4({ 'raf-bridge': 'nonce', from: 'raf-bridge', nonce: NONCE });
  post4({ 'raf-bridge': 'open', from: 'raf-bridge', nonce: NONCE, proposals: ser });
  const host3 = w4.document.getElementById('raf-panel-host');
  ok(host3 && host3.shadowRoot.querySelector('.note').textContent.includes('Panel failed'),
    'a page-realm crash reports itself in the overlay instead of leaving nothing on screen');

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
    eval(fs.readFileSync(SRC('shared/qa.js'), 'utf8'));
    eval(fs.readFileSync(SRC('shared/applog.js'), 'utf8'));
    eval(fs.readFileSync(SRC('shared/crypto.js'), 'utf8'));
    eval(fs.readFileSync(SRC('shared/store.js'), 'utf8'));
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
    // prepopulated dropdowns: presets plus one Custom free-text choice
    ok(RAF.schema.byKey.gender.options.includes('Male'), 'gender carries the common presets');
    ok(RAF.schema.byKey.country.options.includes('India'), 'country carries the common presets');
    ok(RAF.schema.byKey.nationalOrigin.options.includes('Indian'), 'national origin carries the common presets');
    ok(RAF.schema.byKey.pronouns.options.includes('they/them'), 'pronouns carry the common presets');
    ok(RAF.schema.byKey.noticePeriod.options.includes('1 month'), 'notice period carries the common presets');
    ok(RAF.schema.byKey.heardAbout.options.includes('LinkedIn'), 'heard-about carries the common sources');
    ok(RAF.schema.byKey.phoneDeviceType.options.includes('Mobile'), 'phone device type carries the common device types');
    ok(RAF.schema.byKey.phoneCountryCode.options.includes('+1'), 'country phone code carries the common dial codes');
    eq(RAF.schema.byKey.workAuthorization.default, 'Yes', 'work authorization defaults to Yes');
    eq(RAF.schema.byKey.relatedToEmployee.default, 'No', 'related-to-employee defaults to No');
    eq(RAF.schema.byKey.previouslyEmployed.default, 'No', 'previously-employed defaults to No');
    const gsel = od.querySelector('#editor select[data-key="gender"]');
    ok(gsel && Array.from(gsel.options).some((o) => o.textContent === 'Custom…'),
      'a categorical field renders a dropdown ending in a Custom choice');
    const gbox = gsel.closest('.fld').querySelector('input[data-custom-key]');
    ok(gbox && gbox.hidden, 'the custom box stays hidden while nothing custom is chosen');
    const csel = od.querySelector('#editor select[data-key="country"]');
    csel.value = 'India';
    od.querySelector('#save').click();
    await sleep(0);
    eq(saved[1].profile.country, 'India', 'a preset choice is saved as its value');
    gsel.value = '__custom__';
    gsel.dispatchEvent(new ow.window.Event('change', { bubbles: true }));
    ok(!gbox.hidden, 'choosing Custom reveals the free-text box');
    gbox.value = 'Ze/Zir';
    od.querySelector('#save').click();
    await sleep(0);
    eq(saved[2].profile.gender, 'Ze/Zir', 'the typed custom value is saved, never the sentinel');
    renderEditor({ gender: 'Ze/Zir' });
    const back = od.querySelector('#editor select[data-key="gender"]');
    const backBox = back.closest('.fld').querySelector('input[data-custom-key]');
    eq(back.value, '__custom__', 'a stored value outside the presets reopens as Custom');
    eq(backBox.value, 'Ze/Zir', 'and keeps its text, so a parsed value is never lost');
    renderEditor({});
    const authSel = od.querySelector('#editor select[data-key="workAuthorization"]');
    ok(authSel && authSel.value === 'Yes', 'the editor pre-selects the work-authorization default when the profile has none');
    globalThis.window = null;
    globalThis.document = null;
  };
  await runOptions();

  console.log('--- custom question bank (saved answers, matched to fields) ---');
  const bank = RAF.qa.normalize([
    { question: 'Are you authorized to work in the US?', answer: 'Yes, no sponsorship needed' },
    { question: 'Do you require visa sponsorship?', answer: 'No' },
    { question: 'Are you willing to relocate?', answer: 'Yes' },
  ]);
  eq(bank.length, 3, 'the bank normalizes to three entries');
  eq(RAF.qa.matchFor({ label: 'Authorized to work in the US?', name: 'work_auth' }, bank).answer,
    'Yes, no sponsorship needed', 'a field about work authorization matches the saved answer');
  eq(RAF.qa.matchFor({ label: 'Visa sponsorship required?', name: 'sponsor' }, bank).answer,
    'No', 'a field about sponsorship matches its own saved answer');
  eq(RAF.qa.matchFor({ label: 'Favorite color', name: 'color' }, bank), null,
    'an unrelated field gets no suggestion');
  eq(RAF.qa.suggest('visa', bank).length >= 1, true, 'suggest() finds bank entries by topic');
  eq(RAF.qa.normalize([{ question: '', answer: 'x' }]).length, 0, 'an entry without a question is dropped');

  console.log('--- application log (track status, avoid double-applying) ---');
  let log = RAF.applog.add([], { company: 'Acme', role: 'Engineer', url: 'https://acme.com' });
  eq(log.length, 1, 'add() appends one application');
  eq(log[0].status, 'applied', 'a new application starts as applied');
  log = RAF.applog.setStatus(log, log[0].id, 'interview');
  eq(log[0].status, 'interview', 'setStatus moves an application to interview');
  eq(RAF.applog.counts(log).interview, 1, 'counts() tallies the interview status');
  eq(RAF.applog.setStatus(log, log[0].id, 'bogus')[0].status, 'interview', 'an unknown status is ignored');
  log = RAF.applog.remove(log, log[0].id);
  eq(log.length, 0, 'remove() drops the application');

  console.log('--- encrypted backup (AES-GCM round-trip, wrong passphrase fails) ---');
  const payload = { profile: { firstName: 'Faizan' }, qaBank: bank };
  const blob = await RAF.crypto.encrypt(payload, 'correct horse');
  ok(blob.data && blob.salt && blob.iv, 'encrypt produces salt, iv and ciphertext');
  const decrypted = await RAF.crypto.decrypt(blob, 'correct horse');
  eq(decrypted.profile.firstName, 'Faizan', 'decrypt with the right passphrase returns the profile');
  let threw = false;
  try { await RAF.crypto.decrypt(blob, 'wrong pass'); } catch (e) { threw = true; }
  ok(threw, 'decrypt with the wrong passphrase throws (AES-GCM auth fails)');

  console.log('--- resume version store (pure list logic; IndexedDB is exercised in the browser) ---');
  ok(typeof RAF.store.list === 'function' && typeof RAF.store.save === 'function' && typeof RAF.store.remove === 'function',
    'the store exposes list/save/remove');
  ok(typeof RAF.store.get === 'function' && typeof RAF.store.listMeta === 'function',
    'the store exposes get/listMeta for the version picker');
  eq(RAF.store.DB_NAME, 'raf-resumes', 'the store uses a dedicated IndexedDB database');

  console.log('--- resume version picker (full local switch) ---');
  const bgSrc = fs.readFileSync(SRC('background.js'), 'utf8');
  ok(/importScripts\(chrome\.runtime\.getURL\('src\/shared\/store\.js'\)\)/.test(bgSrc),
    'the service worker imports the version store (IndexedDB access)');
  ok(/RA:LOAD_VERSION/.test(bgSrc), 'the service worker handles RA:LOAD_VERSION');
  ok(/resumeFile:\s*row\.file/.test(bgSrc), 'RA:LOAD_VERSION swaps the active resume file with the version\'s');
  ok(/listMeta/.test(bgSrc), 'readState returns version metadata for the panel');
  ok(/ver-select/.test(fs.readFileSync(SRC('content/panel.js'), 'utf8'))
    && /onLoadVersion/.test(fs.readFileSync(SRC('content/panel.js'), 'utf8')),
    'the renderer draws a version dropdown wired to onLoadVersion');
  ok(/RA:LOAD_VERSION/.test(fs.readFileSync(SRC('panel/review.js'), 'utf8')),
    'the side panel sends RA:LOAD_VERSION when a version is chosen');
  const optSrc = fs.readFileSync(SRC('options/options.js'), 'utf8');
  ok(/RAF\.store\.save\(\{[^}]*file/.test(optSrc), 'saving a version stores its resume file');
  ok(/resumeFile:\s*row\.file/.test(optSrc), 'loading a version in options swaps the active resume file');
  const bridgeVSrc = fs.readFileSync(SRC('content/bridge.js'), 'utf8');
  ok(/versions:\s*\(state && state\.versions\)/.test(bridgeVSrc), 'the bridge passes version metadata to the overlay');
  ok(/load-version/.test(bridgeVSrc), 'the bridge handles an overlay-initiated version switch');

  console.log('--- undo (snapshot prior value, one click reverts a bad fill) ---');
  const udom = new JSDOM('<!doctype html><html><body>'
    + '<label for="u">Alpha</label><input id="u" name="alpha" value="orig" />'
    + '<label for="s">Beta</label><select id="s" name="beta"><option value="a">A</option><option value="b">B</option></select>'
    + '</body></html>', { pretendToBeVisual: true });
  const ufields = RAF.detect.scan(udom.window.document);
  const uf = ufields.find((f) => f.id === 'u');
  const sf2 = ufields.find((f) => f.id === 's');
  eq(RAF.fill.fillField(uf, 'new value', {}), 'filled', 'undo: the text fill lands');
  eq(uf.el.value, 'new value', 'undo: the new value is in the box');
  eq(RAF.fill.fillField(sf2, 'B', {}), 'filled', 'undo: the select fill lands');
  eq(sf2.el.value, 'b', 'undo: the select moved to B');
  eq(RAF.fill.undoFp(uf.fp), true, 'undoFp reverts the field it was given');
  eq(uf.el.value, 'orig', 'undo: the text field is back to its prior value');
  eq(sf2.el.value, 'b', 'undoFp leaves other fields untouched');
  ok(RAF.fill.undoAll() >= 1, 'undoAll reverts the remaining fills');
  eq(sf2.el.value, 'a', 'undoAll: the select is back to its prior value');

  console.log('--- no network calls anywhere ---');
  const allFiles = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }))
      allFiles.push(e.isDirectory() ? path.join(dir, e.name) : path.join(dir, e.name));
  })(path.join(__dirname, '..', 'src'));
  // P0-4: the check covers ALL of src/, vendored lib included, and catches EventSource, dynamic
  // import(), injected script/img tags, new Worker( and any http(s):// literal — not just the four
  // primitives the old check knew about.
  const NET_PATTERNS = {
    'fetch(': /\bfetch\(/,
    'XMLHttpRequest': /XMLHttpRequest/,
    'sendBeacon': /navigator\.sendBeacon/,
    'new WebSocket(': /new WebSocket\(/,
    'EventSource': /EventSource/,
    'dynamic import()': /\bimport\s*\(/,
    'new Worker(': /new Worker\(/,
    'script tag': /<script[\s>]/i,
    'img tag': /<img[\s>]/i,
    'http(s):// literal': /https?:\/\//,
  };
  const violations = [];
  for (const f of allFiles.filter((x) => x.endsWith('.js'))) {
    const t = fs.readFileSync(f, 'utf8');
    for (const [name, re] of Object.entries(NET_PATTERNS))
      if (re.test(t)) violations.push(`${path.basename(f)}: ${name}`);
  }
  eq(violations.length, 0, `zero network primitives across src/ incl. vendored lib${violations.length ? ' - ' + violations.join(', ') : ''}`);
  // pdfjs audit (read-only): pinned strictly to local bundled assets, never a CDN.
  const parseSrc = fs.readFileSync(SRC('shared/parse.js'), 'utf8');
  ok(/isEvalSupported:\s*false/.test(parseSrc), 'pdf.js runs with isEvalSupported:false (no eval)');
  ok(/disableFontFace:\s*true/.test(parseSrc), 'pdf.js runs with disableFontFace:true (no @font-face from embedded fonts)');
  ok(/cMapUrl:\s*chrome\.runtime\.getURL/.test(parseSrc), 'pdf.js cMapUrl is extension-local, never a CDN');
  ok(/standardFontDataUrl:\s*chrome\.runtime\.getURL/.test(parseSrc), 'pdf.js standardFontDataUrl is extension-local');
  ok(/workerSrc\s*=\s*chrome\.runtime\.getURL/.test(parseSrc), 'pdf.js worker is the bundled local worker');

  console.log('--- five fixes: phone pairing, collapsed sections, address, multi-edu, DOB ---');

  // (1) Country-code-aware phone: a form with its own dial-code control gets the national number.
  const pcm = fixture('phone_code_mock.html');
  const pcmFields = RAF.detect.scan(pcm.window.document);
  const pcmProps = RAF.match.build(pcmFields, { ...p1, phone: '+91 98765 43210' }, {}, 'phone.example.com');
  const pcmPhone = pcmProps.find((p) => p.key === 'phone');
  const pcmCode = pcmProps.find((p) => p.key === 'phoneCountryCode');
  eq(pcmCode && pcmCode.key, 'phoneCountryCode', 'country code select -> phoneCountryCode');
  eq(pcmCode && pcmCode.value, '+91', 'the dial code is derived from the profile phone prefix');
  eq(pcmPhone && pcmPhone.value, '98765 43210', 'the phone input gets the national number only');
  // Without a code control the full international format stands (no regression).
  const noCode = RAF.match.build(fields, { ...p1, phone: '+91 98765 43210' }, {}, 'greenhouse.example.com');
  eq(noCode.find((p) => p.key === 'phone').value, '+91 98765 43210', 'a single-phone form keeps the full international format');

  // (2) Pre-collapsed sections are revealed before collection.
  const cm = fixture('collapsed_mock.html');
  const cd = cm.window.document;
  const revealed = RAF.detect.revealCollapsed(cd);
  eq(revealed, 2, 'revealCollapsed reveals the details and the accordion');
  eq(cd.getElementById('edu-details').open, true, 'a closed <details> holding fields is opened');
  eq(cd.getElementById('exp-toggle').getAttribute('aria-expanded'), 'true', 'an aria-expanded accordion is expanded');
  eq(cd.getElementById('exp-panel').hidden, false, 'the aria-controls panel is un-hidden');
  eq(cd.getElementById('loc-picker').getAttribute('aria-expanded'), 'false', 'a combobox is NOT force-opened');
  eq(cd.getElementById('hidden-box').style.display, 'none', 'a display:none container is left alone');
  const cm2 = fixture('collapsed_mock.html');
  const cmFields = RAF.detect.scan(cm2.window.document);
  ok(cmFields.some((f) => f.id === 'school'), 'a field inside <details> is detected after scan');
  ok(cmFields.some((f) => f.id === 'title'), 'a field inside the accordion panel is detected after scan');
  eq(cm2.window.document.getElementById('edu-details').open, true, 'scan() reveals the <details>');

  // (3) Resume address parsing.
  const pa = RAF.parse.resume(fs.readFileSync(FIX('resume_address.txt'), 'utf8'));
  eq(pa.addressLine1, '123 Main Street', 'a street-only line becomes addressLine1');
  eq(pa.city, 'San Francisco', 'the city line still parses');
  eq(pa.state, 'CA', 'the state still parses');
  eq(pa.postalCode, '94105', 'the postal code still parses');
  const pf = RAF.parse.resume('PRIYA SHARMA\n123 Main Street, San Francisco, CA 94105\npriya@example.com');
  eq(pf.addressLine1, '123 Main Street', 'a full one-line address yields the street');
  eq(pf.city, 'San Francisco', 'a full one-line address yields the city');
  eq(pf.state, 'CA', 'a full one-line address yields the state');
  const pn = RAF.parse.resume('PRIYA SHARMA\n5 Years of Experience\nSan Francisco, CA 94105\npriya@example.com');
  eq(pn.addressLine1, undefined, 'a years-of-experience line is not mistaken for a street');

  // (4) Multi-education: highest level ranks across all entries; cards map to education[i].
  const pm = RAF.parse.resume(fs.readFileSync(FIX('resume_multi_edu.txt'), 'utf8'));
  eq(pm.highestEducation, "Master's", 'highest education ranks across all entries, not just the first');
  eq(pm.school, 'Mumbai University', 'the flat school still takes the first entry');
  eq(pm.education.length, 2, 'both education entries are kept');
  const ecm = fixture('education_cards_mock.html');
  const ecmFields = RAF.detect.scan(ecm.window.document);
  const ecmProps = RAF.match.build(ecmFields, { education: [
    { school: 'Mumbai University', degree: 'Bachelor of Technology' },
    { school: 'Stanford University', degree: 'Master of Science' },
  ] }, {}, 'edu.example.com');
  const s0 = ecmProps.find((p) => p.field.id === 's0');
  const s1 = ecmProps.find((p) => p.field.id === 's1');
  eq(s0 && s0.key, 'school', 'card 0 school -> school');
  eq(s0 && s0.cardIndex, 0, 'card 0 is index 0');
  eq(s0 && s0.value, 'Mumbai University', 'card 0 school takes education[0]');
  eq(s1 && s1.cardIndex, 1, 'card 1 is index 1');
  eq(s1 && s1.value, 'Stanford University', 'card 1 school takes education[1]');

  // (5) Date of birth: parsed, normalized to YYYY-MM-DD, and filled into a native date input.
  eq(RAF.format.apply('15/07/1990', 'date:YYYY-MM-DD'), '1990-07-15', 'a day-first date normalizes to YYYY-MM-DD');
  eq(RAF.format.apply('July 15, 1990', 'date:YYYY-MM-DD'), '1990-07-15', 'a month-name date normalizes to YYYY-MM-DD');
  eq(RAF.format.apply('1990-07-15', 'date:YYYY-MM-DD'), '1990-07-15', 'YYYY-MM-DD is idempotent');
  const pdb = RAF.parse.resume('PRIYA SHARMA\nDate of birth: 15/07/1990\nSan Francisco, CA 94105\npriya@example.com');
  eq(pdb.dob, '15/07/1990', 'a DOB line is parsed from the resume');
  const dobFixture = fixture('greenhouse_mock.html');
  const dobDoc = dobFixture.window.document;
  const dobFields = RAF.detect.scan(dobDoc);
  const dobProps = RAF.match.build(dobFields, { ...p1, dob: '15/07/1990' }, {}, 'greenhouse.example.com', { eeoOptIn: true });
  const dobP = dobProps.find((p) => p.field.id === 'dob');
  eq(dobP && dobP.key, 'dob', 'date of birth -> dob');
  eq(dobP && dobP.value, '1990-07-15', 'the dob value is normalized to YYYY-MM-DD');
  eq(RAF.fill.fillField(dobP.field, dobP.value, { eeoOptIn: true, key: 'dob' }), 'filled', 'a native date input fills via applyText');
  eq(dobDoc.getElementById('dob').value, '1990-07-15', 'the dob value landed as YYYY-MM-DD');

  console.log('--- drift guard (architecture invariants) ---');
  // P0-3: the extension must never use chrome.debugger. The page realm is fed only approved
  // (fp, value) pairs through a nonce-guarded channel, never raw DOM control.
  const dbgFiles = allFiles.filter((x) => x.endsWith('.js') && /chrome\.debugger/.test(fs.readFileSync(x, 'utf8')));
  eq(dbgFiles.length, 0, `no chrome.debugger anywhere in src/${dbgFiles.length ? ' - ' + dbgFiles.map((x) => path.basename(x)).join(', ') : ''}`);
  // The MAIN world (main.js, fill.js, panel.js) never touches chrome.storage and never sees the
  // profile: it executes only approved (fp, value) pairs. A leak here would break the isolation
  // that keeps the profile out of the page realm.
  const MAIN_FILES = ['content/main.js', 'content/fill.js', 'content/panel.js'];
  const storageLeaks = MAIN_FILES.filter((f) => /chrome\.storage/.test(fs.readFileSync(SRC(f), 'utf8')));
  eq(storageLeaks.length, 0, `MAIN-world modules never touch chrome.storage${storageLeaks.length ? ' - ' + storageLeaks.join(', ') : ''}`);
  const profileLeaks = MAIN_FILES.filter((f) => /\.profile\b|\bstate\.profile\b/.test(fs.readFileSync(SRC(f), 'utf8')));
  eq(profileLeaks.length, 0, `MAIN-world modules never reference the profile${profileLeaks.length ? ' - ' + profileLeaks.join(', ') : ''}`);
  // Single renderer: the side panel and the overlay fallback both render through NS.panel.render,
  // defined once in content/panel.js, so the two UIs can never drift apart.
  ok(/panel\.render\(/.test(fs.readFileSync(SRC('panel/review.js'), 'utf8')), 'the side panel renders via NS.panel.render');
  ok(/panel\.render\(/.test(fs.readFileSync(SRC('content/main.js'), 'utf8')), 'the overlay fallback renders via NS.panel.render');
  ok(/NS\.panel\s*=/.test(fs.readFileSync(SRC('content/panel.js'), 'utf8')), 'content/panel.js defines the single NS.panel renderer');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.log('CRASH', (e && e.stack) || e); process.exit(1); });


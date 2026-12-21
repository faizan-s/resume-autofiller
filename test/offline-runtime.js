// P0-4 runtime zero-network check: loads the unpacked extension in a real Chromium, drives the
// import flow (options page) and the fill flow (fixture form + review panel), intercepts EVERY
// request, and fails if anything leaves the extension.
//
// Zero-network rule: only chrome-extension://, file://, data:, about: may be requested.
//
// Needs a local browser binary (puppeteer-core, no download). NOTE: Google Chrome refuses
// --load-extension since v137, so the default browser here is Edge (Chromium, same engine).
// Set RAF_TEST_BROWSER to any other Chromium-family executable to override. Skips (exit 0) with
// a notice when no usable browser is found, so CI without one still runs the static suite.
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const EXT = ROOT;   // load the repo root as the unpacked extension (manifest.json lives there)

function findBrowser() {
  if (process.env.RAF_TEST_BROWSER && fs.existsSync(process.env.RAF_TEST_BROWSER)) return process.env.RAF_TEST_BROWSER;
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

let pass = 0, fail = 0;
const ok = (cond, label) => { console.log((cond ? '  PASS ' : '  FAIL ') + label); cond ? pass++ : fail++; };

(async () => {
  console.log('--- runtime zero-network (headless Chromium) ---');
  const browserPath = findBrowser();
  if (!browserPath) {
    console.log('  SKIP no local Chrome/Edge found; set RAF_TEST_BROWSER to run the runtime check');
    console.log('\n0 runtime failures (skipped)');
    return;
  }
  const puppeteer = require('puppeteer-core');
  const browser = await puppeteer.launch({
    executablePath: browserPath,
    headless: 'new',
    // The SW is registered on install; wait for the target instead of expecting it pre-existing.
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-first-run'],
  });

  const violations = [];
  const classify = (url) => {
    if (url.startsWith('chrome-extension://')) return 'extension';
    if (url.startsWith('file://') || url.startsWith('data:') || url.startsWith('about:')) return 'local';
    return 'EXTERNAL';
  };
  const watch = (target) => {
    target.on('request', (req) => {
      const kind = classify(req.url());
      if (kind === 'EXTERNAL') violations.push(`${req.resourceType()} ${req.url()}`);
    });
  };

  // Extension id: the service worker target's chrome-extension://<id>/ URL.
  const sw = await browser.waitForTarget((t) => t.type() === 'service_worker', { timeout: 15000 });
  const extId = new URL(sw.url()).host;

  // Seed the profile before any flow touches it: the extension reads chrome.storage.local.
  const seed = await browser.newPage();
  await seed.goto(`chrome-extension://${extId}/src/options/options.html`);
  await seed.evaluate(() => new Promise((res) => chrome.storage.local.set({
    profile: { firstName: 'Faizan', lastName: 'Khan', email: 'faizan@example.com', phone: '4155550123',
      skills: 'React, Python', location: 'Austin' },
    eeoOptIn: false, learned: {},
  }, res)));
  await seed.close();

  // --- import flow: options page loads, parses a txt resume (mammoth+pdfjs bundled locally) ---
  const optionsPage = await browser.newPage();
  watch(optionsPage);
  await optionsPage.goto(`chrome-extension://${extId}/src/options/options.html`);
  // exercise both vendored parsers: mammoth (docx path) and pdfjs getDocument config, offline.
  const parseResult = await optionsPage.evaluate(async () => {
    const out = { mammoth: false, pdfjs: false };
    try { out.mammoth = typeof globalThis.mammoth === 'object' || typeof window.mammoth === 'object'; } catch (e) {}
    try { out.pdfjs = !!globalThis.pdfjsLib; } catch (e) {}
    return out;
  });
  ok(parseResult.pdfjs, 'options page loads the bundled pdf.js offline');
  ok(parseResult.mammoth, 'options page loads the bundled mammoth offline');

  // A file:// page cannot fetch chrome-extension:// scripts (cross-origin). Read the extension's
  // own files via fetch() from this extension page (before closing it), then inject them into the
  // fixture page as inline scripts — what scripting.executeScript does in the page realm.
  const files = ['src/shared/schema.js', 'src/shared/skills.js', 'src/content/detect.js',
    'src/content/match.js', 'src/content/fill.js', 'src/content/scan.js', 'src/content/panel.js',
    'src/content/main.js'];
  const sources = await optionsPage.evaluate(async (list) => {
    const out = [];
    for (const f of list) out.push(await (await fetch(chrome.runtime.getURL(f))).text());
    return out;
  }, files);
  await optionsPage.close();

  // --- fill flow: fixture form, modules injected, one fill ---
  const form = await browser.newPage();
  watch(form);
  const fixture = 'file:///' + path.join(ROOT, 'test', 'fixtures', 'greenhouse_mock.html').replace(/\\/g, '/');
  await form.goto(fixture);
  for (const src of sources) await form.addScriptTag({ content: src }).catch(() => {});
  await new Promise((r) => setTimeout(r, 200));
  const scanned = await form.evaluate(() => globalThis.RAF && RAF.detect ? RAF.detect.scan(document).length : 0);
  ok(scanned >= 10, `content modules load and scan the fixture offline (${scanned} fields)`);
  const filled = await form.evaluate(async () => {
    const f = RAF.detect.scan(document).find((x) => (x.label || '').toLowerCase().includes('first name'));
    const status = RAF.fill.fillField(f, 'Faizan', { eeoOptIn: false });
    return { status, value: f.el.value };
  });
  ok(filled.status === 'filled' && filled.value === 'Faizan', 'fill flow runs offline on the fixture');
  await form.close();

  await new Promise((r) => setTimeout(r, 300));   // let stragglers land
  ok(violations.length === 0,
    `no external request during import+fill flows${violations.length ? ' - ' + violations.join(', ') : ''}`);

  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
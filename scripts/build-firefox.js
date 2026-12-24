// Builds a Firefox MV2 bundle into dist-firefox/ from the MV3 manifest + src/. The extension is
// local-only and zero-network; this only re-shapes the manifest for Firefox MV2 (browser_action,
// background.scripts, string CSP, gecko id) and copies the sources verbatim. No code is transformed:
// background.js already resolves chrome.action || chrome.browserAction and falls back to the overlay
// when chrome.sidePanel is unavailable.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'dist-firefox');

// Pure MV3 -> MV2 manifest transform, exported so the test suite can validate it without writing.
function buildManifest(manifest) {
  // MV2 has no separate host_permissions key; host patterns live in permissions. sidePanel is
  // Chrome-only, so it is dropped (Firefox uses the overlay fallback instead).
  const permissions = (manifest.permissions || []).filter((p) => p !== 'sidePanel')
    .concat(manifest.host_permissions || []);
  return {
    manifest_version: 2,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    permissions,
    optional_permissions: manifest.optional_permissions,
    background: { scripts: ['src/background.js'] },
    browser_action: manifest.action,
    options_ui: manifest.options_ui,
    // MV2 CSP is a single string, not the MV3 { extension_pages } object.
    content_security_policy: (manifest.content_security_policy && manifest.content_security_policy.extension_pages)
      || "script-src 'self'; object-src 'self'",
    browser_specific_settings: { gecko: { id: 'resume-autofiller@local' } },
  };
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function build() {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const mv2 = buildManifest(manifest);
  // dist-firefox is purely generated output, so it is safe to clean before writing.
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(mv2, null, 2) + '\n');
  copyDir(path.join(ROOT, 'src'), path.join(OUT, 'src'));
  console.log(`Firefox MV2 bundle written to ${OUT}`);
}

if (require.main === module) build();
module.exports = { buildManifest, build };
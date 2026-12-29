# Resume Autofiller

A Chrome/Edge extension (Manifest V3) that fills job application forms from your resume — with a review step before anything lands on the page. Import your resume once, open the panel on any application page, and it scans the form, proposes a value for every field it recognizes, and only fills what you approve.

**Everything stays local.** The extension makes zero network calls (the test suite asserts this on every run); your profile, resume bytes, and learned mappings live in `chrome.storage.local`.

## How it works

1. **Import** — the options page parses a PDF, DOCX, or text/Markdown resume into a structured profile (name, contact info, education, experience, links, address, skills). You can hand-edit any field before saving.
2. **Scan** — on an application page the extension detects form fields: labels, `label[for]`, wrapped labels, `aria-label`/`aria-labelledby`, fieldset legends, autocomplete attributes, and hidden inputs (which are skipped).
3. **Match** — each detected field is mapped to a key in the field ontology (`src/shared/schema.js`: `firstName`, `email`, `resumeFile`, `workAuthorization`, …) using fuzzy label matching, with per-host learned overrides that win over the ontology once you correct a mistake. Each schema key carries a `format` hint, so the proposed value is normalized to the shape the field expects (phone → `(415) 555-0123`, graduation year → `2016`, salary → a plain annual number); the normalizers are idempotent, so a value already in the right shape is never mangled.
4. **Review, then Fill** — the **side panel** lists every proposal with its value and status. Press **Fill** and it writes each value using native input setters (so React's change tracking fires), then verifies what landed. Unfilled/unmatched fields report `needs-manual` instead of faking success.

## Architecture (v1.1)

The extension deliberately splits work across worlds so the page can never see your data or tamper with the review UI:

- **ISOLATED world** (`bridge.js`, plus `detect`/`match`/`scan`/`schema`) is the brain: it owns profile state, runs the scan and matching, watches for SPA route changes, and makes every `chrome.*` call. The **full profile never crosses into the page realm.**
- **Side panel** (`src/panel/review.html`) is the primary review UI: an extension page, so it survives SPA route changes, cannot be styled over, inspected, or removed by the page, and never collides with page keyboard shortcuts. It talks to the content script through the service worker (`chrome.runtime` messaging, routed by tab id).
- **MAIN world** (`main.js`) is a minimal executor: it applies approved values (native setters, `DataTransfer` file attach, drop-zone dispatch) and renders the Shadow-DOM overlay **only as a fallback** when `chrome.sidePanel` is unavailable (e.g. Firefox builds using `sidebarAction`). On Fill it receives **only the approved `(fieldId, value)` pairs** — never the profile — and returns per-field statuses only.
- **Message nonce**: every ISOLATED↔MAIN `postMessage` carries a per-injection `crypto.randomUUID()` nonce, generated in the ISOLATED world and kept out of page-reachable globals. MAIN posts `ready` on load, the bridge answers the handshake once, and any message whose nonce does not match is dropped (`event.source === window` is verified too). This blocks forged/replayed/blind messages from other extensions or page scripts — the documented limit is that a page script sniffing the one-time handshake can learn the nonce, so the nonce hardens the channel rather than making it airtight.
- **Sensitive-field blocklist** (see below) and pdf.js are pinned strictly to bundled, extension-local assets.

## Skills adder

Many ATS skill questions are pickers, not text boxes: a typeahead box where you type one skill, pick the dropdown option, the box clears, and you repeat for the next skill. A single blob of text in the Skills field will not fill those widgets, so the profile stores skills as **one skill per chip** and the fill routine replays that exact dance.

- **Options page → Skills adder** — "Add all skills from the resume" pulls every skill out of the imported text (from the skills sections *and* from bullets: a "Kubernetes-based deploy pipeline" counts as Kubernetes), canonicalizes short forms (`node.js` → Node.js, `postgres` → PostgreSQL, `k8s` → Kubernetes, `CI/CD`), and drops filler words ("Familiar with Terraform" becomes Terraform). Type a single skill in the search box and press Enter, or pick from the filtered list; paste a comma-separated list (`react, python, java`) and Enter adds them all as separate chips. The dictionary is bundled in `src/shared/skills.js`, so the picker works offline.
- **In the panel** — the Skills row is the same widget: chips plus a search box that suggests matching skills one at a time, excluding what is already added.
- **On Fill** — for a skill picker the fill types one skill, clicks the option the widget renders, clears the box, and moves to the next skill; for a `select[multiple]` skill question it picks each matching option. A skill the site does not offer is counted, not faked: the row shows `needs-verify` with a `3/4 skills` badge, so a partial fill is visible. A typed word in a box that never committed is reported `needs-manual`.

## More from the options page

Beyond the profile and skills, the options page carries four local-only helpers (sections 5–9):

- **Custom question bank** — save answers to the questions ATS forms keep asking (sponsorship, visa, relocation, start date, salary…). The review panel matches a field's label/name against your saved questions (keyword overlap, not exact text) and offers a **use saved answer** button on a match, so a repeated question is one click. Matching is conservative: an ambiguous or unrelated field gets no suggestion.
- **Application log** — record each application (company, role, URL) with a status (`applied`, `interview`, `offer`, `rejected`, `withdrawn`) so you can track progress and avoid double-applying. Stored in `chrome.storage.local` under `applications`; nothing is sent anywhere.
- **Resume versions** — keep several parsed resumes (e.g. a general and a backend-tailored one) and switch between them. Stored in IndexedDB (`raf-resumes`) rather than `chrome.storage.local`, because resume text plus profile can exceed the storage quota and versions are a list with per-item delete.
- **Encrypted backup** — export your profile, learned mappings, question bank, and application log as one **AES-GCM** encrypted file (PBKDF2, 200k iterations, per-export salt and IV), unlocked by a passphrase you choose. Restore it on another machine. The file is saved by you and never leaves your control — it is a local file, not a network call, so the zero-network invariant holds.
- **Danger zone** — wipe all local data (profile, resume file, learned mappings, question bank, application log) in one click.

## Technical highlights

- **Framework-safe filling:** values are written with native input setters, so React's change tracking fires, and each fill is verified afterwards. Fields that didn't take are reported as needs-manual, never as success.
- **Isolated review panel:** the panel is a Shadow DOM component, kept apart from the host page.
- **Split worlds:** only the ISOLATED-world bridge touches chrome.* APIs. The MAIN-world entry handles the page.
- **Detection beyond labels:** it covers label[for], wrapped labels, aria-label and aria-labelledby, fieldset legends, open shadow roots and table-cell layouts, and it works on any ATS because detection is structure-based, not host-based.
- **Learned corrections:** a mapping you correct is stored per host and wins over the default ontology next time.
- **Tested without a framework:** a jsdom suite runs with npm test, and a separate browser page covers the DataTransfer file-attach path that jsdom can't run.

## Installation

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this project's root folder (the one containing `manifest.json`).
4. Pin **Resume Autofill** to the toolbar for quick access.

## Usage

1. **Import your resume** — click the extension icon → *Import resume, edit profile*, choose a PDF/DOCX/txt/md file, check the parsed profile, and save.
2. **Go to an application page** — any job posting or application form (Greenhouse, Lever, Ashby, Workday, iCIMS, Taleo, Jobvite, SmartRecruiters, Zoho, BambooHR, Recruitee, or any other ATS — detection is label/structure-based, not host-based).
3. **Open the panel** — click the extension icon, then **Open panel on this page** (or just click the toolbar icon). The review UI opens in Chrome's **side panel** by default; if the browser has no side-panel API, an injected overlay panel is used instead. If the form lives in a cross-origin iframe the extension can't reach yet, it will offer a *Grant access* button; that permission is requested only then, and only for the ATS domains it needs.
4. **Review and Fill** — check the proposed values in the panel (edit them or mark a field *skip*), then press **Fill**. The badge shows `✓` on success, `!` if any frame was unreachable.

Notes:

- **EEO / demographic fields (gender, race, …) are detected but blocked by default** — they show as *blocked* in the panel and are never filled. Enable *Fill EEO / demographic fields* in the popup only if you want them filled from your profile.
- **Sensitive fields are hard-blocked and never learned** — passwords, OTP/2FA (`autocomplete="one-time-code"`, names/labels matching `otp`/`code`/`2fa`/`pin`), payment/card fields (`cc-number`, `cc-exp`, `cc-csc`, `card-number`, cvv, IBAN, …), national IDs (SSN, social security, Aadhaar, PAN, passport, national/tax id, ITIN/EIN), and CSS-hidden honeypots (`opacity:0`, `display:none`, offscreen positioning, `aria-hidden`, `tabindex="-1"` on otherwise-visible inputs, `honeypot`/`trap`/`anti-bot`/`do_not_fill` names). The blocklist runs **before matching and before the learn phase**: blocked fields are never proposed for filling and no learned answer is ever stored for them, even after a manual remap. Blocked fields log a console warning with the reason so the list can be tuned.
- **Skill gap vs the job description** — the panel shows which skills the job description asks for that your resume does not list (and which it already covers). The job description is read from the page's `ld+json` `JobPosting` block (or the main article) in the ISOLATED world and pushed to the panel as plain text; the skill dictionary lives in the panel, so the diff never mixes page content with profile data. Zero network, zero storage.
- **File uploads and drop zones** get your stored resume attached via `DataTransfer` in the page realm — the only part of the extension that can't run in jsdom, so it's proven separately in `test/spike-browser.html` (see Development).
- **Learned mappings** — if the extension mis-guesses a field, pick the correct key from the panel's dropdown; that correction is stored **per company** (the first subdomain on Workday, the first path segment on Greenhouse/Lever/Ashby) and wins on the next visit, so one employer's correction never leaks to another's on a shared ATS board. Older host-level entries still apply as a fallback. Manage or clear them from the options page.

## Supported field types

Text inputs, textareas, selects, radio groups (collapsed to one proposal via their legend), checkboxes, file inputs, drag-and-drop upload zones (no `input[type=file]` required), and comboboxes (type the value, then click the single matching option and verify it landed — an ambiguous or absent match leaves the typed value). Detection pierces open shadow roots and handles the table-cell layouts some ATS render.

## Project structure

```
manifest.json            MV3 manifest: action popup, side panel, options page, service worker
src/
  background.js          Service worker: message router, storage, per-frame injection, side-panel routing
  lib/                   Vendored parsers: pdfjs + mammoth (DOCX) — audited, never modified
  options/               Resume import, profile editing, learned-mapping management
  popup/                 Panel launch, EEO opt-in, optional-permission grant
  panel/
    review.html/js       Side panel (primary review UI): extension page, talks to the bridge
  shared/
    schema.js            Field ontology (the canonical keys everything maps to, each with a format hint)
    format.js            Value normalizers (phone, date, location, compensation) — idempotent, schema-driven
    jd.js                Job-description extraction (ld+json JobPosting / article) + skill-gap diff
    parse.js             Resume text -> profile (names, contact, education, experience)
    skills.js            Skill dictionary, resume skill extraction, and the add-a-skill widget
    qa.js                Custom question bank: normalize + conservative field matching (panel suggestions)
    applog.js            Application log: add/setStatus/remove/counts over a status list
    crypto.js            AES-GCM + PBKDF2 backup encryption/decryption (WebCrypto, local file only)
    store.js             Resume version store (IndexedDB `raf-resumes`): list/save/remove
  content/
    bridge.js            ISOLATED-world brain: state, scan/match orchestration, SPA watch, nonce
    detect.js            DOM -> field descriptors (labels, kinds, shadow roots, honeypot hints)
    match.js             Field descriptors x profile -> proposals, with the sensitive-field blocklist
    fill.js              Value writers per field kind, with post-fill verification
    scan.js              MutationObserver re-scan for SPA step changes
    panel.js             Shadow-DOM review panel renderer (overlay fallback + side-panel bare mode)
    main.js              MAIN-world executor: approved (fp, value) fills + overlay fallback only
test/
  run.js                 jsdom suite (no framework): parser, detect, match, fill, panel, wiring, zero-network
  offline-runtime.js     Headless-Chromium check: blocks ALL external requests during import+fill flows
  e2e-browser.js         Real-browser end-to-end: import -> panel -> fill -> verify, cross-origin iframe
  fixtures/              Mock ATS pages + sample resumes
  spike-browser.html     Real-Chrome check for the DataTransfer file-attach path
```

## Development

```powershell
npm install     # dev dependencies: jsdom, puppeteer-core
npm test        # static suite (jsdom) + runtime zero-network check (headless Edge) + end-to-end check
npm run test:static    # just the jsdom suite
npm run test:offline   # just the headless-browser runtime check
npm run test:e2e       # just the end-to-end browser check
```

The suite covers the parser, detector, matcher (including the sensitive-field/honeypot blocklist), fillers, the skills adder, the panel, realm-split wiring, the message nonce, and asserts there are **no network primitives anywhere in `src/`** — fetch, XMLHttpRequest, sendBeacon, WebSocket, EventSource, dynamic `import()`, `new Worker(`, injected script/img tags, and any `http(s)://` literal. `test/offline-runtime.js` then loads the unpacked extension in a real headless browser, intercepts **every** request during both the import flow (options page + vendored parsers) and the fill flow (fixture form), and fails if anything non-`chrome-extension://`/`file://`/`data:` occurs. Note: Google Chrome refuses `--load-extension` since v137, so the runtime test defaults to **Edge**; set `RAF_TEST_BROWSER` to override. It skips gracefully when no browser is present. To check the file-attach path manually, load the unpacked extension and open `test/spike-browser.html`.

pdf.js is configured strictly for local bundled assets: `isEvalSupported:false`, `disableFontFace:true`, `cMapUrl`/`standardFontDataUrl` pointing at `chrome.runtime.getURL('src/lib/...')`, and the bundled local worker — no CDN, no eval, no remote font fetches. (`cmaps/` and `standard_fonts/` are not vendored yet; CJK-encoded PDFs may fail text extraction — vendor those folders into `src/lib/` if that matters.)

## Privacy

No telemetry, no tracking, no outbound requests — the codebase contains no network primitives (see Development), a static test enforces that on every run, and a runtime test proves the loaded extension makes zero external requests in a real browser. Your profile, resume bytes, and learned mappings live in `chrome.storage.local` and never leave your machine except through the form you are filling; the page realm never receives them.

// Review panel: a Shadow-DOM overlay. Nothing fills until Fill is pressed, the form is never
// submitted, and EEO/demographic rows report "blocked" unless the user opted in.
(() => {
  const NS = (globalThis.RAF ??= {});

  const CSS = `
    :host { all: initial; }
    .panel { position: fixed; top: 16px; right: 16px; width: 400px; max-height: 88vh; overflow: auto;
      background: #fff; color: #222; font: 13px/1.45 system-ui, sans-serif; border: 1px solid #bbb;
      border-radius: 10px; box-shadow: 0 10px 30px rgba(0,0,0,.25); z-index: 2147483647; }
    .hd { display: flex; gap: 8px; align-items: center; padding: 10px 12px; border-bottom: 1px solid #ddd; background: #f7f7f7; }
    .hd b { flex: 1; }
    .note { padding: 8px 12px; color: #555; font-size: 12px; }
    .grp { padding: 8px 12px 2px; font-weight: 700; background: #fafafa; border-bottom: 1px solid #eee; }
    .row { display: grid; grid-template-columns: 1fr 110px 150px 110px; gap: 6px; padding: 6px 12px;
      border-bottom: 1px solid #eee; align-items: center; }
    .row .lab { color: #444; }
    .badge { font-size: 11px; color: #777; }
    .val, .map { border: 1px solid #ccc; border-radius: 4px; padding: 3px; width: 100%; font: 12px system-ui; }
    .stcell { display: flex; flex-direction: column; gap: 2px; }
    .qa-use { border: 1px solid #2e7d32; background: #eaffea; color: #2e7d32; border-radius: 4px;
      padding: 2px 6px; cursor: pointer; font: 11px system-ui; }
    .skillbox { width: 100%; position: relative; }
    .raf-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 4px; }
    .raf-chip { display: inline-flex; align-items: center; gap: 3px; background: #eef2ff; border: 1px solid #cbd5e1;
      border-radius: 10px; padding: 1px 4px; font-size: 12px; }
    .raf-x { border: 0; background: none; cursor: pointer; color: #555; font-size: 12px; line-height: 1; padding: 0 2px; }
    .raf-tag-input { border: 1px solid #ccc; border-radius: 4px; padding: 3px; width: 100%; font: 12px system-ui; }
    .raf-suggest { display: flex; flex-direction: column; gap: 2px; margin-top: 4px; border: 1px solid #ccc;
      border-radius: 6px; padding: 4px; background: #fff; }
    .raf-suggest[hidden] { display: none; }   // display:flex overrides the UA [hidden] rule, so say it outright
    .raf-suggest button { text-align: left; border: 1px solid #ddd; background: #f7f7f7; border-radius: 4px;
      padding: 3px 6px; cursor: pointer; font: 12px system-ui; }
    .row[data-status=filled] { background: #eaffea; }
    .row[data-status=needs-verify] { background: #eaf6ff; }
    .row[data-status=needs-manual] { background: #fff6d6; }
    .row[data-status=blocked] { background: #ffe9d6; }
    .row[data-status=skip], .row[data-status=unmatched] { opacity: .55; }
    .ft { display: flex; gap: 10px; align-items: center; padding: 10px 12px; background: #f7f7f7; }
    .ft button { padding: 6px 10px; border: 1px solid #999; background: #eee; border-radius: 6px; cursor: pointer; }
    .ft .go { background: #2e7d32; color: #fff; border-color: #2e7d32; }
    .ft .left { flex: 1; }
    .ft .undo { background: #fff; }
    .cards { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 12px; border-top: 1px solid #eee; background: #fcfcfc; }
    .cards button { padding: 5px 9px; border: 1px solid #2e7d32; background: #eaffea; color: #2e7d32;
      border-radius: 6px; cursor: pointer; font: 12px system-ui; }
    .verpicker { display: flex; gap: 8px; align-items: center; padding: 8px 12px; border-bottom: 1px solid #eee; background: #fcfcfc; }
    .verpicker .ver-select { flex: 1; border: 1px solid #ccc; border-radius: 4px; padding: 3px; font: 12px system-ui; }
  `;

  const HOST = 'raf-panel-host';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function mount(doc, bare) {
    let host = doc.getElementById(HOST);
    if (!host) {
      host = doc.createElement('div');
      host.id = HOST;
      (doc.body || doc.documentElement).appendChild(host);
    }
    const root = host.shadowRoot || host.attachShadow({ mode: 'open' });
    if (!root.querySelector('style')) {
      const st = root.ownerDocument.createElement('style');
      st.textContent = CSS;
      root.appendChild(st);
    }
    // bare = rendered inside our own extension page (side panel), not over a web page: no fixed
    // overlay chrome, fill the column instead.
    if (bare && !root.querySelector('.bare-style')) {
      const st = root.ownerDocument.createElement('style');
      st.className = 'bare-style';
      st.textContent = '.panel { position: static; top: auto; right: auto; width: auto; '
        + 'max-height: none; box-shadow: none; border: none; border-radius: 0; }';
      root.appendChild(st);
    }
    let panel = root.querySelector('.panel');
    if (!panel) {
      panel = root.ownerDocument.createElement('div');
      panel.className = 'panel';
      root.appendChild(panel);
    }
    return panel;
  }

  function unmount(doc) {
    const host = doc.getElementById(HOST);
    if (host) host.remove();
  }

  function summary(rows) {
    const c = {};
    for (const p of rows) c[p.status] = (c[p.status] || 0) + 1;
    return Object.keys(c).map((k) => `${c[k]} ${k}`).join(', ');
  }

  // The skills field is a list of single skills, so its row gets the adder widget: chips plus a search
  // box that picks one skill at a time from the bundled dictionary (and accepts typed free skills).
  const skillsRow = (p) => p.key === 'skills' && !!NS.skills && p.field.kind !== 'file';
  const countText = (p) => (p.want > 1 && p.added != null ? `${p.added}/${p.want} skills` : '');

  // A saved answer from the custom question bank, when one matches this field's label/name.
  const qaSuggestion = (p) => {
    if (!NS.qa || !p || p.status === 'filled') return null;
    const bank = (p.__qaBank) || [];
    return NS.qa.matchFor(p.field, bank);
  };

  const setStatus = (panel, p) => {
    const row = panel.querySelector(`.row[data-fp="${p.field.fp}"]`);
    if (!row) return;
    row.dataset.status = p.status;
    const st = row.querySelector('.st');
    if (st) st.textContent = p.status;
    const c = row.querySelector('.count');
    if (c) c.textContent = countText(p);
  };

  function render(doc, proposals, handlers) {
    const panel = mount(doc, !!handlers.bare);
    panel.__bare = !!handlers.bare;
    panel.__proposals = proposals;
    panel.__handlers = handlers;
    const keyList = (handlers.keys || NS.schema.fields).filter((k) => k.kind !== 'file');

    const byGroup = new Map();
    for (const p of proposals) {
      if (!byGroup.has(p.group)) byGroup.set(p.group, []);
      byGroup.get(p.group).push(p);
    }

    const html = [
      '<div class="hd"><b>Review before filling</b><span class="badge">' + proposals.length
        + ' fields</span><button class="x">Close</button></div>',
      '<div class="note">Nothing fills until you press Fill. Your application is never submitted. '
        + 'EEO / demographic fields are skipped unless you opted in. Skills rows add skills one at a '
        + 'time; Fill types them into the site one by one.</div>',
    ];
    // Version picker: switch the active resume when several versions are saved. Metadata only
    // ({id, name, hasFile}); no resume text or file bytes ever reach this UI.
    const versions = handlers.versions || [];
    if (versions.length && handlers.onLoadVersion) {
      html.push('<div class="verpicker"><span class="badge">Resume version</span>'
        + '<select class="ver-select"><option value="">— switch resume —</option>'
        + versions.map((v) => `<option value="${v.id}">${esc(v.name)}${v.hasFile ? ' (file)' : ''}</option>`).join('')
        + '</select></div>');
    }
    for (const [group, rows] of byGroup) {
      html.push('<div class="grp">' + esc(group) + '</div>');
      for (const p of rows) {
        const opts = ['<option value="">— skip —</option>'].concat(keyList.map(
          (k) => `<option value="${k.key}"${k.key === p.key ? ' selected' : ''}>${esc(k.label)}</option>`));
        const cell = skillsRow(p)
          ? '<div class="cell skillbox" data-k="value"></div>'
          : '<input class="val" data-k="value" value="' + esc(p.value) + '" placeholder="(empty)" />';
        const qa = qaSuggestion(p);
        const qaBtn = qa
          ? '<button class="qa-use" data-fp="' + p.field.fp + '" title="' + esc(qa.question) + '">use saved answer</button>'
          : '';
        html.push(
          `<div class="row" data-fp="${p.field.fp}" data-status="${p.status}">`
          + '<div class="lab">' + esc(p.field.label) + (p.field.required ? ' *' : '')
          + (p.cardIndex >= 0 ? `<span class="badge">card ${p.cardIndex + 1}</span>` : '')
          + '<div class="badge">' + p.confidence + ' · ' + p.field.kind + '</div></div>'
          + cell
          + '<select class="map" data-k="key">' + opts.join('') + '</select>'
          + '<div class="stcell"><span class="badge st">' + p.status + '</span>'
          + '<span class="badge count">' + countText(p) + '</span>' + qaBtn + '</div></div>');
      }
    }
    // Per-card fill: a repeated job/education card gets its own button, so the reviewer fills one
    // card at a time instead of the global Fill sweeping every card at once.
    const cardIdxs = [...new Set(proposals.map((p) => p.cardIndex)
      .filter((i) => typeof i === 'number' && i >= 0))].sort((a, b) => a - b);
    const cardLabel = (ci) => {
      const groups = proposals.filter((p) => p.cardIndex === ci).map((p) => p.group);
      if (groups.length && groups.every((g) => g === 'Work')) return `Fill experience #${ci + 1}`;
      if (groups.length && groups.every((g) => g === 'Education')) return `Fill education #${ci + 1}`;
      return `Fill card #${ci + 1}`;
    };
    if (cardIdxs.length) {
      html.push('<div class="cards">' + cardIdxs.map((ci) =>
        `<button class="card-fill" data-card="${ci}">${esc(cardLabel(ci))}</button>`).join('') + '</div>');
    }
    html.push('<div class="ft"><button class="go">Fill</button><button class="undo">Undo fill</button>'
      + '<span class="badge left">' + summary(proposals) + '</span></div>');
    panel.innerHTML = html.join('');

    for (const p of proposals) {
      if (!skillsRow(p)) continue;
      const cell = panel.querySelector(`.row[data-fp="${p.field.fp}"] .skillbox`);
      p.skills = NS.skills.mount(cell, p.value, (tags) => {
        p.value = NS.skills.join(tags);
        if (p.value && (p.status === 'missing' || p.status === 'unmatched')) p.status = 'ready';
        setStatus(panel, p);
      });
    }

    if (!panel.__wired) { wire(panel, doc); panel.__wired = true; }
    return panel;
  }

  // Listeners live on the panel element, so they survive every re-render; they read the current
  // proposals/handlers off the panel instead of closing over one render's copies.
  function wire(panel, doc) {
    const find = (fp) => (panel.__proposals || []).find((p) => p.field.fp === fp);

    panel.addEventListener('change', (e) => {
      const h = panel.__handlers;
      if (e.target.classList.contains('ver-select')) {
        const id = Number(e.target.value);
        if (id && h.onLoadVersion) h.onLoadVersion(id);
        return;
      }
      const row = e.target.closest('.row');
      const p = row && find(row.dataset.fp);
      if (!p) return;
      if (e.target.dataset.k === 'key') {
        p.key = e.target.value;
        p.status = e.target.value ? 'ready' : 'skip';
        if (h.value) p.value = h.value(p);
        h.onKey(p, e.target.value);
        // rebuild the row: remapping to skills swaps the text input for the adder widget
        render(doc, panel.__proposals, h);
      } else if (e.target.dataset.k === 'value') {
        p.value = e.target.value;
        h.onValue(p, e.target.value);
      }
    });

    panel.addEventListener('click', async (e) => {
      const h = panel.__handlers;
      const btn = e.target;   // jsdom nulls e.target once dispatch ends; an await below would see null
      if (btn.classList.contains('x')) {
        if (panel.__bare) {
          // Side panel: there is nothing to unmount — tell the user how to reopen it.
          panel.innerHTML = '<div class="note">Review closed. Reopen it from the toolbar popup.</div>';
        } else {
          unmount(doc);
        }
        return;
      }
      const fillRows = async (list) => {
        for (const p of list) {
          p.status = await h.onFill(p);   // fillField returns a Promise for comboboxes
          setStatus(panel, p);
        }
        const left = panel.querySelector('.left');
        if (left) left.textContent = summary(panel.__proposals);
      };
      if (btn.classList.contains('qa-use')) {
        const p = find(btn.dataset.fp);
        const qa = p && qaSuggestion(p);
        if (p && qa) {
          p.value = qa.answer;
          if (p.status === 'missing' || p.status === 'unmatched') p.status = 'ready';
          if (h.onValue) h.onValue(p, qa.answer);
          render(doc, panel.__proposals, h);
        }
        return;
      }
      if (btn.classList.contains('go')) {
        btn.disabled = true;
        await fillRows(panel.__proposals.filter((x) => x.status === 'ready'));
        btn.disabled = false;
      } else if (btn.classList.contains('card-fill')) {
        const ci = Number(btn.dataset.card);
        btn.disabled = true;
        await fillRows(panel.__proposals.filter((x) => x.cardIndex === ci && x.status === 'ready'));
        btn.disabled = false;
      } else if (btn.classList.contains('undo')) {
        btn.disabled = true;
        if (h.onUndo) await h.onUndo();
        // The DOM is reverted; rows that were filled are no longer filled, so mark them ready again
        // and re-render so the statuses and summary reflect the revert.
        for (const p of panel.__proposals) {
          if (p.status === 'filled') p.status = p.value ? 'ready' : 'skip';
        }
        render(doc, panel.__proposals, h);
      }
    });
  }

  NS.panel = { render, unmount, mount, summary, skillsRow };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS;
})();

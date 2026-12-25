// Skills adder: tag-input widget + resume skill extraction. Pure parse/canonicalize/join + a curated
// skill dictionary. SUGGESTIONS is bundled in the extension, so the picker works offline and the
// "no network" guarantee holds. profile.skills stays a comma-separated string, so fill.js's applyText
// is untouched, and fill.js fans the list out into a site's skill picker one skill at a time.
(() => {
  const NS = (globalThis.RAF ??= {});
  if (NS.skills) return;

  // Curated ATS skill vocabulary: languages, frameworks, cloud/data tools, office tools, and common soft skills.
  const SUGGESTIONS = [
    'JavaScript', 'TypeScript', 'Python', 'Java', 'C#', 'C++', 'Go', 'Rust', 'Ruby', 'PHP', 'Kotlin', 'Swift',
    'SQL', 'NoSQL', 'MongoDB', 'PostgreSQL', 'MySQL', 'Redis', 'Elasticsearch',
    'React', 'Angular', 'Vue.js', 'Next.js', 'Svelte', 'Node.js', 'Express', 'Django', 'Flask', 'FastAPI',
    'Spring Boot', 'ASP.NET', '.NET', 'Ruby on Rails', 'Laravel', 'GraphQL', 'REST APIs', 'gRPC', 'Websockets',
    'HTML5', 'CSS3', 'Sass', 'Tailwind CSS', 'Webpack', 'Vite', 'Jest', 'Cypress', 'Playwright',
    'Git', 'GitHub', 'GitLab', 'Docker', 'Kubernetes', 'Terraform', 'AWS', 'Azure', 'Google Cloud',
    'CI/CD', 'Linux', 'Bash', 'PowerShell', 'Jira', 'Confluence', 'Slack',
    'Machine Learning', 'Deep Learning', 'Data Science', 'Pandas', 'NumPy', 'Scikit-learn', 'TensorFlow', 'PyTorch',
    'ETL', 'Apache Spark', 'Kafka', 'Airflow', 'dbt',
    'Power BI', 'Excel', 'Google Sheets', 'Tableau', 'Grafana', 'Notion', 'Postman', 'Salesforce',
    'Figma', 'UI/UX Design', 'Prototyping', 'Accessibility (WCAG)', 'Responsive Design', 'Web Performance',
    'Microservices', 'Serverless', 'System Design', 'Agile', 'Scrum', 'Kanban',
    'Technical Leadership', 'Mentoring', 'Code Review', 'Problem Solving', 'Communication', 'Cross-functional Collaboration',
  ];

  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const keyOf = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const isPlainTag = (t) => !/[,;|]/.test(t);   // a single skill must not contain list separators

  // normalized dictionary key -> canonical spelling, so 'node.js' and 'Node.js' land on the same tag
  const CANON = new Map();
  for (const s of SUGGESTIONS) if (!CANON.has(keyOf(s))) CANON.set(keyOf(s), s);

  // Short forms a resume uses that the dictionary does not cover. Keys are normalized.
  const ALIAS = {
    node: 'Node.js', nodejs: 'Node.js', react: 'React', reactjs: 'React', vue: 'Vue.js', vuejs: 'Vue.js',
    next: 'Next.js', nextjs: 'Next.js', expressjs: 'Express', djangorestframework: 'Django',
    postgres: 'PostgreSQL', postgre: 'PostgreSQL', mongo: 'MongoDB', k8s: 'Kubernetes',
    gcp: 'Google Cloud', gcloud: 'Google Cloud', az: 'Azure',
    cicd: 'CI/CD', ts: 'TypeScript', js: 'JavaScript', spark: 'Apache Spark', tf: 'TensorFlow',
    torch: 'PyTorch', scikitlearn: 'Scikit-learn', uiux: 'UI/UX Design', wcag: 'Accessibility (WCAG)',
    ml: 'Machine Learning', dl: 'Deep Learning', ds: 'Data Science', pbi: 'Power BI',
  };

  const canonical = (token) => CANON.get(keyOf(token)) || ALIAS[keyOf(token)] || '';

  const titleCase = (s) => s.split(/\s+/).map((w) =>
    w.length > 1 && w === w.toUpperCase() ? w : w[0].toUpperCase() + w.slice(1)).join(' ');

  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // boundaries keep 'Java' out of 'JavaScript' and 'Go' out of 'Golang'
  const phraseRe = (p) => new RegExp(`(?<![a-z0-9])${esc(p)}(?![a-z0-9])`, 'i');
  const PHRASE = new Map(SUGGESTIONS.map((s) => [s, phraseRe(s)]));
  // longest first, so 'PostgreSQL' wins over 'SQL' and 'Node.js' over 'Node'
  const LONG_FIRST = SUGGESTIONS.slice().sort((a, b) => b.length - a.length);

  // Soft skills sort last so technical skills land first when a site's picker caps the list.
  const SOFT = new Set(['Agile', 'Scrum', 'Kanban', 'Technical Leadership', 'Mentoring', 'Code Review',
    'Problem Solving', 'Communication', 'Cross-functional Collaboration'].map(keyOf));
  const rank = (s) => (SOFT.has(keyOf(s)) ? 1 : 0);

  const HEADING = /^(experience|work\s+experience|employment|professional\s+experience|education|skills|technical\s+skills|core\s+competencies|soft\s+skills|programming\s+languages|tools|projects|certifications?|summary|profile|contact|languages|awards|publications|volunteer(ing)?|interests|references|activities)\b/i;
  const SKILL_HEAD = /^(technical|core|key|soft|hard|web|front\s*end|back\s*end|programming|relevant)?\s*(skills|competencies)\b$|^tools$/i;
  // lines like "Languages:" label a list of spoken languages, not skills
  const DROP = /^(languages|programming\s+languages|tools|platforms|frameworks|libraries|soft\s+skills|technical\s+skills|coursework|relevant\s+coursework|certifications?|interests)$/i;
  const FILL = /^(proficient|familiar|experience|exposure|knowledge|skills?|with|and|of|in|basics|good|strong|working|some|a|an|the|plus|also|etc|level|beginner|intermediate|advanced|expert|junior|senior|years?|yrs?|\+)\b/i;

  const cleanLine = (s) => String(s || '').replace(/\s+/g, ' ').replace(/^#+\s*/, '').replace(/^[\s•·*\-–—]+/, '').trim();

  function headingMarks(lines) {
    const marks = [];
    lines.forEach((line, i) => {
      const l = line.replace(/[:\s]+$/, '');
      if (l.length <= 45 && l.split(/\s+/).length <= 4 && HEADING.test(l)) {
        marks.push({ i, name: l.toLowerCase().replace(/\s+/g, ' ') });
      }
    });
    return marks;
  }

  // Every skills heading block, up to the next heading. Resumes put skills in one place, in two,
  // or spread across bullets; the inline pass below picks up the rest.
  function skillsLines(lines) {
    const marks = headingMarks(lines);
    const out = [];
    for (const m of marks) {
      if (!SKILL_HEAD.test(m.name)) continue;
      const next = marks.find((x) => x.i > m.i);
      out.push(...lines.slice(m.i + 1, next ? next.i : lines.length));
    }
    return out;
  }

  function freeSkill(tok) {
    const t = tok.replace(/\b\d+\+?\b/g, ' ').replace(/\s+/g, ' ').trim();
    const words = t.split(/\s+/).filter((w) => /[a-z]/i.test(w) && !FILL.test(w));
    if (!words.length || words.length > 4) return '';
    const s = words.join(' ');
    return s.length > 32 ? '' : titleCase(s);
  }

  // text (resume text) -> canonical skill names, resume order first, then skills found in bullets.
  function extract(text) {
    const lines = String(text || '').split(/\r?\n/).map(cleanLine).filter(Boolean);
    const out = [];
    const seen = new Set();
    const push = (s) => { const k = keyOf(s); if (k && !seen.has(k)) { seen.add(k); out.push(s); } };

    for (const line of skillsLines(lines)) {
      for (const raw of line.split(/[,;|:•·]+|\s{2,}/)) {
        const tok = raw.trim();
        if (!tok) continue;
        const hits = LONG_FIRST.filter((p) => PHRASE.get(p).test(tok));
        if (hits.length) { hits.forEach(push); continue; }   // "Familiar with Terraform" is Terraform
        if (DROP.test(tok)) continue;
        const c = canonical(tok);
        if (c) push(c);
        else { const f = freeSkill(tok); if (f) push(f); }
      }
    }
    // skills used inside bullets/summary still count: a Kubernetes-based pipeline is a Kubernetes skill.
    // Scan in resume order (first-occurrence offset), not dictionary order, so the list reads naturally.
    const flat = lines.join(' ');
    const found = [];
    for (const p of LONG_FIRST) {
      const i = flat.search(PHRASE.get(p));
      if (i >= 0) found.push([i, p]);
    }
    found.sort((a, b) => a[0] - b[0]).forEach(([, p]) => push(p));
    // technical skills first, soft skills last; order within each group is resume order
    return out.sort((a, b) => rank(a) - rank(b));
  }

  // Dictionary phrase scan: canonical skills mentioned anywhere in text (word boundaries, longest
  // first). jd.js uses this to list what a job description asks for.
  function scan(text) {
    const flat = String(text || '').replace(/\s+/g, ' ');
    const out = [];
    for (const p of LONG_FIRST) if (PHRASE.get(p).test(flat)) out.push(p);
    return out;
  }

  function parse(str) {
    const out = [];
    for (const raw of String(str || '').split(',')) {
      const t = raw.trim();
      if (!t || out.some((x) => x.toLowerCase() === t.toLowerCase())) continue;
      out.push(t);
    }
    return out;
  }

  const join = (tags) => (tags || []).join(', ');

  // root: an HTMLElement to fill. value: comma-separated string. onChange(tags) fires on every mutation.
  function mount(root, value, onChange) {
    const D = root.ownerDocument;
    // canonicalize on load, so chips added later and chips from the resume never collide on spelling
    const tags = [];
    for (const t of parse(value)) {
      const c = canonical(t) || t;
      if (isPlainTag(c) && !tags.some((x) => x.toLowerCase() === c.toLowerCase())) tags.push(c);
    }

    const chips = D.createElement('div'); chips.className = 'raf-tags';
    const input = D.createElement('input');
    input.type = 'text'; input.className = 'raf-tag-input';
    input.placeholder = 'Add a skill — type & press Enter, or pick from the list';
    const menu = D.createElement('div'); menu.className = 'raf-suggest'; menu.hidden = true;
    root.appendChild(chips); root.appendChild(input); root.appendChild(menu);

    function paint() {
      chips.textContent = '';
      for (const t of tags) {
        const chip = D.createElement('span'); chip.className = 'raf-chip';
        const x = D.createElement('button'); x.type = 'button'; x.className = 'raf-x';
        x.setAttribute('aria-label', `Remove ${t}`); x.textContent = '\u00d7';
        x.addEventListener('click', () => remove(t));
        chip.append(x, D.createTextNode(t));
        chips.appendChild(chip);
      }
    }

    function commit() { tags.sort((a, b) => rank(a) - rank(b)); onChange && onChange(tags.slice()); paint(); }

    // One skill at a time, canonicalized, no duplicates, no list separators inside a chip.
    function add(t) {
      t = String(t || '').trim();
      t = canonical(t) || t;
      if (!t || !isPlainTag(t) || tags.some((x) => x.toLowerCase() === t.toLowerCase())) return;
      tags.push(t); commit();
    }

    function addMany(list) { for (const t of (list || [])) add(t); commit(); }

    // replaces the whole list: used when the resume import re-parses
    function set(list) {
      tags.length = 0;
      for (const t of parse(Array.isArray(list) ? join(list) : list)) {
        const c = canonical(t) || t;
        if (c && isPlainTag(c)) tags.push(c);
      }
      commit();
    }

    function remove(t) {
      const i = tags.findIndex((x) => x === t);
      if (i >= 0) tags.splice(i, 1);
      input.value = ''; hideMenu(); commit();
    }

    // Single-skill search-and-select: filter the bundled dictionary by what's typed and exclude chips
    // already added. The typed string itself is offered, so skills outside the dictionary can be added.
    function show() {
      const q = norm(input.value);
      const typed = String(input.value).trim();
      const items = [];
      if (typed && isPlainTag(typed) && !tags.some((t) => t.toLowerCase() === typed.toLowerCase())) {
        items.push({ label: `+ ${typed}`, act: () => { add(typed); input.value = ''; show(); } });
      }
      for (const s of SUGGESTIONS.filter((s) => !q || norm(s).includes(q))
        .filter((s) => !tags.some((t) => t.toLowerCase() === s.toLowerCase())).slice(0, 8)) {
        items.push({ label: s, act: () => { add(s); input.value = ''; show(); } });
      }
      menu.hidden = !items.length;
      menu.textContent = '';
      for (const it of items) {
        const b = D.createElement('button'); b.type = 'button'; b.textContent = it.label;
        b.addEventListener('click', it.act);
        menu.appendChild(b);
      }
    }
    const hideMenu = () => { menu.hidden = true; };

    // Bulk: typing "react, python, java" and pressing Enter commits them all as separate tags.
    function commitTyped() {
      for (const p of input.value.split(',')) if (isPlainTag(p)) add(p);
      input.value = '';
    }

    input.addEventListener('input', show);
    input.addEventListener('focus', show);
    input.addEventListener('blur', () => { commitTyped(); hideMenu(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); commitTyped(); show(); }
      else if (e.key === 'Backspace' && !input.value) remove(tags[tags.length - 1]);
    });

    paint();
    return { add, addMany, set, remove, tags: () => tags.slice(), input };
  }

  NS.skills = { parse, join, SUGGESTIONS, mount, extract, scan, canonical, keyOf, norm, titleCase };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS;
})();

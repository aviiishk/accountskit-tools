/* Stages C–E: lines, page furniture, the table region, columns from geometry and the optional header.
   See docs/READER-ALGORITHM.md §C–E. Input: typed tokens per page (js/core/tokens.js). Output: a layout model
     { pages: [{ page, lines }], lines, cols, header, dateOrder }
   line   { page, y, h, tokens, text, sig, furniture, txn }
   column { id, x0, x1, kind: 'data'|'text', support, profile: {kind: count}, rightAligned, serial, label, hint }
   Browser (window.STT.layout) and Node (module.exports). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./normalise.js'), require('./tokens.js'), require('./data.js'));
  else (root.STT = root.STT || {}).layout = factory(root.STT.normalise, root.STT.tokens, root.STT.data);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (N, K, DATA) {
  'use strict';
  const { norm } = N;

  // ---------- Stage C: lines ----------
  // Tokens whose baselines are within max(1.5, 0.35·h) form a line (per page), top → bottom, left → right.
  function buildLines(tokens, page) {
    const its = tokens.slice().sort((a, b) => b.y - a.y || a.x0 - b.x0);
    const lines = [];
    let recent = [];
    for (const t of its) {
      const tol = Math.max(1.5, t.h * 0.35);
      recent = recent.filter(l => l.y - t.y <= 40);
      let line = t.src === 'cell' ? recent.find(l => l.row === t.row) : recent.find(l => Math.abs(l.y - t.y) <= tol);
      if (!line) { line = { page, y: t.y, h: t.h, tokens: [], row: t.row }; lines.push(line); recent.push(line); }
      line.tokens.push(t);
      line.h = Math.max(line.h, t.h);
    }
    lines.sort((a, b) => b.y - a.y);
    for (const l of lines) {
      l.tokens.sort((a, b) => a.x0 - b.x0 || (a.sub || 0) - (b.sub || 0));
      l.tokens = K.glueLine(l.tokens);
      l.text = norm(l.tokens.map(t => t.text).join(' '));
      l.sig = l.text.toLowerCase().replace(/\d/g, '#').replace(/[^a-z#]+/g, ' ').trim();
      // a transaction-looking line: a whole date and a number
      l.hasDate = l.tokens.some(t => t.k === 'date');
      l.hasAmount = l.tokens.some(t => t.k === 'amount' || t.k === 'int');
      l.txn = l.hasDate && (l.hasAmount || l.tokens.some(t => t.k === 'amountPart'));
    }
    return lines;
  }

  // ---------- Stage C: page furniture ----------
  // A line outside the transactions of its page (above the first or below the last transaction-looking line)
  // whose text, digits masked, comes back at about the same height on at least half the pages (and on two or
  // more) is page furniture: running headers, footers, "Page 1 of 7", the bank's address. Repetition is the
  // signal; no footer word list is needed. Lines between transactions are never furniture.
  function markFurniture(pages) {
    if (pages.length < 2) return;
    const seen = new Map();
    for (const p of pages) {
      const first = p.lines.findIndex(l => l.txn), last = p.lines.length - 1 - p.lines.slice().reverse().findIndex(l => l.txn);
      p.lines.forEach((l, i) => {
        l.edge = first < 0 || i < first || i > last;
        if (!l.edge || !l.sig) return;
        const key = l.sig;
        if (!seen.has(key)) seen.set(key, []);
        seen.get(key).push(l);
      });
    }
    const need = Math.max(2, Math.ceil(pages.length * 0.5));
    // The same text, or text whose only changing digits are the page number ("page 2", "Page 3 of 7"). A row's
    // last line ("Chq: 123…", "18:08:53") can sit at the same height on every page, but its digits differ.
    const pageNumbered = l => (l.text.match(/\d+/g) || []).some(d => +d === l.page);
    for (const list of seen.values()) {
      // group by height on the page (within two line heights)
      const used = new Set();
      for (const l of list) {
        const near = list.filter(o => Math.abs(o.y - l.y) <= 2 * Math.max(l.h, o.h));
        if (new Set(near.map(o => o.page)).size < need) continue;
        const same = near.filter(o => o.text === l.text);
        const numbered = near.filter(pageNumbered);
        const group = new Set(same.map(o => o.page)).size >= need ? same : new Set(numbered.map(o => o.page)).size >= need ? numbered : [];
        for (const o of group) used.add(o);
      }
      for (const l of used) l.furniture = true;
    }
  }

  // ---------- Stage D: columns from geometry ----------
  // Interval components: tokens sorted by left edge; a new component starts where a token begins right of
  // everything so far. Right-aligned numbers all share the right edge, left-aligned dates and text the left one,
  // so a column's tokens always overlap.
  function components(tokens) {
    const s = tokens.slice().sort((a, b) => a.x0 - b.x0);
    const out = [];
    let cur = null;
    for (const t of s) {
      if (!cur || t.x0 > cur.x1) { cur = { x0: t.x0, x1: t.x1, tokens: [t] }; out.push(cur); }
      else { cur.x1 = Math.max(cur.x1, t.x1); cur.tokens.push(t); }
    }
    for (const c of out) c.support = new Set(c.tokens.map(t => t.line)).size;
    return out;
  }
  const STRONG = new Set(['amount', 'date', 'drcr']);
  const overlap = (a, b) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);

  // The lines of the transaction table: from the first to the last transaction-looking line of each page (not
  // furniture). When no line holds both a date and a number (cells of a row on different lines), lines with
  // either count.
  function tableLines(pages) {
    let txn = pages.flatMap(p => p.lines.filter(l => l.txn && !l.furniture));
    const pick = test => pages.flatMap(p => {
      const idx = p.lines.map((l, i) => (test(l) && !l.furniture ? i : -1)).filter(i => i >= 0);
      return idx.length ? p.lines.slice(idx[0], idx[idx.length - 1] + 1).filter(l => !l.furniture) : [];
    });
    if (txn.length >= 2 || (txn.length === 1 && pages.flatMap(p => p.lines).filter(l => l.hasDate).length <= 2)) return pick(l => l.txn);
    return pick(l => l.hasDate || l.tokens.some(t => t.k === 'amount'));
  }

  function findColumns(pages) {
    const lines = tableLines(pages);
    const toks = [];
    lines.forEach(l => l.tokens.forEach(t => { t.line = l; if (t.k !== 'blank') toks.push(t); }));
    const data = components(toks.filter(t => K.DATA_KINDS.has(t.k)));
    let text = components(toks.filter(t => t.k === 'text' || t.k === 'id'));
    // Reconcile overlapping data and text components. Numbers or dates inside wide text (a digit-only or time
    // line of a narration) are text; a stray label inside a numeric column (an "Opening Balance" caption) is
    // dropped when the numbers have more support.
    const strongSupport = c => new Set(c.tokens.filter(t => STRONG.has(t.k)).map(t => t.line)).size;
    const keepData = [];
    for (const d of data) {
      const over = text.filter(x => overlap(x, d) > 0);
      if (!over.length) { keepData.push(d); continue; }
      const big = over.reduce((a, b) => (b.support > a.support ? b : a));
      // only the text lines that reach into the data column count against it (a long narration overflowing into
      // the value-date column is one line, not the whole narration column)
      const inside = new Set(over.flatMap(x => x.tokens.filter(t => overlap(t, d) > 0).map(t => t.line))).size;
      if (strongSupport(d) >= 2 && (strongSupport(d) >= big.support * 0.5 || strongSupport(d) >= inside * 2)) {
        // the data column wins: text inside it that is weaker goes; stronger text keeps the tokens that lie mostly
        // outside it and is clipped to outside it
        for (const x of over) {
          if (x.support <= Math.max(2, strongSupport(d) * 0.25)) { text = text.filter(y => y !== x); continue; }
          x.tokens = x.tokens.filter(t => overlap(t, d) <= (t.x1 - t.x0) / 2);
          if (!x.tokens.length) { text = text.filter(y => y !== x); continue; }
          const outside = x.tokens.filter(t => overlap(t, d) <= 0);
          const xs = outside.length ? outside : x.tokens;
          x.x0 = Math.min(...xs.map(t => t.x0)); x.x1 = Math.max(...xs.map(t => t.x1));
        }
        keepData.push(d);
      } else {
        big.tokens.push(...d.tokens);
        big.x0 = Math.min(big.x0, d.x0); big.x1 = Math.max(big.x1, d.x1);
      }
    }
    for (const x of text) x.support = new Set(x.tokens.map(t => t.line)).size;
    let cols = [...keepData.map(c => ({ ...c, kind: 'data' })), ...text.map(c => ({ ...c, kind: 'text' }))].sort((a, b) => a.x0 - b.x0);
    // overlapping neighbours (clipped text, widened components): split at the middle of the overlap
    for (let i = 1; i < cols.length; i++) {
      if (cols[i].x0 < cols[i - 1].x1) { const m = (cols[i].x0 + cols[i - 1].x1) / 2; cols[i - 1].x1 = m; cols[i].x0 = m; }
    }
    cols = cols.map((c, i) => profile({ id: i, x0: c.x0, x1: c.x1, kind: c.kind, tokens: c.tokens, support: c.support }));
    return { cols, lines };
  }

  // What a column's values look like (Stage D.4).
  function profile(c) {
    const p = {};
    for (const t of c.tokens) p[t.k] = (p[t.k] || 0) + 1;
    c.profile = p;
    c.n = c.tokens.length;
    const sd = xs => { const m = xs.reduce((a, b) => a + b, 0) / xs.length; return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length); };
    const nums = c.tokens.filter(t => K.isNumberKind(t.k));
    c.rightAligned = nums.length > 1 && sd(nums.map(t => t.x1)) < sd(nums.map(t => t.x0));
    // a serial: whole numbers that go up by one in reading order
    const ints = c.tokens.filter(t => t.num && t.num.dec < 0 && (t.k === 'int' || t.k === 'amountPart'));
    const steps = ints.filter((t, i) => i > 0 && Math.abs(t.num.value - ints[i - 1].num.value) === 1).length;
    // (most steps +1 or -1; a lost row or a page restart breaks a few, so a column starting at 1 needs only 60%)
    const starts1 = ints.some(t => t.num.value <= 1);
    c.serial = ints.length >= 2 && ints.length >= c.n * 0.8 && steps >= (ints.length - 1) * (starts1 ? 0.6 : 0.9);
    delete c.tokens;
    return c;
  }
  const share = (c, ...kinds) => kinds.reduce((a, k) => a + (c.profile[k] || 0), 0) / Math.max(1, c.n);

  // Which column a token is in: the one it overlaps most; else the nearest within one text height.
  function columnOf(t, cols) {
    let best = null, bo = 0;
    for (const c of cols) { const o = overlap(t, c); if (o > bo) { bo = o; best = c; } }
    if (best) return best;
    let bd = Infinity;
    for (const c of cols) { const d = Math.max(c.x0 - t.x1, t.x0 - c.x1); if (d < bd) { bd = d; best = c; } }
    return bd <= t.h ? best : null;
  }

  // ---------- Stage D: fragment repair inside a column ----------
  // Joins a number or date cut by a wrap or a page break with its fragment below in the same column:
  //   "1,33,12,212.3" + "6" (the fragment's right edge aligned, its line holding no date or other number)
  //   "1,33,12," + "212.36"; "01-NOV-" + "2026"; "02/09/" + "2026" — also from the bottom of one page to the top of
  //   the next. The fragment token is removed; the joined token keeps the first part's place.
  function repairFragments(pages, cols) {
    const all = pages.flatMap(p => p.lines);
    const byCol = new Map();
    for (const l of all) for (const t of l.tokens) { t.line = l; const c = columnOf(t, cols); t.col = c ? c.id : -1; if (c) { if (!byCol.has(c.id)) byCol.set(c.id, []); byCol.get(c.id).push(t); } }
    const alone = (u, kinds) => u.line.tokens.every(o => o === u || o.k === 'blank' || o.k === 'text' || o.k === 'id' || !kinds.has(o.k));
    const NUMS = new Set(['amount', 'int', 'date', 'amountPart']);
    let joined = 0;
    for (const [, list] of byCol) {
      for (let i = 0; i < list.length - 1; i++) {
        const t = list[i], u = list[i + 1];
        if (!t || !u || t.dead) continue;
        const samePage = t.page === u.page;
        const below = samePage ? t.y - u.y > 0 && t.y - u.y <= 2.2 * Math.max(t.h, u.h) : u.page === t.page + 1 && u.line === pages.find(p => p.page === u.page).lines.find(l => l.tokens.some(x => x.col === t.col && x.k !== 'blank'));
        if (!below) continue;
        let text = null;
        if (t.k === 'amount' && t.num && t.num.dec === 1 && /^\d{1,2}$/.test(u.text) && Math.abs(t.x1 - u.x1) <= Math.max(2, t.h * 0.4) && alone(u, NUMS)) text = t.text + u.text;
        else if (t.k === 'amountPart' && /[,.]$/.test(t.text) && /^\d/.test(u.text) && alone(u, NUMS)) text = t.text + u.text;
        else if (t.k === 'datePart' && (/^\d{2,4}$/.test(u.text) || u.k === 'int') && alone(u, new Set(['date', 'amount']))) text = t.text + (/[-\/.]$/.test(t.text) ? '' : ' ') + u.text;
        if (!text) continue;
        const k = K.typeOf(text);
        if ((t.k === 'datePart' && k.k !== 'date') || (t.k !== 'datePart' && k.k !== 'amount')) continue;
        Object.assign(t, k, { text, repaired: true });
        u.dead = true; joined++;
        u.line.tokens = u.line.tokens.filter(x => x !== u);
      }
    }
    return joined;
  }

  // ---------- Stage E: header (optional; names and hints only) ----------
  const HINTS = (DATA && DATA.headerWords && DATA.headerWords.hints) || {};
  const words = s => String(s || '').toLowerCase().replace(/\((?:inr|rs\.?|₹)\s*\)?|\binr\b/g, ' ').replace(/[^a-z0-9#]+/g, ' ').trim().split(' ').filter(Boolean);
  // Header text → { hint, score }: the listed phrase whose words all appear (equal, or the header word starts with
  // the listed word of 4+ letters, or a cut "transactio" starts the listed word) with the most words wins.
  function hintOf(label) {
    const ws = words(label);
    if (!ws.length) return { hint: '', score: 0 };
    const match = (w, x) => w === x || (x.length >= 4 && w.startsWith(x)) || (w.length >= 6 && x.startsWith(w));
    let best = { hint: '', score: 0 };
    for (const [hint, phrases] of Object.entries(HINTS)) {
      for (const p of phrases) {
        const pw = words(p.replace(/\//g, ' '));
        if (!pw.length) continue;
        if (!pw.every(x => ws.some(w => match(w, x)))) continue;
        // more matched words, then fewer unmatched header words
        const score = pw.length * 10 - (ws.length - pw.length) + (hint === 'amount' ? -1 : 0);
        if (score > best.score) best = { hint, score };
      }
    }
    // "amount" anywhere in the phrase, when nothing more specific matched
    if (!best.hint && ws.some(w => w.startsWith('amount') || w === 'amt')) best = { hint: 'amount', score: 5 };
    return best;
  }
  // Join stacked header parts top to bottom: no space when the upper part ends in a letter and the lower starts
  // with a lower-case letter ("Transactio" + "n ID"); a lone ")" or "." is dropped.
  function joinStack(parts) {
    let s = '';
    for (const p of parts) {
      const q = norm(p);
      if (!q || /^[)(.:,;\-]+$/.test(q)) continue;
      s = !s ? q : /[A-Za-z]$/.test(s) && /^[a-z]/.test(q) ? s + q : s + ' ' + q;
    }
    return s;
  }
  // Up to 4 lines above the first transaction line, stacked within 1.5 text heights, with no date or amount, each
  // token over at most one column. Lines are read bottom-up from just above the data (an opening-balance line in
  // between is skipped). opts.headerLine (a line signature) forces the header block's main line.
  function findHeader(pages, cols, opts = {}) {
    const lines = pages.flatMap(p => p.lines);
    let start;
    if (opts.headerLine) start = lines.findIndex(l => l.sig === opts.headerLine);
    else {
      const first = lines.findIndex(l => l.txn && !l.furniture);
      if (first < 0) return null;
      start = -1;
      for (let i = first - 1; i >= 0 && i >= first - 6; i--) {
        const l = lines[i];
        if (l.page !== lines[first].page) break;
        if (isHeaderish(l, cols)) { start = i; break; }
      }
    }
    if (start < 0) return null;
    const block = [lines[start]];
    // stacked lines above and below the found line
    for (let i = start - 1; i >= 0 && block.length < 4; i--) {
      const l = lines[i], prev = block[0];
      if (l.page !== prev.page || l.y - prev.y > 1.5 * Math.max(l.h, prev.h) || !isHeaderish(l, cols, true)) break;
      block.unshift(l);
    }
    for (let i = start + 1; i < lines.length && block.length < 4; i++) {
      const l = lines[i], prev = block[block.length - 1];
      if (l.page !== prev.page || prev.y - l.y > 1.5 * Math.max(l.h, prev.h) || !isHeaderish(l, cols, true)) break;
      // below the main line only header-like parts: a header word, a lone ")", or the rest of a cut word ("n ID")
      if (!l.tokens.every(t => /^[)(.\s]*$/.test(t.text) || /^[a-z]/.test(t.text) || hintOf(t.text).hint)) break;
      block.push(l);
    }
    const labels = cols.map(() => []);
    const orphan = [];
    for (const l of block) for (const t of l.tokens) {
      const c = headerColumn(t, cols);
      if (c) labels[cols.indexOf(c)].push(t.text); else orphan.push(t);
    }
    return { lines: block, sig: lines[start].sig, page: lines[start].page, labels: labels.map(joinStack), orphan };
  }
  // A header line: no date and no amount; every token over at most one column (a title spans several).
  function isHeaderish(l, cols, stacked) {
    if (l.furniture && !stacked && l.page > 1) return false;
    if (l.tokens.some(t => t.k === 'date' || t.k === 'amount')) return false;
    if (!l.tokens.some(t => /[A-Za-z#]/.test(t.text))) return /^[)\s.]+$/.test(l.text) && stacked;
    const spans = l.tokens.map(t => cols.filter(c => overlap(t, c) > 0).length);
    if (spans.some(n => n > 1)) return false;
    // a header names columns: at least two of its tokens sit over columns (or, stacked, one part of a label)
    const over = l.tokens.filter(t => headerColumn(t, cols)).length;
    return stacked ? over >= 1 : over >= 2 && l.tokens.filter(t => hintOf(t.text).hint).length >= (cols.length >= 3 ? 1 : 0);
  }
  // A header word belongs to the column it overlaps; a word just beside a column (within 1.5 heights, nearer
  // than any other column) belongs to that column too ("Balance" printed left of right-aligned figures).
  function headerColumn(t, cols) {
    let best = null, bo = 0;
    for (const c of cols) { const o = overlap(t, c); if (o > bo) { bo = o; best = c; } }
    if (best) return best;
    let bd = Infinity;
    for (const c of cols) { const d = Math.max(c.x0 - t.x1, t.x0 - c.x1); if (d < bd) { bd = d; best = c; } }
    return bd <= 1.5 * t.h ? best : null;
  }

  // ---------- the layout model ----------
  // tokensByPage: [[token…] per page]. opts: { headerLine?, dateOrder? }.
  function analyse(tokensByPage, opts = {}) {
    const pages = tokensByPage.map((toks, i) => ({ page: i + 1, lines: buildLines(K.typeTokens(toks.map(t => ({ ...t, page: i + 1 }))), i + 1) }));
    markFurniture(pages);
    let { cols, lines: table } = findColumns(pages);
    const repaired = repairFragments(pages, cols);
    if (repaired) {
      // a repaired line may now be a transaction line (a date completed across lines)
      for (const p of pages) for (const l of p.lines) { l.hasDate = l.tokens.some(t => t.k === 'date'); l.txn = l.hasDate && l.tokens.some(t => t.k === 'amount' || t.k === 'int' || t.k === 'amountPart'); }
      ({ cols, lines: table } = findColumns(pages));
      for (const p of pages) for (const l of p.lines) for (const t of l.tokens) { const c = columnOf(t, cols); t.col = c ? c.id : -1; }
    }
    const header = findHeader(pages, cols, opts);
    if (header) cols.forEach((c, i) => { c.label = header.labels[i] || ''; const h = hintOf(c.label); c.hint = h.hint; });
    // day/month order from the date-heaviest column
    const dateCol = cols.filter(c => share(c, 'date') > 0.3).sort((a, b) => (b.profile.date || 0) - (a.profile.date || 0))[0];
    const dparts = dateCol ? pages.flatMap(p => p.lines.flatMap(l => l.tokens.filter(t => t.col === dateCol.id && t.k === 'date').map(t => t.d))) : [];
    const order = opts.dateOrder && opts.dateOrder !== 'auto' ? { order: opts.dateOrder, ambiguous: false } : K.decideDateOrder(dparts);
    return { pages, lines: pages.flatMap(p => p.lines), table, cols, header, dateOrder: order.order, dateOrderAmbiguous: order.ambiguous, repaired };
  }

  return { buildLines, markFurniture, components, findColumns, profile, share, columnOf, repairFragments, hintOf, joinStack, findHeader, analyse, words };
});

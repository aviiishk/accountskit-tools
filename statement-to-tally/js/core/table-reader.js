/* XLSX / XLS / CSV statements: grid (array of rows) → transactions. Browser (window.STT.tableReader) and Node. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./normalise.js'), require('./reader.js'));
  else (root.STT = root.STT || {}).tableReader = factory(root.STT.normalise, root.STT.reader);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (N, R) {
  'use strict';
  const { norm, signed, parseDate, parseAmount, finalize } = N;
  const { classify, headerScore, promoteVdate, labelKey, FOOTER, OPENING_ROW, chqToRef, detectMeta } = R;

  const cellText = c => (c instanceof Date ? '' : norm(c));
  // A row of *** / --- / === under the header, or nothing at all.
  const isRule = text => /^[\s*\-=_.]+$/.test(text);

  // Every row in the first 60 (and every pair of rows, for a header split over two rows or merged cells)
  // is a header candidate; the best score wins, the earliest on a tie.
  // opts.headerRow forces the header row index; opts.columnTypes {label: type} overrides labels ("#3" names the
  // fourth column, for a column with no label).
  function findHeader(grid, opts = {}) {
    const ov = {}; for (const [k, v] of Object.entries(opts.columnTypes || {})) ov[/^#\d+$/.test(k) ? k : labelKey(k)] = v;
    const type = (h, k) => ov['#' + k] || ov[labelKey(h)] || classify(h);
    const typesOf = row => (row || []).map((c, k) => type(cellText(c), k));
    const cand = [];
    const limit = Math.min(grid.length, 60);
    for (let r = 0; r < limit; r++) {
      if (opts.headerRow != null && r !== opts.headerRow && r !== opts.headerRow - 1) continue;
      const t = typesOf(grid[r]);
      if (opts.headerRow == null || r === opts.headerRow) cand.push({ hi: r, types: t, score: headerScore(t) + (opts.headerRow === r ? 100 : 0), labels: (grid[r] || []).map(cellText) });
      const next = grid[r + 1];
      if (next && (opts.headerRow == null || r + 1 === opts.headerRow)) {
        // "Withdrawal" / "Amt." in two rows, or a merged "Amount" over "Withdrawal | Deposit"
        // (a merged top cell only fills its first column: "Amount Withdrawal" | "Deposit" still classify right)
        const width = Math.max((grid[r] || []).length, next.length);
        const labels = Array.from({ length: width }, (_, k) => norm(cellText((grid[r] || [])[k]) + ' ' + cellText(next[k])));
        const t2 = labels.map((l, k) => type(l, k));
        const s2 = headerScore(t2);
        if (s2 > headerScore(t) && s2 > headerScore(typesOf(next))) cand.push({ hi: r + 1, types: t2, score: s2 + (opts.headerRow === r + 1 ? 100 : 0), labels });
      }
    }
    let best = null;
    for (const c of cand) if (c.score > 0 && (!best || c.score > best.score)) best = c;
    if (!best && opts.headerRow != null && grid[opts.headerRow]) {
      const t = typesOf(grid[opts.headerRow]);
      best = { hi: opts.headerRow, types: t, score: 0, labels: grid[opts.headerRow].map(cellText) };
    }
    return best;
  }

  // One reading with fixed options. Returns {rows, opening, closing, meta, warnings, score, debug?, reason?}.
  function parseTable(grid, opts = {}) {
    const h = findHeader(grid, opts);
    if (!h) {
      const err = new Error('Could not find a header row with Date, Debit/Credit (or Amount) and Balance columns.');
      err.reason = 'No header found';
      throw err;
    }
    const hi = h.hi;
    const seen = new Set();
    const types = promoteVdate(h.types).map(t => (t && t !== 'other' && t !== 'ignore' && seen.has(t)) ? 'other' : (seen.add(t), t));
    const ix = t => types.indexOf(t);
    const rows = []; let opening = null, closingStmt = null, lastRow = null, summaryNext = false, unread = 0;
    const cell = (row, t) => ix(t) < 0 ? '' : norm(row[ix(t)] instanceof Date ? '' : row[ix(t)]);
    for (let r = hi + 1; r < grid.length; r++) {
      const row = grid[r]; if (!row || !row.some(c => cellText(c) || c instanceof Date)) continue;
      const rowText = row.map(cellText).join(' ');
      if (isRule(rowText)) continue;
      if (summaryNext) {
        summaryNext = false;
        const nums = row.map(c => parseAmount(c)).filter(Boolean);
        if (nums.length >= 2) { if (opening == null) opening = signed(nums[0]); closingStmt = signed(nums[nums.length - 1]); }
        continue;
      }
      // an Excel serial in a CSV arrives as text ("46145")
      const dv = row[ix('date')];
      const date = parseDate(typeof dv === 'string' && /^\d{5}(\.\d+)?$/.test(dv.trim()) ? +dv : dv, opts.dateOrder);
      if (!date) {
        if (/opening balance.*\bdr\s*count/i.test(rowText)) { summaryNext = true; lastRow = null; continue; }
        if (OPENING_ROW.test(rowText)) { const b = parseAmount(cell(row, 'balance')); if (b && opening == null) opening = signed(b); lastRow = null; continue; }
        if (/closing balance/i.test(rowText)) { const b = parseAmount(cell(row, 'balance')); if (b) closingStmt = signed(b); lastRow = null; continue; }
        if (FOOTER.test(rowText)) { lastRow = null; continue; }
        // amounts and a date-like cell that is not a date: a row this reading lost
        if (parseAmount(cell(row, 'balance')) && (parseAmount(cell(row, 'debit')) || parseAmount(cell(row, 'credit')) || parseAmount(cell(row, 'amount'))) && /\d/.test(cellText(dv))) { unread++; lastRow = null; continue; }
        if (lastRow && cell(row, 'narration') && !parseAmount(cell(row, 'balance'))) lastRow._parts.push(cell(row, 'narration'));
        continue;
      }
      const dr = parseAmount(cell(row, 'debit')), cr = parseAmount(cell(row, 'credit'));
      const amt = parseAmount(cell(row, 'amount')), bal = parseAmount(cell(row, 'balance'));
      const drcr = cell(row, 'drcr');
      let debit = dr ? dr.value : 0, credit = cr ? cr.value : 0, unsigned = false;
      if (!dr && !cr && amt) {
        const s = /cr|credit|dep/i.test(drcr) ? 1 : /dr|debit|wd/i.test(drcr) ? -1 : amt.sign;
        if (s > 0) credit = amt.value; else { debit = amt.value; unsigned = !s; }
      }
      if (!debit && !credit) {
        if (bal && OPENING_ROW.test(rowText) && opening == null) opening = signed(bal); // dated B/F row
        continue;
      }
      lastRow = { date, narration: cell(row, 'narration'), ref: cell(row, 'ref'), debit, credit, balance: bal ? signed(bal) : null, unsigned, _parts: [] };
      rows.push(lastRow);
    }
    const glue = opts.join === 'space' || opts.joinWithSpace ? ' ' : '';
    rows.forEach(r => { r.narration = norm([r.narration, ...r._parts].filter(Boolean).join(glue)); delete r._parts; chqToRef(r); });
    const res = finalize(rows, opening, closingStmt, detectMeta(grid.slice(0, hi).map(r => (r || []).map(cellText).join(' ')).join('\n')), { swap: opts.swap });
    R.addUnread(res, unread);
    res.headerRow = hi; res.labels = h.labels; res.types = types;
    if (!rows.length) {
      res.debug = { header: h.labels.filter(Boolean).join(' | '), after: grid.slice(hi + 1).map(r => (r || []).map(cellText).filter(Boolean).join(' | ')).filter(Boolean).slice(0, 5) };
      res.reason = 'Header found but no dated rows';
    }
    return res;
  }

  // Every sheet, the saved profile first: keeps the best score. sheets: [{name, grid}].
  function readTables(sheets, profile, extra = {}) {
    let best = null, firstErr = null;
    const opts = Object.assign({}, profile ? R.readOptions(profile) : {}, extra.options ? R.readOptions(extra.options) : {});
    if (profile && profile.headerRow != null && !extra.options) opts.headerRow = profile.headerRow;
    if (extra.options && extra.options.headerRow != null) opts.headerRow = extra.options.headerRow;
    const tries = [['profile', opts]];
    if (!extra.options && Object.keys(opts).length) tries.push(['auto', {}]);
    if (!profile && !extra.options) tries[0][0] = 'auto';
    const wanted = extra.options && extra.options.sheet;
    for (const s of sheets) {
      if (wanted && s.name !== wanted && sheets.some(x => x.name === wanted)) continue;
      for (const [name, o] of tries) {
        let res;
        try { res = parseTable(s.grid, o); } catch (e) { firstErr = firstErr || e; continue; }
        res.sheet = s.name; res.strategy = extra.options ? 'manual' : name; res.options = { ...o, join: o.join || 'auto' };
        if (!best || res.score.value > best.score.value) best = res;
      }
    }
    if (!best) throw firstErr || new Error('Empty file');
    best.accept = best.score.total === 0 ? 'mapping' : best.score.ok === best.score.total ? 'silent' : best.score.ok >= best.score.total * 0.9 ? 'review' : 'mapping';
    if (best.score.total && best.score.ok < best.score.total && !best.reason) best.reason = "Balances don't add up";
    return best;
  }

  // A workbook file → [{name, grid}]. XLSX is SheetJS (window.XLSX or require('xlsx')). CSV/TXT cells stay text, so
  // "01/07/26" is not turned into a US date before the reader sees it (dates are always read day first).
  function workbookSheets(XLSX, data, fileName) {
    const text = /\.(csv|txt)$/i.test(fileName || '');
    const wb = XLSX.read(data, { type: 'array', cellDates: true, raw: text, dense: false });
    return wb.SheetNames.map(name => ({ name, grid: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' }) }));
  }

  // For the mapping screen: the first n rows of a sheet as text, the header row (found, or opts.headerRow) and
  // each column's label and type. sheet: opts.sheet, else the first sheet with a header, else the first.
  function previewTable(sheets, opts = {}, n = 30) {
    let s = sheets.find(x => x.name === opts.sheet);
    if (!s) s = sheets.find(x => findHeader(x.grid, opts)) || sheets[0];
    if (!s) return { sheet: '', sheets: [], rows: [], headerRow: -1, cols: [] };
    const h = findHeader(s.grid, opts);
    const rows = s.grid.slice(0, n).map(r => (r || []).map(c => c instanceof Date ? c.toISOString().slice(0, 10) : cellText(c)));
    const width = Math.max(0, ...rows.map(r => r.length), h ? h.labels.length : 0);
    const types = h ? promoteVdate(h.types) : [];
    const cols = Array.from({ length: width }, (_, k) => ({ index: k, label: h ? h.labels[k] || '' : '', type: types[k] || 'other' }));
    return { sheet: s.name, sheets: sheets.map(x => x.name), rows, headerRow: h ? h.hi : -1, cols };
  }

  return { findHeader, parseTable, readTables, workbookSheets, previewTable };
});

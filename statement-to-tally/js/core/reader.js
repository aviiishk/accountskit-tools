/* The self-adapting PDF statement reader: header and column detection, row building, strategies and scoring.
   Browser (window.STT.reader) and Node (module.exports). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./normalise.js'), require('./pdf-lines.js'));
  else (root.STT = root.STT || {}).reader = factory(root.STT.normalise, root.STT.pdfLines);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (N, L) {
  'use strict';
  const { norm, signed, parseDate, parseAmount, finalize } = N;
  const { toLines, phrases, lineText } = L;

  // ---------- column labels ----------
  // A header label without "(INR)", "(Rs.)", "(₹)", dots and case.
  const labelKey = h => norm(String(h == null ? '' : h).replace(/\((?:inr|rs\.?|₹)\s*\)/gi, ' ').replace(/[₹]/g, ' ')).toLowerCase().replace(/\.(?=\s|$)/g, '').replace(/\s+/g, ' ').trim();
  // Column types: date vdate narration ref debit credit amount drcr balance ignore, else 'other' (unknown).
  const TYPES = ['date', 'vdate', 'narration', 'ref', 'debit', 'credit', 'amount', 'drcr', 'balance', 'ignore'];
  function classify(h) {
    const s = labelKey(h);
    if (!s) return null;
    if (/^(s\.?\s?no|sl\.?\s?no|sr\.?\s?no|srl|sl|sno|#|no|mode|ccy|currency|init\.?\s?br|branch|branch code|tran type|txn branch|inst type)$/.test(s)) return 'ignore';
    if (/value\s*d(ate|t)/.test(s)) return 'vdate';
    if (/balance|\bbal\b/.test(s)) return 'balance';
    if (/dr\s*\/\s*cr|^type$|txn type|cr\s*\/\s*dr|^dr cr$/.test(s)) return 'drcr';
    if (/withdraw|debit|\bdr\b|dr\.|paid out|money out/.test(s)) return 'debit';
    if (/deposit|credit|\bcr\b|cr\.|paid in|money in/.test(s)) return 'credit';
    if (/^(txn |tran |transaction |post(ing)? |trans )?date|^date|\bdate$|^dt$/.test(s)) return 'date';
    if (/chq|cheque|ref|instrument|utr|transaction id|tran id|txn id/.test(s)) return 'ref';
    if (/desc|narration|particular|details|remark/.test(s)) return 'narration';
    if (/amount|amt/.test(s)) return 'amount';
    return 'other';
  }
  const unused = t => t === 'other' || t === 'ignore';

  // A header needs a date, money (debit/credit or amount) and a balance (or, failing that, a narration).
  function isHeader(types) {
    const set = new Set(types);
    return (set.has('date') || set.has('vdate')) && (set.has('balance') || set.has('narration')) &&
      (set.has('debit') || set.has('credit') || set.has('amount'));
  }
  // How good a header is: what it lets the reader find. 0 when it is not a header.
  function headerScore(types) {
    if (!isHeader(types)) return 0;
    const set = new Set(types);
    return 10 + (set.has('balance') ? 4 : 0) + (set.has('narration') ? 2 : 0) + (set.has('debit') && set.has('credit') ? 2 : 0) +
      (set.has('amount') ? 1 : 0) + (set.has('ref') ? 1 : 0) + (set.has('date') ? 1 : 0);
  }
  // Value Date is used as the date only when there is no Txn / Tran / Post Date column.
  function promoteVdate(types) {
    if (types.includes('date')) return types;
    const k = types.indexOf('vdate');
    return types.map((t, i) => (i === k ? 'date' : t));
  }

  // ---------- header lines ----------
  // opts.columnTypes {label: type} overrides the synonym table; opts.headerLine (a line signature) forces the header.
  const lineSig = l => labelKey(lineText(l)).replace(/[^a-z0-9]+/g, ' ').trim();
  function typer(opts) {
    const ov = opts && opts.columnTypes;
    if (!ov) return classify;
    const map = {}; for (const [k, v] of Object.entries(ov)) map[labelKey(k)] = v;
    return h => map[labelKey(h)] || classify(h);
  }

  function headerFromLines(lines, i, opts) {
    const type = typer(opts);
    const forced = opts && opts.headerLine;
    if (forced && lineSig(lines[i]) !== forced) return null;
    // A header may span one or two lines ("Withdrawal" / "(Dr.)").
    const one = phrases(lines[i].items).map(p => ({ ...p, type: type(p.str) }));
    const oneScore = headerScore(one.map(p => p.type));
    const oneOk = oneScore > 0 || !!forced;
    // One line is enough unless the Balance column only appears with the next line ("Closing" / "Balance").
    if (oneOk && (one.some(p => p.type === 'balance') || forced)) return foldStacked(one, lines, i, type);
    const nextAlone = lines[i + 1] && headerScore(phrases(lines[i + 1].items).map(p => type(p.str))) > 0;
    if (lines[i + 1] && !nextAlone && Math.abs(lines[i].y - lines[i + 1].y) < lines[i].h * 2.2) {
      const both = phrases([...lines[i].items, ...lines[i + 1].items].sort((a, b) => a.x0 - b.x0));
      // re-merge vertically stacked header parts by horizontal overlap
      const merged = [];
      for (const p of both) {
        const o = merged.find(m => p.x0 < m.x1 + 2 && p.x1 > m.x0 - 2);
        if (o) { o.str += ' ' + p.str; o.x0 = Math.min(o.x0, p.x0); o.x1 = Math.max(o.x1, p.x1); }
        else merged.push({ ...p });
      }
      merged.sort((a, b) => a.x0 - b.x0);
      const typed = merged.map(p => ({ ...p, type: type(p.str) }));
      const s2 = headerScore(typed.map(p => p.type));
      if (s2 > oneScore && (!oneOk || typed.some(p => p.type === 'balance'))) return { cols: finishCols(typed), used: 2, score: s2 };
    }
    if (oneOk) return foldStacked(one, lines, i, type);
    return null;
  }

  // Header cells stacked above and below the main header line ("Tran" / "Type", "Cheque" / "Details",
  // "Value" / "Date") are folded in: lines within 1.4 line-heights that hold no amount or date.
  // A piece goes onto the column it overlaps (above → before, below → after); a piece that overlaps none
  // becomes a new column. A title line further away is never merged.
  function foldStacked(one, lines, i, type) {
    const near = l => l && Math.abs(l.y - lines[i].y) < lines[i].h * 1.4 && l.items.every(it => !parseAmount(it.str) && !parseDate(it.str));
    const above = near(lines[i - 1]), below = near(lines[i + 1]);
    const done = cols => { const c = finishCols(cols); return { cols: c, used: below ? 2 : 1, score: headerScore(c.map(x => x.type)) }; };
    if (!above && !below) return done(one);
    const cols = one.map(c => ({ ...c })), added = [], touched = new Set();
    const extra = [...(above ? phrases(lines[i - 1].items).map(p => ({ ...p, pos: -1 })) : []), ...(below ? phrases(lines[i + 1].items).map(p => ({ ...p, pos: 1 })) : [])];
    for (const p of extra) {
      const o = cols.find(c => p.x0 < c.x1 + 2 && p.x1 > c.x0 - 2);
      if (o) {
        o.str = p.pos < 0 && !added.includes(o) ? p.str + ' ' + o.str : o.str + ' ' + p.str;
        if (added.includes(o)) { o.x0 = Math.min(o.x0, p.x0); o.x1 = Math.max(o.x1, p.x1); }
        touched.add(o);
      } else { const c = { ...p }; delete c.pos; cols.push(c); added.push(c); }
    }
    // a stacked pair is only known once both parts are in ("Tran Type" = ignore, "Cheque Details" = ref, "Value Date" = vdate)
    for (const c of cols) {
      if (added.includes(c) || unused(c.type)) c.type = type(c.str);
      else if (touched.has(c)) { const t = type(c.str); if (!unused(t)) c.type = t; }
    }
    cols.sort((a, b) => a.x0 - b.x0);
    return done(cols);
  }

  // Only the first column of each kind counts; later duplicates become 'other'.
  function finishCols(cols) {
    const seen = new Set();
    const types = promoteVdate(cols.map(c => c.type));
    return cols.map((c, k) => ({ ...c, type: types[k] })).map(c => {
      const t = c.type;
      if (!unused(t) && seen.has(t)) return { ...c, type: 'other' };
      seen.add(t);
      return c;
    });
  }

  // Overlap first, otherwise the nearest column.
  function assign(item, cols) {
    let best = 0, bestScore = -Infinity;
    cols.forEach((c, k) => {
      const overlap = Math.min(item.x1, c.x1) - Math.max(item.x0, c.x0);
      const score = overlap >= 0 ? overlap + 1000 : overlap;
      if (score > bestScore) { bestScore = score; best = k; }
    });
    // Wrapped narration that drifts under an ignored or Dr/Cr column but starts before the next column to the
    // right of Narration still belongs to Narration. Never taken out of Ref; amount-like text never goes there.
    const t = cols[best].type;
    if ((unused(t) || t === 'drcr') && /[A-Za-z]{2}/.test(item.str) && !parseAmount(item.str)) {
      const n = cols.findIndex(c => c.type === 'narration');
      if (n >= 0 && n !== best) {
        const next = cols.filter(c => c.x0 > cols[n].x1 + 1).sort((a, b) => a.x0 - b.x0)[0];
        if (item.x0 >= cols[n].x0 - 8 && (!next || item.x0 < next.x0 - 2)) return n;
      }
    }
    return best;
  }

  // Header words are often centred over a column while its values are left- or right-aligned (Canara:
  // "Particulars" sits far right of the narration). Widen each column to cover the values below it that
  // overlap it, never past a neighbouring column's header.
  function widenCols(cols, lines, from) {
    const out = cols.map(c => ({ ...c, lo: c.x0, hi: c.x1 }));
    for (let i = from; i < lines.length; i++) {
      for (const it of lines[i].items) {
        let k = -1, best = 0;
        cols.forEach((c, j) => { const ov = Math.min(it.x1, c.x1) - Math.max(it.x0, c.x0); if (ov > best) { best = ov; k = j; } });
        if (k < 0) continue;
        const left = k > 0 ? cols[k - 1].x1 : -Infinity, right = k < cols.length - 1 ? cols[k + 1].x0 : Infinity;
        if (it.x0 <= left || it.x1 >= right) continue;
        out[k].lo = Math.min(out[k].lo, it.x0); out[k].hi = Math.max(out[k].hi, it.x1);
      }
    }
    for (let j = 1; j < out.length; j++) if (out[j].lo < out[j - 1].hi) { const m = (out[j].lo + out[j - 1].hi) / 2; out[j].lo = m; out[j - 1].hi = m; }
    return out.map(({ lo, hi, ...c }) => ({ ...c, x0: lo, x1: hi }));
  }

  // Lines that end the table or are not transactions (summaries, page furniture, disclaimers).
  const FOOTER = /statement generated|page \d+ of \d+|^page\s*(no\.?\s*:?\s*)?\d+|closing balance|total|carried forward|brought forward|c\/f\b|end of statement|this is a computer|computer generated|clrbal|statement summary|never share|registered office|unless the constituent|please examine|any discrepancy|\+{4}|\*\s*-{3}/i;
  const OPENING_ROW = /opening balance|balance b\/?f|brought forward|(?:^|\s)b\/f\b/i;
  // A date cut short by a wrap or a page break: "01-NOV-", "10 Sep", "12/04".
  const PARTIAL_DATE = /^\d{1,2}[-\/. ]?([A-Za-z]{3,9}|\d{1,2})[-\/. ]?$/;
  // A bare date or time fragment ("2026", "09:51:03 AM", "17/12/2026 19:05:54") is not narration.
  const DATE_TIME = /^[\d\s:\/\-.]*(?:am|pm)?$/i;

  // Decided once per statement from where the narration pieces start. Left-aligned narration (80% or more of
  // pieces start within ~3 pt of the same x: Kotak, Canara) is hard-wrapped mid-word, so pieces are glued with no
  // space (ledgers such as RAMESHKUMAR come from that). Centred or ragged narration (Federal) wraps at spaces.
  function wrapGlue(xs) {
    const b = xs.filter(isFinite).map(x => Math.round(x / 3));
    if (b.length <= 5) return '';
    const freq = {}; for (const x of b) freq[x] = (freq[x] || 0) + 1;
    const top = Math.max(...Object.keys(freq).map(k => (freq[k] || 0) + (freq[+k - 1] || 0) + (freq[+k + 1] || 0)));
    return top / b.length >= 0.8 ? '' : ' ';
  }
  const joinPieces = (parts, glue) => norm(parts.filter(Boolean).join(glue));
  // A reference at the end of the narration goes to Ref: "Chq: 000123", "Cheque No: X", "Ref: X".
  function chqToRef(r) {
    const m = r.narration.match(/\s*Chq\s*:?\s*(\d{4,})$/i) || r.narration.match(/\s*(?:Cheque\s*No\.?|Ref(?:\s*No\.?)?)\s*:\s*([A-Za-z0-9\-\/]+)$/i);
    if (m && !r.ref) { r.ref = m[1]; r.narration = r.narration.slice(0, m.index).trim(); }
  }

  // ---------- pass A: read every line once (shared by all layouts) ----------
  // Returns the dated rows with every text line that could belong to them, page by page.
  function scan(pages, opts = {}) {
    const rows = [];
    let opening = null, closingStmt = null, cols = null, summaryNext = false, headers = 0, unread = 0;
    const allText = [], pageInfo = [];
    let firstHeader = null;
    for (let p = 0; p < pages.length; p++) {
      const lines = Array.isArray(pages[p]) ? toLines(pages[p]) : pages[p].lines;
      let inTable = false, lastY = null, lastRow = null;
      const info = { rows: [], conts: [], ends: [], open: false, firstY: null, firstH: null, headerY: null };
      pageInfo.push(info);
      const nk = () => cols.findIndex(c => c.type === 'narration');
      const cellsOf = l => {
        const cells = cols.map(() => []);
        const k0 = nk();
        let nx = Infinity;
        for (const it of l.items) { const k = assign(it, cols); cells[k].push(it.str); if (k === k0 && it.x0 < nx) nx = it.x0; }
        const get = t => { const k = cols.findIndex(c => c.type === t); return k < 0 ? '' : norm(cells[k].join(' ')); };
        get.nx = nx;
        return get;
      };
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const text = lineText(line);
        allText.push(text);
        // HDFC: summary at the end, "Opening Balance Dr Count Cr Count Debits Credits Closing Bal", then the numbers.
        if (summaryNext) {
          summaryNext = false;
          const nums = (text.match(/-?[\d,]+\.\d{2}(?:\s*(?:Cr|Dr))?/gi) || []).map(parseAmount).filter(Boolean);
          if (nums.length >= 2) { if (opening == null) opening = signed(nums[0]); closingStmt = signed(nums[nums.length - 1]); }
          continue;
        }
        if (/opening balance.*\bdr\s*count/i.test(text)) { summaryNext = true; inTable = false; lastRow = null; info.open = false; continue; }
        // SBI: "Balance as on 1 Sep 2023 : 7,669.92" above the table.
        if (opening == null && !rows.length) {
          const m = text.match(/balance as on\b[^:]*:\s*(-?[\d,]+(?:\.\d+)?\s*(?:\(?(?:cr|dr)\)?)?)/i);
          const b = m && parseAmount(m[1]);
          if (b) { opening = signed(b); continue; }
        }
        const hdr = headerFromLines(lines, i, opts);
        if (hdr) {
          headers++;
          cols = widenCols(hdr.cols, lines, i + hdr.used);
          if (!firstHeader) firstHeader = { header: cols.map(c => c.str).join(' | '), after: lines.slice(i + hdr.used, i + hdr.used + 5).map(lineText) };
          inTable = true; i += hdr.used - 1; lastY = lines[i].y; lastRow = null; info.open = true; info.ends.push(lines[i].y); info.headerY = lines[i].y; continue;
        }
        if (!cols) continue;
        const get = cellsOf(line);
        let dateStr = get('date');
        // A date split over two lines: "01-NOV-" / "2026" (Federal), "10 Sep" / "2023" (SBI).
        if (!parseDate(dateStr, opts.dateOrder) && PARTIAL_DATE.test(dateStr) && lines[i + 1]) {
          const y = cellsOf(lines[i + 1])('date');
          if (/^\d{4}\b/.test(y)) dateStr += (/[-\/.]$/.test(dateStr) ? '' : ' ') + y.slice(0, 4);
        }
        let date = parseDate(dateStr, opts.dateOrder);
        // Still no date but an amount (the date's second half is on the next page): use the value date.
        if (!date && cols.some(c => c.type === 'vdate')) {
          const vd = parseDate(get('vdate'), opts.dateOrder);
          if (vd && (parseAmount(get('debit')) || parseAmount(get('credit')) || parseAmount(get('amount')))) date = vd;
        }
        const narr = get('narration');
        const gap = lastY == null ? 0 : lastY - line.y;
        if (OPENING_ROW.test(text) && !date) {
          const b = parseAmount(get('balance')) || parseAmount(text.split(/\s+/).pop());
          if (b && opening == null) opening = signed(b);
          lastY = line.y; inTable = true; info.open = true; info.ends.push(line.y); continue;
        }
        if (/closing balance/i.test(text)) {
          const b = parseAmount(get('balance')) || parseAmount(text.split(/\s+/).pop());
          if (b) closingStmt = signed(b);
          inTable = false; info.open = false; info.ends.push(line.y); continue;
        }
        if (date) {
          const dr = parseAmount(get('debit')), cr = parseAmount(get('credit'));
          const amt = parseAmount(get('amount')), bal = parseAmount(get('balance'));
          const drcr = get('drcr');
          let debit = dr ? dr.value : 0, credit = cr ? cr.value : 0;
          if (!dr && !cr && amt) {
            const s = /cr|credit|dep/i.test(drcr) ? 1 : /dr|debit|wd/i.test(drcr) ? -1 : amt.sign;
            if (s > 0) credit = amt.value; else debit = amt.value;
          }
          // A dated B/F or opening-balance row carries the opening balance, not a transaction.
          if (!debit && !credit && bal && OPENING_ROW.test(text)) { if (opening == null) opening = signed(bal); lastY = line.y; inTable = true; info.open = true; continue; }
          if (!debit && !credit && !bal) { lastY = line.y; continue; }
          lastRow = {
            date, narration: narr, ref: get('ref'), debit, credit,
            balance: bal ? signed(bal) : null,
            page: p + 1, unsigned: !!(amt && !dr && !cr && !amt.sign && !drcr),
            _y: line.y, _x: get.nx, _below: [], _belowRef: []
          };
          if (info.firstY == null) { info.firstY = line.y; info.firstH = line.h; }
          rows.push(lastRow); info.rows.push(lastRow); inTable = true; info.open = true; lastY = line.y;
          continue;
        }
        const foot = FOOTER.test(text);
        const ref = get('ref');
        const onlyText = !parseAmount(get('debit')) && !parseAmount(get('credit')) && !parseAmount(get('balance'));
        // a transaction line whose date could not be read (a wrong date format, a missing Date column)
        if (!foot && info.open && parseAmount(get('balance')) && (parseAmount(get('debit')) || parseAmount(get('credit')) || parseAmount(get('amount'))) && /\d/.test(dateStr)) unread++;
        if (info.open && !foot && onlyText && (narr || ref)) info.conts.push({ y: line.y, h: line.h, narr, ref, x: get.nx, first: !info.rows.length && !!narr && !DATE_TIME.test(narr) });
        // continuation line of the previous row (layout "top")
        if (lastRow && inTable && gap < line.h * 2.6 && !foot && onlyText) {
          if (narr) lastRow._below.push({ s: narr, x: get.nx, y: line.y });
          if (ref) lastRow._belowRef.push(ref);
          lastY = line.y; continue;
        }
        if (foot || !onlyText) info.ends.push(line.y);
        if (foot) info.open = false;
        if (foot || !onlyText || gap > line.h * 4) { inTable = false; lastRow = null; }
      }
    }
    return { rows, pageInfo, opening, closingStmt, allText, firstHeader, headers, unread };
  }

  // Layout "centred" when, on most pages with rows, narration text sits above the first dated line
  // (within 6 line-heights, after the header or opening line, bare date/time fragments ignored).
  function detectLayout(s) {
    const withRows = s.pageInfo.filter(pi => pi.rows.length);
    const above = withRows.filter(pi => pi.conts.some(c => c.first && c.y - pi.firstY <= pi.firstH * 6)).length;
    return withRows.length > 0 && above >= Math.max(1, withRows.length / 2) ? 'centred' : 'top';
  }

  // Centred layout: which dated row owns each text line of a page. Returns [[cont, row|null], ...].
  // Lines above the first row go to it and lines below the last row go to that row. The lines between two
  // dated rows A (above) and B (below) are split once: at a gap clearly wider than the others (the space
  // between two rows), or else so that A's block reaches as far below its date as above it (the date sits in
  // the middle of its cell, which may hold a blank line before a "Chq" line). The nearest date alone fails when a long block sits next to a one-line row.
  // A header, opening-balance, footer or total line between them is a hard split.
  function centredOwners(pi) {
    const rows = pi.rows.slice().sort((a, b) => b._y - a._y);
    const conts = pi.conts.slice().sort((a, b) => b.y - a.y);
    const out = [];
    const between = (lo, hi) => pi.ends.some(y => y > lo && y < hi);
    let ci = 0;
    // above the first row
    const above0 = [];
    while (ci < conts.length && conts[ci].y > rows[0]._y) above0.push(conts[ci++]);
    for (const c of above0) out.push([c, between(rows[0]._y, c.y) ? null : rows[0]]);
    const reach = (row, list) => list.length ? Math.max(...list.map(c => c.y)) - row._y : 0;
    let aboveA = reach(rows[0], above0.filter(c => !between(rows[0]._y, c.y)));
    for (let k = 0; k < rows.length; k++) {
      const A = rows[k], B = rows[k + 1];
      const seg = [];
      while (ci < conts.length && (!B || conts[ci].y > B._y)) { const c = conts[ci++]; if (c.y < A._y) seg.push(c); else out.push([c, A]); }
      if (!B) { for (const c of seg) out.push([c, between(c.y, A._y) ? null : A]); break; }
      // a hard end between them: above the first end is A's, below the last end is B's, in between nobody's
      const hard = pi.ends.filter(y => y < A._y && y > B._y);
      if (hard.length) {
        const top = Math.max(...hard), low = Math.min(...hard);
        for (const c of seg) out.push([c, c.y > top ? A : c.y < low ? B : null]);
        aboveA = reach(B, seg.filter(c => c.y < low));
        continue;
      }
      const split = splitSegment(A, seg, B, aboveA);
      seg.forEach((c, j) => out.push([c, j < split ? A : B]));
      aboveA = reach(B, seg.slice(split));
    }
    return out;
  }
  // How many of the lines between A and B (top to bottom) belong to A. aboveA: how far A's block reaches above it.
  function splitSegment(A, seg, B, aboveA) {
    const n = seg.length;
    if (!n) return 0;
    const ys = [A._y, ...seg.map(c => c.y), B._y];
    const gaps = ys.slice(1).map((y, j) => ys[j] - y);
    const order = gaps.map((g, j) => [g, j]).sort((a, b) => b[0] - a[0]);
    const h = Math.max(1, ...seg.map(c => c.h || 0));
    // a clear row gap: wider than every other gap by a fifth and by at least a quarter of a line
    if (gaps.length > 1 && order[0][0] >= order[1][0] * 1.2 && order[0][0] - order[1][0] >= h * 0.25) return order[0][1];
    // no clear gap: keep A centred on its date; on a tie the nearer date wins
    let best = 0, bestCost = Infinity;
    for (let k = 0; k <= n; k++) {
      const below = k ? A._y - seg[k - 1].y : 0;
      const near = seg.reduce((m, c, j) => m + ((j < k) !== (A._y - c.y <= c.y - B._y) ? 1 : 0), 0);
      const cost = Math.abs(below - aboveA) + near * 1e-3;
      if (cost < bestCost - 1e-9) { bestCost = cost; best = k; }
    }
    return best;
  }

  // ---------- pass B: give each text line to a row, join narration ----------
  // opts.layout 'auto' | 'top' | 'centred'; opts.join 'auto' | 'none' | 'space'.
  function assemble(s, opts = {}) {
    const layout = opts.layout && opts.layout !== 'auto' ? opts.layout : detectLayout(s);
    const rows = s.rows.map(r => ({ ...r }));
    const byOrig = new Map(s.rows.map((r, i) => [r, rows[i]]));
    const parts = new Map(), refs = new Map();
    let orphans = 0;
    for (const r of rows) { parts.set(r, [{ y: r._y, s: r.narration, x: r._x }]); refs.set(r, [{ y: r._y, s: r.ref }]); }
    if (layout === 'centred') {
      for (const pi of s.pageInfo) {
        if (!pi.rows.length) continue;
        for (const [c, best] of centredOwners(pi)) {
          if (!best || Math.abs(best._y - c.y) > c.h * 6) { if (c.narr) orphans++; continue; }
          const r = byOrig.get(best);
          if (c.narr) parts.get(r).push({ y: c.y, s: c.narr, x: c.x });
          if (c.ref) refs.get(r).push({ y: c.y, s: c.ref });
        }
      }
      for (const m of [parts, refs]) for (const list of m.values()) list.sort((a, b) => b.y - a.y);
    } else {
      for (const orig of s.rows) {
        const r = byOrig.get(orig);
        for (const b of orig._below) parts.get(r).push(b);
        for (const x of orig._belowRef) refs.get(r).push({ s: x });
      }
      // Text above the first dated line of the first page has no row in this layout. (On later pages it is
      // usually the rest of the previous page's last row, so it is not counted.)
      const p1 = s.pageInfo.find(pi => pi.rows.length);
      if (p1) orphans += p1.conts.filter(c => c.first).length;
    }
    const glue = opts.join === 'none' ? '' : opts.join === 'space' || opts.joinWithSpace ? ' ' : wrapGlue(rows.flatMap(r => parts.get(r).filter(x => x.s).map(x => x.x)));
    for (const r of rows) {
      r.narration = joinPieces(parts.get(r).map(x => x.s), glue);
      r.ref = norm(refs.get(r).map(x => x.s).join(''));
      chqToRef(r);
      delete r._y; delete r._x; delete r._below; delete r._belowRef;
    }
    return { rows, layout, join: glue === ' ' ? 'space' : 'none', orphans, empty: rows.filter(r => !r.narration).length };
  }

  // One reading with fixed options. Returns {rows, opening, closing, meta, warnings, score, debug?}.
  function parsePdfPages(pages, opts = {}) {
    const s = scan(pages, opts);
    return build(s, opts);
  }
  function build(s, opts) {
    const a = assemble(s, opts);
    const meta = detectMeta(s.allText.join('\n'));
    const res = finalize(a.rows, s.opening, s.closingStmt, meta, { swap: opts.swap });
    res.layout = a.layout; res.join = a.join;
    // narration that found no row, and rows with no narration, count against a reading
    res.score.penalties += a.orphans + a.empty;
    res.score.value -= a.orphans + a.empty;
    addUnread(res, s.unread);
    if (!a.rows.length) {
      res.debug = s.firstHeader || { header: '', after: [] };
      res.reason = !s.headers ? 'No header found' : 'Header found but no dated rows';
    }
    return res;
  }

  // Lines with amounts and a date-like cell that did not read as a date are rows the reading lost: they count in
  // the total as rows that do not match, so "Month first" on a day-first statement cannot score 100%.
  function addUnread(res, unread) {
    if (!unread) return res;
    const sc = res.score, n = res.rows.length;
    sc.unread = unread; sc.total += unread;
    sc.value = Math.round((sc.ok / sc.total) * 1000 + n - sc.penalties);
    return res;
  }

  // ---------- strategies ----------
  // Runs the saved bank profile (if any), then auto, then layout=top and layout=centred, and keeps the best
  // score. pages: item arrays per page. profile: {headerLine, columnTypes, layout, join, dateOrder, swap}.
  // Result: {rows, opening, closing, meta, warnings, score:{ok,total,value,penalties}, strategy, options, reason?}
  const READ_KEYS = ['headerLine', 'columnTypes', 'layout', 'join', 'dateOrder', 'swap'];
  function readOptions(o) { const out = {}; for (const k of READ_KEYS) if (o && o[k] != null && o[k] !== 'auto' && o[k] !== false) out[k] = o[k]; return out; }
  function readStatement(pages, profile, extra = {}) {
    const lined = pages.map(p => ({ lines: Array.isArray(p) ? toLines(p) : p.lines }));
    const cands = [];
    if (profile) cands.push(['profile', readOptions(profile)]);
    cands.push(['auto', {}], ['top', { layout: 'top' }], ['centred', { layout: 'centred' }]);
    if (extra.options) cands.unshift(['manual', readOptions(extra.options)]);
    const scans = new Map();
    let best = null;
    for (const [name, o] of cands) {
      // pass A depends only on how the header and dates are read
      const key = JSON.stringify([o.headerLine, o.columnTypes, o.dateOrder]);
      if (!scans.has(key)) scans.set(key, scan(lined, o));
      const res = build(scans.get(key), o);
      res.strategy = name; res.options = { ...o, layout: res.layout, join: o.join || 'auto' };
      // a manual reading always wins; otherwise strictly better than what came before
      if (!best || (name !== 'manual' && best.strategy !== 'manual' && better(res, best))) best = res;
      if (name === 'manual') break;
    }
    best.accept = best.score.total === 0 ? 'mapping' : best.score.ok === best.score.total ? 'silent' : best.score.ok >= best.score.total * 0.9 ? 'review' : 'mapping';
    if (best.score.total && best.score.ok < best.score.total && !best.reason) best.reason = "Balances don't add up";
    return best;
  }
  // Strictly better reading. Equal balance scores are common (the layouts move narration, not amounts), so a tie
  // goes to the reading whose narrations look like narrations (see narrationQuality); a full tie keeps the earlier
  // candidate (profile, then auto).
  function better(a, b) {
    if (a.score.value !== b.score.value) return a.score.value > b.score.value;
    if (a.rows.length && b.rows.length) {
      const qa = a.quality != null ? a.quality : (a.quality = narrationQuality(a.rows));
      const qb = b.quality != null ? b.quality : (b.quality = narrationQuality(b.rows));
      if (qa !== qb) return qa > qb;
    }
    return false;
  }
  // How many rows' narrations look whole, bank-agnostic: the narration starts with a word that starts many
  // narrations of the statement (UPI, NEFT, IMPS, BY TRANSFER...) or with a known special-ledger / party shape,
  // and does not start with a broken fragment (a lone letter, digits, "/" or the tail of a date or time).
  function narrationQuality(rows) {
    const lead = r => { const m = String(r.narration || '').match(/^[A-Za-z]{2,}/); return m ? m[0].toUpperCase() : ''; };
    const freq = {};
    for (const r of rows) { const w = lead(r); if (w) freq[w] = (freq[w] || 0) + 1; }
    const P = partyModule();
    let q = 0;
    for (const r of rows) {
      const n = String(r.narration || '');
      if (!n) continue;
      const w = lead(r);
      if (w && freq[w] >= 2) q++;
      if (/^(?:[\d\/:.\-]|[A-Za-z][\/\-:])/.test(n)) q--;
      if (P) { const x = P.extractParty(n); if (x && (x.ledger || x.party)) q++; }
    }
    return q;
  }
  // party.js is optional here (loaded after this file in the page, and in Node on demand).
  function partyModule() {
    if (typeof module === 'object' && module.exports) { try { return require('./party.js'); } catch (e) { return null; } }
    const g = typeof globalThis !== 'undefined' ? globalThis : this;
    return g && g.STT && g.STT.party || null;
  }

  // ---------- statement details ----------
  const IFSC_BANKS = { IBKL: 'IDBI Bank', KKBK: 'Kotak Mahindra Bank', HDFC: 'HDFC Bank', ICIC: 'ICICI Bank', SBIN: 'State Bank of India', UTIB: 'Axis Bank', PUNB: 'Punjab National Bank', BARB: 'Bank of Baroda', CNRB: 'Canara Bank', UBIN: 'Union Bank of India', IDIB: 'Indian Bank', YESB: 'Yes Bank', INDB: 'IndusInd Bank', IDFB: 'IDFC First Bank', FDRL: 'Federal Bank', BKID: 'Bank of India', IOBA: 'Indian Overseas Bank', MAHB: 'Bank of Maharashtra', CBIN: 'Central Bank of India', UCBA: 'UCO Bank', PSIB: 'Punjab & Sind Bank', AUBL: 'AU Small Finance Bank', RATN: 'RBL Bank', KARB: 'Karnataka Bank', SIBL: 'South Indian Bank', TMBL: 'Tamilnad Mercantile Bank', CIUB: 'City Union Bank', KVBL: 'Karur Vysya Bank', DBSS: 'DBS Bank', SCBL: 'Standard Chartered', HSBC: 'HSBC', ESFB: 'Equitas SFB', UJVN: 'Ujjivan SFB', JAKA: 'Jammu & Kashmir Bank', DLXB: 'Dhanlaxmi Bank', CSBK: 'CSB Bank', BDBL: 'Bandhan Bank' };
  const BANK_FOOTERS = [[/generated through PNB ONE/i, 'Punjab National Bank'], [/\bBOB World\b/i, 'Bank of Baroda'], [/Statement of Axis Account No/i, 'Axis Bank']];
  // Longer names first: "Union Bank of India" before "Bank of India", "Indian Overseas Bank" before "Indian Bank".
  const BANK_NAMES = [
    [/state bank of india/i, 'State Bank of India'], [/union bank of india/i, 'Union Bank of India'], [/central bank of india/i, 'Central Bank of India'],
    [/punjab national bank/i, 'Punjab National Bank'], [/punjab & sind bank|punjab and sind bank/i, 'Punjab & Sind Bank'], [/bank of baroda/i, 'Bank of Baroda'],
    [/bank of maharashtra/i, 'Bank of Maharashtra'], [/indian overseas bank/i, 'Indian Overseas Bank'], [/hdfc bank/i, 'HDFC Bank'], [/icici bank/i, 'ICICI Bank'],
    [/axis bank/i, 'Axis Bank'], [/kotak mahindra/i, 'Kotak Mahindra Bank'], [/canara bank/i, 'Canara Bank'], [/idbi bank/i, 'IDBI Bank'],
    [/idfc first/i, 'IDFC First Bank'], [/indusind/i, 'IndusInd Bank'], [/federal bank/i, 'Federal Bank'], [/au small finance/i, 'AU Small Finance Bank'],
    [/bandhan bank/i, 'Bandhan Bank'], [/dhanlaxmi bank/i, 'Dhanlaxmi Bank'], [/jammu (?:&|and) kashmir bank|j ?& ?k bank/i, 'Jammu & Kashmir Bank'], [/\bcsb bank\b/i, 'CSB Bank'],
    [/\byes bank\b/i, 'Yes Bank'], [/\buco bank\b/i, 'UCO Bank'], [/\bindian bank\b/i, 'Indian Bank'], [/\bbank of india\b/i, 'Bank of India']
  ];

  function detectMeta(text) {
    const meta = {};
    let m;
    if ((m = text.match(/IFSC(?:\s*Code)?\s*[:\-]?\s*([A-Z]{4}0[A-Z0-9]{6})/i))) { meta.ifsc = m[1].toUpperCase(); meta.bank = IFSC_BANKS[meta.ifsc.slice(0, 4)] || ''; }
    if ((m = text.match(/A\/?c(?:count)?\.?\s*(?:No|Number)\.?\s*[:\-]?\s*([0-9X*x]{6,20})/i))) meta.account = m[1];
    const first = text.split('\n').map(norm).filter(Boolean);
    // Bank from a known footer, the bank's name near the top, or an IFSC near the top.
    if (!meta.bank) {
      const top = first.slice(0, 40).join('\n');
      const hit = BANK_FOOTERS.find(([re]) => re.test(text)) || BANK_NAMES.find(([re]) => re.test(top));
      if (hit) meta.bank = hit[1];
      else if ((m = top.match(/\b([A-Z]{4})0[A-Z0-9]{6}\b/)) && IFSC_BANKS[m[1]]) { meta.bank = IFSC_BANKS[m[1]]; meta.ifsc = meta.ifsc || m[0]; }
    }
    // "Name : ABC TRADERS : City / Branch Road", else the first line that looks like a name.
    if ((m = text.match(/^\s*(?:account |a\/c |customer )?name\s*:\s*:?\s*([^:\n]+?)\s*(?::|$)/im))) { meta.holder = norm(m[1]); return meta; }
    const nameLine = first.find(l => /^(mr\.?|mrs\.?|ms\.?|m\/s\.?)?\s*[A-Za-z][A-Za-z .&]{2,40}$/.test(l) && !/statement|account|bank|branch|savings|current|address|customer|date|period/i.test(l));
    if (nameLine) meta.holder = nameLine.replace(/^(name|a\/c name|account name|customer name)\s*[:\-]?\s*/i, '');
    return meta;
  }

  // About n lines as the reader sees them, for the mapping screen: a few lines of context, then the header
  // (the first one found, or opts.headerLine) and what follows it. cols: the header's columns with their types
  // (after opts.columnTypes), x0/x1 widened over the values as the reader uses them. headerIndex: the header's
  // position in lines (-1 when none was found). width: the widest line, in PDF points.
  function previewLines(pages, n = 40, opts = {}) {
    const all = [];
    let cols = null, hi = -1;
    for (let p = 0; p < pages.length && all.length < 400; p++) {
      const lines = Array.isArray(pages[p]) ? toLines(pages[p]) : pages[p].lines;
      for (let i = 0; i < lines.length; i++) {
        let hdr = null;
        if (!cols) {
          hdr = headerFromLines(lines, i, opts);
          if (hdr) { cols = widenCols(hdr.cols, lines, i + hdr.used); hi = all.length; }
        }
        all.push({ page: p + 1, y: lines[i].y, h: lines[i].h, sig: lineSig(lines[i]), text: lineText(lines[i]), header: !!hdr, items: lines[i].items.map(it => ({ x0: it.x0, x1: it.x1, str: it.str })) });
      }
      if (cols && all.length - hi >= n) break;
    }
    const start = hi < 0 ? 0 : Math.max(0, hi - 6);
    const lines = all.slice(start, start + n);
    const width = Math.max(1, ...lines.flatMap(l => l.items.map(it => it.x1)));
    return { lines, cols: (cols || []).map(c => ({ str: c.str, type: c.type || 'other', x0: c.x0, x1: c.x1 })), headerIndex: hi < 0 ? -1 : hi - start, width };
  }

  return {
    TYPES, labelKey, classify, isHeader, headerScore, promoteVdate, headerFromLines, finishCols, widenCols, assign, lineSig,
    FOOTER, OPENING_ROW, wrapGlue, chqToRef, scan, assemble, centredOwners, detectLayout, parsePdfPages, readStatement, readOptions, narrationQuality,
    IFSC_BANKS, BANK_NAMES, detectMeta, previewLines, addUnread
  };
});

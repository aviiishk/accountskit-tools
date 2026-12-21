/* Statement parsing and Tally XML building. Runs in the browser and in Node. */
(function (root) {
  'use strict';

  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

  // ---------- small helpers ----------
  const pad = n => String(n).padStart(2, '0');
  const norm = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

  function parseDate(s) {
    s = norm(s).replace(/,/g, ' ').replace(/\s+/g, ' ');
    if (!s) return null;
    let m, d, mo, y;
    if ((m = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
    else if ((m = s.match(/^(\d{1,2})[-\/. ](\d{1,2})[-\/. ](\d{2,4})\b/))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
    else if ((m = s.match(/^(\d{1,2})[-\/. ]?([A-Za-z]{3,9})[-\/. ,]*(\d{2,4})\b/))) { d = +m[1]; mo = MONTHS[m[2].slice(0, 4).toLowerCase()] || MONTHS[m[2].slice(0, 3).toLowerCase()]; y = +m[3]; }
    else if ((m = s.match(/^([A-Za-z]{3,9})[-\/. ](\d{1,2})[-\/. ,]+(\d{2,4})\b/))) { mo = MONTHS[m[1].slice(0, 3).toLowerCase()]; d = +m[2]; y = +m[3]; }
    else return null;
    if (y < 100) y += 2000;
    if (!mo || mo > 12 || !d || d > 31 || y < 1990 || y > 2100) return null;
    return `${y}-${pad(mo)}-${pad(d)}`;
  }

  // Returns {value, sign} or null. sign: -1 for Dr / negative, +1 for Cr, 0 unknown.
  function parseAmount(s) {
    s = norm(s);
    if (!s || /^[-–—]+$/.test(s)) return null;
    let sign = 0;
    if (/\b(dr|debit)\.?$/i.test(s)) sign = -1;
    if (/\b(cr|credit)\.?$/i.test(s)) sign = 1;
    let t = s.replace(/\b(dr|cr|debit|credit)\.?$/i, '').replace(/(INR|Rs\.?|₹)/gi, '').replace(/[,\s]/g, '');
    let neg = false;
    if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
    if (/^-/.test(t)) { neg = true; t = t.slice(1); }
    if (/-$/.test(t)) { neg = true; t = t.slice(0, -1); }
    if (t.startsWith('+')) t = t.slice(1);
    if (!/^\d+(\.\d+)?$/.test(t)) return null;
    if (neg) sign = -1;
    return { value: +t, sign };
  }

  // Classify a column header phrase.
  function classify(h) {
    const s = norm(h).toLowerCase();
    if (!s) return null;
    if (/value\s*d(ate|t)/.test(s)) return 'vdate';
    if (/balance|bal\b/.test(s)) return 'balance';
    if (/dr\s*\/\s*cr|^type$|txn type|cr\s*\/\s*dr/.test(s)) return 'drcr';
    if (/withdraw|debit|\bdr\b|dr\.|paid out|money out/.test(s)) return 'debit';
    if (/deposit|credit|\bcr\b|cr\.|paid in|money in/.test(s)) return 'credit';
    if (/^(txn |tran |transaction |post(ing)? |trans )?date|^date|\bdate$|^dt$/.test(s)) return 'date';
    if (/chq|cheque|ref|instrument|utr/.test(s)) return 'ref';
    if (/desc|narration|particular|details|remark/.test(s)) return 'narration';
    if (/^amount|amt/.test(s)) return 'amount';
    return 'other';
  }

  function isHeader(types) {
    const set = new Set(types);
    return set.has('date') && (set.has('balance') || set.has('narration')) &&
      (set.has('debit') || set.has('credit') || set.has('amount'));
  }

  // ---------- PDF text → lines ----------
  // items: [{x0,x1,y,h,str}] for one page. Groups into lines sorted top→bottom.
  function toLines(items) {
    const its = items.filter(i => i.str && i.str.trim()).sort((a, b) => b.y - a.y || a.x0 - b.x0);
    const lines = [];
    for (const it of its) {
      const tol = Math.max(1.5, it.h * 0.35);
      let line = lines.find(l => Math.abs(l.y - it.y) <= tol);
      if (!line) { line = { y: it.y, h: it.h, items: [] }; lines.push(line); }
      line.items.push(it);
      line.h = Math.max(line.h, it.h);
    }
    lines.sort((a, b) => b.y - a.y);
    for (const l of lines) l.items.sort((a, b) => a.x0 - b.x0);
    return lines;
  }

  // Merge neighbouring items into phrases (for headers).
  function phrases(items) {
    const out = [];
    for (const it of items) {
      const last = out[out.length - 1];
      if (last && it.x0 - last.x1 < Math.max(3, it.h * 0.45)) { last.str += ' ' + it.str; last.x1 = Math.max(last.x1, it.x1); }
      else out.push({ x0: it.x0, x1: it.x1, str: it.str, h: it.h });
    }
    return out.map(p => ({ ...p, str: norm(p.str) }));
  }

  function headerFromLines(lines, i) {
    // A header may span one or two lines ("Withdrawal" / "(Dr.)").
    const one = phrases(lines[i].items).map(p => ({ ...p, type: classify(p.str) }));
    if (isHeader(one.map(p => p.type))) {
      // Some headers have two-line cells around the main line ("Tran / Type", "Cheque / Details"). Fold them in.
      const near = l => l && Math.abs(l.y - lines[i].y) < lines[i].h * 1.4 && l.items.every(it => !parseAmount(it.str) && !parseDate(it.str));
      const extra = [], used = near(lines[i + 1]) ? 2 : 1;
      if (near(lines[i - 1])) extra.push(...phrases(lines[i - 1].items));
      if (used === 2) extra.push(...phrases(lines[i + 1].items));
      const cols = one.map(c => ({ ...c }));
      const added = [];
      for (const p of extra.sort((a, b) => a.x0 - b.x0)) {
        const o = cols.find(c => p.x0 < c.x1 + 2 && p.x1 > c.x0 - 2);
        if (o) { o.str += ' ' + p.str; if (added.includes(o)) o.type = classify(o.str); }
        else { const c = { ...p, type: classify(p.str) }; cols.push(c); added.push(c); }
      }
      // A stacked pair like "Tran"+"Type" is only known once both parts are in.
      for (const c of added) c.type = classify(c.str);
      cols.sort((a, b) => a.x0 - b.x0);
      return { cols: finishCols(cols, lines, i), used };
    }
    const nextAlone = lines[i + 1] && isHeader(phrases(lines[i + 1].items).map(p => classify(p.str)));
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
      const typed = merged.map(p => ({ ...p, type: classify(p.str) }));
      if (isHeader(typed.map(p => p.type))) return { cols: finishCols(typed, lines, i), used: 2 };
    }
    return null;
  }

  function finishCols(cols, lines, i) {
    // Only the first column of each kind counts; later duplicates become 'other'.
    const seen = new Set();
    return cols.map(c => {
      const t = c.type;
      if (t !== 'other' && seen.has(t)) return { ...c, type: 'other' };
      seen.add(t);
      return c;
    });
  }

  function assign(item, cols) {
    let best = 0, bestScore = -Infinity;
    cols.forEach((c, k) => {
      const overlap = Math.min(item.x1, c.x1) - Math.max(item.x0, c.x0);
      const score = overlap >= 0 ? overlap + 1000 : overlap; // overlap wins, else nearest gap
      if (score > bestScore) { bestScore = score; best = k; }
    });
    // Narration is left-aligned and wide: wrapped text that drifts under an unlabelled or
    // minor column ("Tran Type", "Dr/Cr") but starts before the next column still belongs to it.
    const t = cols[best].type;
    if ((t === 'other' || t === 'drcr' || t === 'ref') && /[A-Za-z]{2}/.test(item.str) && !parseAmount(item.str)) {
      const n = cols.findIndex(c => c.type === 'narration');
      if (n >= 0 && n !== best) {
        const next = cols.slice().sort((a, b) => a.x0 - b.x0).find(c => c.x0 > cols[n].x1 + 1);
        if (item.x0 >= cols[n].x0 - 8 && (!next || item.x0 < next.x0 - 2) && t !== 'ref') return n;
      }
    }
    return best;
  }

  const FOOTER = /statement generated|page \d+ of \d+|^page\s*\d+|closing balance|total|carried forward|brought forward|end of statement|this is a computer/i;

  // pages: array of item arrays. Returns {rows, opening, closing, meta, warnings}
  function parsePdfPages(pages, opts = {}) {
    const join = opts.joinWithSpace ? ' ' : '';
    const rows = [];
    let opening = null, closingStmt = null, cols = null;
    const allText = [], allAnchors = [];
    for (let p = 0; p < pages.length; p++) {
      const lines = toLines(pages[p]);
      // Pass 1: classify every line of the page.
      const recs = []; // {kind:'row'|'text'|'end', y, h, row?, narr?, ref?}
      let started = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const text = line.items.map(it => it.str).join(' ');
        allText.push(text);
        const hdr = headerFromLines(lines, i);
        if (hdr) { cols = hdr.cols; i += hdr.used - 1; recs.push({ kind: 'end', y: lines[i].y, h: line.h }); started = true; continue; }
        if (!cols) continue;
        const cells = cols.map(() => []);
        let nx = Infinity; const nk = cols.findIndex(c => c.type === 'narration');
        for (const it of line.items) { const k = assign(it, cols); cells[k].push(it.str); if (k === nk && it.x0 < nx) nx = it.x0; }
        const get = t => { const k = cols.findIndex(c => c.type === t); return k < 0 ? '' : norm(cells[k].join(' ')); };
        let date = parseDate(get('date'));
        if (!date && /^\d{1,2}[-\/. ]?([A-Za-z]{3,9}|\d{1,2})[-\/. ]?$/.test(get('date')) && lines[i + 1]) {
          // date broken over two lines, e.g. "01-NOV-" / "2026" (Federal Bank)
          const nx = lines[i + 1], nc = cols.map(() => []);
          for (const it of nx.items) nc[assign(it, cols)].push(it.str);
          const k = cols.findIndex(c => c.type === 'date');
          if (k >= 0) date = parseDate(get('date') + norm(nc[k].join(' ')));
        }
        if (!date) {
          // no usable transaction date on this line (missing, or its second half is on the next page): use the value date
          const vd = parseDate(get('vdate'));
          if (vd && (parseAmount(get('debit')) || parseAmount(get('credit')) || parseAmount(get('amount')))) date = vd;
        }
        if (/opening balance|balance b\/?f|brought forward/i.test(text) && !date) {
          const b = parseAmount(get('balance')) || parseAmount(text.split(/\s+/).pop());
          if (b && opening == null) opening = b.sign < 0 ? -b.value : b.value;
          recs.push({ kind: 'end', y: line.y, h: line.h }); started = true; continue;
        }
        if (/closing balance/i.test(text)) {
          const b = parseAmount(get('balance')) || parseAmount(text.split(/\s+/).pop());
          if (b) closingStmt = b.sign < 0 ? -b.value : b.value;
          recs.push({ kind: 'end', y: line.y, h: line.h }); continue;
        }
        if (date) {
          const dr = parseAmount(get('debit')), cr = parseAmount(get('credit'));
          const amt = parseAmount(get('amount')), bal = parseAmount(get('balance'));
          const drcr = get('drcr');
          let debit = dr ? dr.value : 0, credit = cr ? cr.value : 0;
          if (!dr && !cr && amt) {
            const sg = /cr|credit|dep/i.test(drcr) ? 1 : /dr|debit|wd/i.test(drcr) ? -1 : amt.sign;
            if (sg > 0) credit = amt.value; else debit = amt.value;
          }
          if (!debit && !credit && !bal) continue;
          const row = {
            date, narration: '', ref: get('ref'), debit, credit,
            balance: bal ? (bal.sign < 0 ? -bal.value : bal.value) : null,
            page: p + 1, unsigned: !!(amt && !dr && !cr && !amt.sign && !drcr)
          };
          recs.push({ kind: 'row', y: line.y, h: line.h, row, parts: [{ y: line.y, narr: get('narration'), x: nx }] });
          started = true; continue;
        }
        if (!started) continue;
        const amounts = parseAmount(get('debit')) || parseAmount(get('credit')) || parseAmount(get('balance'));
        if (FOOTER.test(text) || amounts) { recs.push({ kind: 'end', y: line.y, h: line.h }); continue; }
        recs.push({ kind: 'text', y: line.y, h: line.h, narr: get('narration'), ref: get('ref'), x: nx });
      }
      const anchors = recs.filter(r => r.kind === 'row');
      if (!anchors.length) continue;
      // Layout: does narration start ABOVE the dated line (date centred in the block, e.g. Canara)?
      const firstA = recs.indexOf(anchors[0]);
      let k = firstA - 1, centred = false;
      while (k >= 0 && recs[k].kind === 'text') { if (recs[k].narr && recs[k].y - anchors[0].y < anchors[0].h * 6) centred = true; k--; }
      // Pass 2: give each text line to a row.
      let prev = null, prevY = null;
      for (const r of recs) {
        if (r.kind === 'row') { prev = r; prevY = r.y; continue; }
        if (r.kind === 'end') { prev = null; prevY = r.y; continue; }
        let target = null;
        if (centred) {
          let best = Infinity;
          for (const a of anchors) { const d = Math.abs(a.y - r.y); if (d < best || (d === best && a.y > r.y)) { best = d; target = a; } }
          if (best > r.h * 6) target = null;
          // never jump over an end marker (header, opening balance, footer)
          if (target) { const lo = Math.min(target.y, r.y), hi = Math.max(target.y, r.y); if (recs.some(e => e.kind === 'end' && e.y > lo && e.y < hi)) target = null; }
        } else if (prev && prevY - r.y < r.h * 2.6) target = prev;
        if (target) { target.parts.push({ y: r.y, narr: r.narr, x: r.x }); if (r.ref) target.row.ref = norm(target.row.ref + r.ref); }
        prevY = r.y;
      }
      allAnchors.push(...anchors);
    }
    // Left-aligned narration is hard-wrapped mid-word (Kotak, Canara): join the pieces directly.
    // Centred narration (Federal) wraps at spaces: join with a space. Decided once per statement.
    const xs = allAnchors.flatMap(a => a.parts).filter(q => q.narr && isFinite(q.x)).map(q => Math.round(q.x / 3));
    const freq = {}; for (const x of xs) freq[x] = (freq[x] || 0) + 1;
    const top = Math.max(0, ...Object.keys(freq).map(k => (freq[k] || 0) + (freq[+k - 1] || 0) + (freq[+k + 1] || 0)));
    const joiner = opts.joinWithSpace || (xs.length > 5 && top / xs.length < 0.8) ? ' ' : join;
    for (const a of allAnchors) {
      a.parts.sort((x, y) => y.y - x.y);
      a.row.narration = norm(a.parts.map(x => x.narr).filter(Boolean).join(joiner));
      rows.push(a.row);
    }
    const meta = detectMeta(allText.join('\n'));
    return finalize(rows, opening, closingStmt, meta);
  }

  // Fix order, infer unsigned amounts from balance, compute checks.
  function finalize(rows, opening, closingStmt, meta) {
    const warnings = [];
    for (const r of rows) {
      const m = r.narration && r.narration.match(/\s*(?:Chq|Cheque|Ref)\s*(?:No\.?)?\s*:\s*([A-Za-z0-9\-\/]+)\s*$/i);
      if (m) { if (!r.ref) r.ref = m[1]; r.narration = norm(r.narration.slice(0, m.index)); }
    }
    if (!rows.length) return { rows, opening, closing: null, meta, warnings: ['No transactions were found.'] };
    // Some banks list newest first: detect by dates going down.
    const first = rows[0].date, last = rows[rows.length - 1].date;
    if (first > last) { rows.reverse(); warnings.push('Statement was newest-first; rows were put in date order.'); }
    // Opening balance from first row when missing.
    if (opening == null && rows[0].balance != null) opening = round(rows[0].balance + rows[0].debit - rows[0].credit);
    // Use balances to fix unsigned single-amount rows.
    let prev = opening;
    for (const r of rows) {
      if (r.unsigned && prev != null && r.balance != null) {
        const amt = r.debit || r.credit;
        if (Math.abs(prev + amt - r.balance) < 0.005) { r.credit = amt; r.debit = 0; }
        else { r.debit = amt; r.credit = 0; }
      }
      delete r.unsigned;
      if (r.balance != null) prev = r.balance; else if (prev != null) prev = round(prev - r.debit + r.credit);
    }
    // Running balance check.
    let run = opening, bad = 0;
    rows.forEach((r, i) => {
      r.id = i + 1;
      if (run != null) run = round(run - r.debit + r.credit);
      r.calc = run;
      r.ok = r.balance == null || run == null || Math.abs(run - r.balance) < 0.01;
      if (!r.ok) { bad++; run = r.balance; }
    });
    if (bad) warnings.push(`${bad} row(s) do not match the running balance. Check them before export.`);
    const closing = rows[rows.length - 1].balance != null ? rows[rows.length - 1].balance : run;
    if (closingStmt != null && Math.abs(closingStmt - closing) > 0.01) warnings.push(`Closing balance on the statement (${closingStmt}) differs from the last row (${closing}).`);
    return { rows, opening, closing, meta, warnings };
  }

  const round = n => Math.round(n * 100) / 100;

  const IFSC_BANKS = { KKBK: 'Kotak Mahindra Bank', HDFC: 'HDFC Bank', ICIC: 'ICICI Bank', SBIN: 'State Bank of India', UTIB: 'Axis Bank', PUNB: 'Punjab National Bank', BARB: 'Bank of Baroda', CNRB: 'Canara Bank', UBIN: 'Union Bank of India', IDIB: 'Indian Bank', YESB: 'Yes Bank', INDB: 'IndusInd Bank', IDFB: 'IDFC First Bank', FDRL: 'Federal Bank', BKID: 'Bank of India', IOBA: 'Indian Overseas Bank', MAHB: 'Bank of Maharashtra', CBIN: 'Central Bank of India', UCBA: 'UCO Bank', PSIB: 'Punjab & Sind Bank', AUBL: 'AU Small Finance Bank', RATN: 'RBL Bank', KARB: 'Karnataka Bank', SIBL: 'South Indian Bank', TMBL: 'Tamilnad Mercantile Bank', CIUB: 'City Union Bank', KVBL: 'Karur Vysya Bank', DBSS: 'DBS Bank', SCBL: 'Standard Chartered', HSBC: 'HSBC', ESFB: 'Equitas SFB', UJVN: 'Ujjivan SFB' };

  function detectMeta(text) {
    const meta = {};
    let m;
    if ((m = text.match(/IFSC(?:\s*Code)?\s*[:\-]?\s*([A-Z]{4}0[A-Z0-9]{6})/i))) { meta.ifsc = m[1].toUpperCase(); meta.bank = IFSC_BANKS[meta.ifsc.slice(0, 4)] || ''; }
    if ((m = text.match(/A\/?c(?:count)?\.?\s*(?:No|Number)\.?\s*[:\-]?\s*([0-9X*x]{6,20})/i))) meta.account = m[1];
    if ((m = text.match(/^\s*(?:account |a\/c |customer )?name\s*:\s*:?\s*([^:\n]+?)\s*(?::|$)/im))) { meta.holder = norm(m[1]); return meta; }
    const first = text.split('\n').map(norm).filter(Boolean);
    const nameLine = first.find(l => /^(mr\.?|mrs\.?|ms\.?|m\/s\.?)?\s*[A-Za-z][A-Za-z .&]{2,40}$/.test(l) && !/statement|account|bank|branch|savings|current|address|customer|date|period/i.test(l));
    if (nameLine) meta.holder = nameLine.replace(/^(name|a\/c name|account name|customer name)\s*[:\-]?\s*/i, '');
    return meta;
  }

  // ---------- UPI / narration helpers ----------
  function partyFrom(narr) {
    // Drop a trailing IFSC that some banks glue onto the sender name.
    const s = norm(narr).replace(/([A-Za-z])([A-Z]{4}0[A-Z0-9]{6})$/, '$1').replace(/^FT\s+/i, '');
    const pats = [
      /^UPI[\/\-](?:DR|CR)[\/\-]\d+[\/\-]([^\/]+)\//i,               // UPI/DR/123/NAME/... (Canara, PNB)
      /^UPI[\/\-]([^\/]+)\//i,                                   // UPI/NAME/BANK/...
      /IMPS[\/\-]\d+[\/\-]([^\/]+)\//i,                         // Recd:IMPS/123/NAME/...
      /IMPS\/IFI\/\d+\/([^\/]+)/i,                                // Federal inward IMPS/IFI/123/NAME
      /^IFN\/\S+\s+([A-Za-z][A-Za-z .&]+?)(?=\s*\d|$)/i,           // Federal NEFT in: IFN/ref NAME 1234
      /^NFT\/\S+\s+([A-Za-z][A-Za-z .&]+?)(?=[A-Z]{4}0[A-Z0-9]{6}|\s*\d|$)/,  // Federal NEFT out: NFT/ref NAMEIFSC
      /^UPI(?:OUT|IN)\/\d+\/([^@\/]+)@/i,                         // Federal UPI: UPIOUT/123/vpa@bank
      /^(?:MB|IB|NB)\s*:\s*(?:RECEIVED FROM|SENT TO|PAID TO|TRANSFER TO|TRANSFER FROM)\s+(.+)$/i,
      /^(?:PCD|PCI|POS)[\/\-]\d+[\/\-]([^\/]+)(?:\/|$)/i,          // card spends
      /^NACH[-\/](?:\d+[-\/])?(?:DR|CR)[-\/]([^-\/]+)/i,
      /^(?:NEFT|RTGS|IMPS)[\/\- ]+(?:[A-Z0-9]*\d[A-Z0-9]*[\/\- ]+)?([A-Za-z][A-Za-z .&]{2,})/i,
      /^(?:BY TRANSFER|TO TRANSFER|TRANSFER (?:FROM|TO))[\/\- :]+([A-Za-z][A-Za-z .&]{2,})/i
    ];
    if (/IMPS\/IFO\//i.test(s)) return ''; // outward IMPS: only the IFSC and a remark, no name
    for (const re of pats) {
      const m = s.match(re);
      if (m && /^\d{10}$/.test(m[1])) return 'UPI ' + m[1]; // VPA that is only a phone number
      if (m) { const x = norm(m[1]).replace(/([-.])\s+/g, '$1').replace(/[^\w .&()\-']/g, ' ').replace(/\s+/g, ' ').trim(); if (x && !/^(null|na|n\/a|unknown|\d+)$/i.test(x)) return x; }
    }
    return '';
  }

  const api = { parseDate, parseAmount, classify, parsePdfPages, partyFrom, detectMeta };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.StmtCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

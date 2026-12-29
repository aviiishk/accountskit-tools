/* Stage H: statement details — bank, IFSC, account number, holder, period. See docs/READER-ALGORITHM.md §H.
   The bank: the IFSC's prefix, else a bank name or footer in the text, else (solve.readStatement) the bank of the
   profile saved for the layout. The holder only from labelled text or a name line outside the table.
   Bank facts (IFSC prefixes, names, footers) come from data/banks.json. Browser (window.STT.meta) and Node. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./normalise.js'), require('./data.js'));
  else (root.STT = root.STT || {}).meta = factory(root.STT.normalise, root.STT.data);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (N, DATA) {
  'use strict';
  const { norm } = N;
  const B = (DATA && DATA.banks) || { ifsc: {}, names: [], footers: [] };
  const NAMES = B.names.map(([re, n]) => [new RegExp(re, 'i'), n]);
  const FOOTERS = B.footers.map(([re, n]) => [new RegExp(re, 'i'), n]);

  // text: the statement's text outside the transaction rows (preamble first), one line per line.
  // tableText: lines inside the table (never used for the holder).
  // The statement period: "Statement period 01/04/2026 to 30/04/2026", "From: 01-Apr-2026 To: 30-Apr-2026",
  // "for the period 1 April 2026 - 30 April 2026". Day first, as the statements this tool reads are.
  const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const DATE = '(\\d{1,2}[\\/\\-. ](?:\\d{1,2}|[A-Za-z]{3,9})[\\/\\-. ,]+\\d{2,4}|\\d{4}-\\d{2}-\\d{2})';
  const PERIOD = new RegExp('(?:period|from|statement\\s+(?:date|for)|duration|between)\\s*(?:of|:|from)?\\s*:?\\s*' + DATE + '\\s*(?:to|till|until|-|–|and)\\s*:?\\s*' + DATE, 'i');
  function isoDate(s) {
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = s.match(/^(\d{1,2})[\/\-. ]+(\d{1,2}|[A-Za-z]{3,9})[\/\-. ,]+(\d{2,4})$/);
    if (!m) return null;
    const mo = /^\d+$/.test(m[2]) ? +m[2] : MON[m[2].slice(0, 3).toLowerCase()];
    let y = +m[3]; if (y < 100) y += 2000;
    if (!mo || mo > 12 || +m[1] < 1 || +m[1] > 31) return null;
    return `${y}-${String(mo).padStart(2, '0')}-${String(+m[1]).padStart(2, '0')}`;
  }
  function detectMeta(text, opts = {}) {
    const meta = {};
    let m;
    // (several statements in one file each print a period: the file covers from the first to the last)
    for (const p of text.replace(/\s+/g, ' ').matchAll(new RegExp(PERIOD.source, 'gi'))) {
      const from = isoDate(p[1].trim()), to = isoDate(p[2].trim());
      if (!from || !to || from > to) continue;
      if (!meta.period) meta.period = { from, to };
      else { if (from < meta.period.from) meta.period.from = from; if (to > meta.period.to) meta.period.to = to; }
    }
    // the account's currency when it is not the rupee ("Currency : USD", "Account Currency - EUR")
    if ((m = text.match(/\bcurrency\s*(?:code)?\s*[:\-]?\s*([A-Z]{3})\b/i)) && !/^INR$/i.test(m[1])) meta.currency = m[1].toUpperCase();
    if ((m = text.match(/IFSC(?:\s*Code)?\s*[:\-]?\s*([A-Z]{4}0[A-Z0-9]{6})/i))) { meta.ifsc = m[1].toUpperCase(); meta.bank = B.ifsc[meta.ifsc.slice(0, 4)] || ''; }
    if ((m = text.match(/(?:A\/?c(?:count)?|Acct)\.?\s*(?:No|Number)\.?\s*[:\-]?\s*([0-9X*x]{6,20})/i))) meta.account = m[1];
    // "Transactions List - NAME (INR) - 1234…": the account at the end of a title line
    if (!meta.account && (m = text.match(/^[^\n]*\((?:INR|Rs\.?)\)\s*-\s*([0-9X*x]{8,20})\s*$/im))) meta.account = m[1];
    const first = text.split('\n').map(norm).filter(Boolean);
    if (!meta.bank) {
      const top = first.slice(0, 40).join('\n');
      const hit = FOOTERS.find(([re]) => re.test(text)) || NAMES.find(([re]) => re.test(top));
      if (hit) meta.bank = hit[1];
      else if ((m = top.match(/\b([A-Z]{4})0[A-Z0-9]{6}\b/)) && B.ifsc[m[1]]) { meta.bank = B.ifsc[m[1]]; meta.ifsc = meta.ifsc || m[0]; }
    }
    // "Name : ABC TRADERS : City / Branch Road"
    if ((m = text.match(/^\s*(?:account |a\/c |customer )?name\s*:\s*:?\s*([^:\n]+?)\s*(?::|$)/im))) { meta.holder = norm(m[1]); return meta; }
    // "Transactions List - NAME (INR) - 1234…"
    if ((m = text.match(/^[^\n]*?-\s*([A-Za-z][A-Za-z .&]{2,60}?)\s*\((?:INR|Rs\.?)\)\s*-\s*[0-9X*x]{6,}/im))) { meta.holder = norm(m[1]); return meta; }
    // "Account Number - 1234567890 | RAMESH | Branch (12)" with "KUMAR" alone on the next line: the cell right
    // after a labelled account number is the holder, a lone name line under it the rest of the name
    const NAME = /^(?:mr\.?|mrs\.?|ms\.?|m\/s\.?)?\s*[A-Za-z][A-Za-z .&]{1,40}$/;
    const WORDS = /statement|account|bank|branch|savings|current|address|customer|date|period|transactions?\b|id\b|code|status|scheme|open|email|ifsc|micr/i;
    const cl = opts.cellLines || [];
    for (let i = 0; i < cl.length; i++) {
      const c = cl[i];
      const k = c.findIndex(x => /(?:A\/?c(?:count)?|Acct)\.?\s*(?:No|Number)\.?\s*[:\-]?\s*[0-9X*x]{6,20}$/i.test(x));
      if (k < 0 || !c[k + 1] || !NAME.test(c[k + 1]) || WORDS.test(c[k + 1])) continue;
      let name = c[k + 1];
      const nx = cl[i + 1];
      if (nx && nx.length === 1 && NAME.test(nx[0]) && !WORDS.test(nx[0]) && nx[0].split(' ').length <= 3) name += ' ' + nx[0];
      meta.holder = norm(name);
      return meta;
    }
    const table = new Set((opts.tableLines || []).map(norm));
    const nameLine = first.find(l => !table.has(l) && /^(mr\.?|mrs\.?|ms\.?|m\/s\.?)?\s*[A-Za-z][A-Za-z .&]{2,40}$/.test(l) && !/statement|account|bank|branch|savings|current|address|customer|date|period|transactions?\b/i.test(l));
    if (nameLine) meta.holder = nameLine.replace(/^(name|a\/c name|account name|customer name)\s*[:\-]?\s*/i, '');
    return meta;
  }
  return { detectMeta };
});

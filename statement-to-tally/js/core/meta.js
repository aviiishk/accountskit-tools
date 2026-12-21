/* Stage H: statement details — bank, IFSC, account number, holder. See docs/READER-ALGORITHM.md §H.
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
  function detectMeta(text, opts = {}) {
    const meta = {};
    let m;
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
    const table = new Set((opts.tableLines || []).map(norm));
    const nameLine = first.find(l => !table.has(l) && /^(mr\.?|mrs\.?|ms\.?|m\/s\.?)?\s*[A-Za-z][A-Za-z .&]{2,40}$/.test(l) && !/statement|account|bank|branch|savings|current|address|customer|date|period|transactions?\b/i.test(l));
    if (nameLine) meta.holder = nameLine.replace(/^(name|a\/c name|account name|customer name)\s*[:\-]?\s*/i, '');
    return meta;
  }
  return { detectMeta };
});

// 7.1 Real statements (tests/*.pdf, git-ignored; skipped when absent). The expected values live in the git-ignored
// tests/real-expectations.json because they contain real names. Every row is also compared with the reader as it
// was before this work (tests/legacy/core-v1.js) and every difference is printed.
const { t } = require('./lib/check');
const { REAL, realPath, haveReal, expectations, pagesOf } = require('./lib/real');
const R = require('../js/core/reader.js');
const P = require('../js/core/party.js');
const V1 = require('./legacy/core-v1.js');

// The app's default rules (narration contains → ledger), applied after party names as the app does.
const RULES = ['ATM', 'CASH WDL', 'ATL/', 'ATW/', 'INT.PD', 'INTEREST', 'CASHBACK', 'CHRG', 'CHARGES'];
// The party, ignoring case (title-casing is a separate setting) but never split (a Kotak name joined without spaces must stay one word).
const key = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const inSuspense = narr => { const x = P.extractParty(narr); return !x.ledger && !x.party && !RULES.some(m => narr.toLowerCase().includes(m.toLowerCase())); };

module.exports = async function run(report = []) {
  const exp = expectations();
  for (const k of Object.keys(REAL)) {
    t.section('Real statement: ' + k);
    if (!haveReal(k)) { t.skip(k, 'PDF not present'); continue; }
    const e = exp[k];
    if (!e) { t.skip(k, 'no entry in tests/real-expectations.json'); continue; }
    const pages = await pagesOf(realPath(k));
    const t0 = Date.now();
    const res = R.readStatement(pages, null);
    const ms = Date.now() - t0;
    const rows = res.rows;
    const sus = rows.filter(r => inSuspense(r.narration)).length;
    t.eq('rows', rows.length, e.rows);
    t.eq('opening', res.opening, e.opening);
    t.eq('closing', res.closing, e.closing);
    t.eq('0 balance mismatches', rows.filter(r => !r.ok).length, 0);
    t.ok('balance score 100%, accepted silently', res.score.ok === res.score.total && res.accept === 'silent', `${res.score.ok}/${res.score.total} ${res.strategy}/${res.layout}/${res.join}`);
    if (e.maxSuspense != null) t.ok(`at most ${e.maxSuspense} Suspense`, sus <= e.maxSuspense, `${sus}`);
    if (e.holder) t.eq('holder', res.meta.holder, e.holder);
    if (e.bank) t.eq('bank', res.meta.bank, e.bank);
    for (const n of e.narrations || []) t.ok(`narration kept: ${n.slice(0, 12)}…`, rows.some(r => r.narration === n));
    if (e.partyOnRows) {
      const re = new RegExp(e.partyOnRows.pattern);
      const hit = rows.filter(r => re.test(r.narration));
      t.ok(`party ${e.partyOnRows.party.slice(0, 4)}… on all ${e.partyOnRows.count} rows`, hit.length === e.partyOnRows.count && hit.every(r => key(P.partyFrom(r.narration)) === key(e.partyOnRows.party)), `${hit.length} rows`);
    }
    if (e.rowPresent) t.ok('row present: ' + e.rowPresent.date, rows.some(r => r.date === e.rowPresent.date && r.debit === e.rowPresent.debit && r.balance === e.rowPresent.balance));
    if (e.first) t.ok('first row', rows[0] && rows[0].date === e.first.date && rows[0].debit === e.first.debit && rows[0].balance === e.first.balance && rows[0].narration === e.first.narration);
    if (e.parties) { const ps = new Set(rows.map(r => P.partyFrom(r.narration))); t.ok('parties found', e.parties.every(p => ps.has(p))); }
    // Row by row against the reader before this work.
    const old = V1.parsePdfPages(JSON.parse(JSON.stringify(pages)));
    let diffs = 0;
    for (let i = 0; i < Math.max(rows.length, old.rows.length); i++) {
      const a = rows[i], b = old.rows[i];
      const same = a && b && a.date === b.date && a.debit === b.debit && a.credit === b.credit && a.balance === b.balance && a.narration === b.narration && a.ref === b.ref;
      if (!same) { diffs++; if (diffs <= 10) t.log(`    DIFF row ${i + 1}: now [${a && [a.date, a.debit, a.credit, a.balance, a.narration].join(' | ')}]  before [${b && [b.date, b.debit, b.credit, b.balance, b.narration].join(' | ')}]`); }
    }
    t.eq('identical to the previous reader, row by row', diffs, 0);
    report.push({ statement: k, rows: rows.length, score: `${res.score.ok}/${res.score.total}`, suspense: sus, ms });
  }
  return report;
};
if (require.main === module) module.exports().then(r => { console.table(r); t.done(); });

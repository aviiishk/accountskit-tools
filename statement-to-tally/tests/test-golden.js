// 7.4 XML golden tests: the Step 1 (ledgers) and Step 2 (vouchers) files the page produces for the real statements
// must be byte-identical to the files recorded from the version before this work (tests/make-goldens.js), and
// both must parse as XML. Skipped when the real statements or the goldens are absent (they are git-ignored).
const fs = require('fs');
const path = require('path');
const { launch } = require('./lib/browser');
const { serve } = require('./lib/server');
const { exportViaPage } = require('./lib/page-export');
const { REAL, realPath, haveReal } = require('./lib/real');
const { t } = require('./lib/check');

const ROOT = path.join(__dirname, '..');
const GOLD = path.join(__dirname, 'golden');

async function wellFormed(page, xml) {
  return page.evaluate(x => { const d = new DOMParser().parseFromString(x, 'application/xml'); return !d.querySelector('parsererror'); }, xml);
}

module.exports = async function run() {
  const keys = Object.keys(REAL).filter(k => haveReal(k) && fs.existsSync(path.join(GOLD, k + '.step2.xml')));
  if (!keys.length) { t.skip('XML goldens', 'real statements or goldens not present'); return; }
  const browser = await launch();
  if (!browser) { t.skip('XML goldens', 'no Chrome found (set CHROME_PATH)'); return; }
  const srv = await serve(ROOT);
  try {
    for (const k of keys) {
      const out = await exportViaPage(browser, srv.url + 'index.html', realPath(k));
      const s1 = fs.readFileSync(path.join(GOLD, k + '.step1.xml'), 'utf8'), s2 = fs.readFileSync(path.join(GOLD, k + '.step2.xml'), 'utf8');
      t.eq(`${k}: Step 1 ledgers XML byte-identical`, out.ledgers === s1, true, out.ledgers ? `${out.ledgers.length} vs ${s1.length} bytes` : 'no file');
      t.eq(`${k}: Step 2 vouchers XML byte-identical`, out.vouchers === s2, true, out.vouchers ? `${out.vouchers.length} vs ${s2.length} bytes` : 'no file');
      if (out.ledgers) t.eq(`${k}: Step 1 parses as XML`, await wellFormed(out.page, out.ledgers), true);
      if (out.vouchers) t.eq(`${k}: Step 2 parses as XML`, await wellFormed(out.page, out.vouchers), true);
      t.eq(`${k}: Step 1 has only ledger masters under All Masters`, /<REPORTNAME>All Masters<\/REPORTNAME>/.test(out.ledgers || '') && !/<VOUCHER\b/.test(out.ledgers || ''), true);
      t.eq(`${k}: Step 2 has only vouchers under Vouchers`, /<REPORTNAME>Vouchers<\/REPORTNAME>/.test(out.vouchers || '') && !/<LEDGER\b/.test(out.vouchers || ''), true);
      t.eq(`${k}: no console errors`, out.errors.length, 0, out.errors.slice(0, 3).join(' / '));
      if (out.vouchers && out.vouchers !== s2) {
        const a = s2.split('\n'), b = out.vouchers.split('\n');
        const i = a.findIndex((l, j) => l !== b[j]);
        console.log(`    first difference at line ${i + 1}:\n      golden: ${a[i]}\n      now:    ${b[i]}`);
      }
      await out.page.close();
    }
  } finally { await browser.close(); await srv.close(); }
};
if (require.main === module) module.exports().then(() => t.done());

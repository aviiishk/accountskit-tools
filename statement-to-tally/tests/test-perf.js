// Performance budget: a 60-page / 3,000-row statement must read in under 3 s (pdf.js text + reader).
const fs = require('fs');
const path = require('path');
const { t } = require('./lib/check');
const { pagesOf } = require('./lib/real');
const R = require('../js/core/reader.js');

(async () => {
  t.section('perf: 60-page statement');
  const file = path.join(__dirname, 'synthetic', 'perf-60-pages.pdf');
  if (!fs.existsSync(file)) { t.skip('perf-60-pages.pdf', 'run tests/make-statements.py first'); return t.done(); }
  const t0 = Date.now();
  const pages = await pagesOf(file);
  const t1 = Date.now();
  const res = R.readStatement(pages);
  const t2 = Date.now();
  const rows = res.rows ? res.rows.length : 0;
  t.log(`  pdf.js ${t1 - t0} ms, reader ${t2 - t1} ms, ${pages.length} pages, ${rows} rows`);
  t.eq('3000 rows read', rows, 3000);
  t.ok('total under 3 s', t2 - t0 < 3000, `${t2 - t0} ms`);
  t.ok('reader under 1 s', t2 - t1 < 1000, `${t2 - t1} ms`);
  t.done();
})().catch(e => { console.error(e); process.exitCode = 1; });

// The review and export screens in headless Chrome (step 8): upload → review → export for PDF, XLSX and CSV with
// the two-step downloads and the instructions; the steps, the balance badge, the virtual grid on 3,000 rows, the
// keyboard (arrows, Enter, Esc, Ctrl+Z), the password prompt, the light theme with local fonts, and no request
// leaving the page's own server. Synthetic statements only.
const fs = require('fs');
const path = require('path');
const { t } = require('./lib/check');
const { launch, CAPTURE } = require('./lib/browser');
const { serve } = require('./lib/server');

const ROOT = path.join(__dirname, '..');
const SYN = path.join(__dirname, 'synthetic');
const SHOTS = path.join(__dirname, 'ui-screenshots');
const sleep = ms => new Promise(r => setTimeout(r, ms));

module.exports = async function run() {
  t.section('Review and export in the browser');
  const expF = path.join(SYN, 'expected.json');
  if (!fs.existsSync(expF)) { t.skip('UI', 'run tests/make-statements.py first'); return; }
  const { statements } = JSON.parse(fs.readFileSync(expF, 'utf8'));
  const browser = await launch();
  if (!browser) { t.skip('UI', 'no Chrome found (set CHROME_PATH)'); return; }
  fs.mkdirSync(SHOTS, { recursive: true });
  const srv = await serve(ROOT);
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  const errors = [], outside = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', r => { const u = r.url(); if (!u.startsWith(srv.url) && !/^(data|blob):/.test(u)) outside.push(u); });
  await page.evaluateOnNewDocument(CAPTURE);
  const upload = async (file, sel = '#review.show') => {
    if (await page.$eval('#review', e => e.classList.contains('show'))) { await page.evaluate(() => scrollTo(0, 0)); await page.click('#back'); }
    await (await page.$('#file')).uploadFile(file);
    await page.waitForSelector(sel, { timeout: 60000 });
    await sleep(150);
  };
  const rowCount = () => page.$eval('#grid', e => +e.getAttribute('aria-rowcount') - 1);
  try {
    await page.goto(srv.url + 'index.html', { waitUntil: 'load' });
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'load' });

    t.section('UI: theme and privacy');
    t.ok('one light theme (no dark-mode switch)', !(await page.$('#themeToggle')) && await page.evaluate(() => getComputedStyle(document.body).backgroundColor === 'rgb(248, 250, 252)'));
    t.ok('the header says it all runs here', /entirely in this browser/i.test(await page.$eval('.top', e => e.textContent)));
    await page.evaluate(() => document.fonts.ready);
    t.ok('Inter is served from lib/inter', await page.evaluate(() => [...document.fonts].some(f => /Inter/.test(f.family) && f.status === 'loaded')));
    t.eq('step 1 is current', await page.$eval('.steps li.on', e => e.textContent.trim()), '1Upload');

    // ---- PDF: upload → review → export ----
    const hdfc = statements.find(s => s.file === 'hdfc.pdf');
    await upload(path.join(SYN, 'hdfc.pdf'));
    t.section('UI: PDF upload → review → export');
    t.eq('review: every row', await rowCount(), hdfc.rows.length);
    t.ok('steps: Upload done, Review current', await page.$eval('#s1', e => e.classList.contains('done')) && await page.$eval('#s2', e => e.classList.contains('on')));
    t.ok('summary strip: the balance badge is green', /green/.test(await page.$eval('#balBadge', e => e.className)) && /Balanced/.test(await page.$eval('#balBadge', e => e.textContent)), await page.$eval('#balBadge', e => e.textContent));
    t.ok('summary strip: opening, withdrawals, deposits, closing', (await page.$$eval('#figs .stat', s => s.length)) >= 4);
    await page.click('#bank', { clickCount: 3 }); await page.type('#bank', 'Test Bank A/c');
    t.ok('working in the export panel is step 3', await page.$eval('#s3', e => e.classList.contains('on')));
    await page.evaluate(() => { window.__dl.length = 0; });
    for (const id of ['#dlLedgers', '#dlVouchers', '#dlHow', '#dlCsv', '#dlXlsx']) { await page.click(id); await sleep(120); }
    await page.waitForFunction(() => window.__dl.length >= 5, { timeout: 10000 }).catch(() => { });
    const files = await page.evaluate(() => Promise.all(window.__dl));
    const named = re => files.find(f => re.test(f.name));
    t.ok('two-step export: ledgers XML, then vouchers XML', !!named(/_step1_ledgers\.xml$/) && /<TALLYMESSAGE/.test(named(/_step1_ledgers\.xml$/).text) && !!named(/_step2_vouchers\.xml$/) && /<VOUCHER /.test(named(/_step2_vouchers\.xml$/).text));
    const how = named(/_import_instructions\.txt$/);
    t.ok('instructions: both files, in order, and the closing balance to check', !!how && /step1_ledgers\.xml[\s\S]*step2_vouchers\.xml/.test(how.text) && /Test Bank A\/c/.test(how.text) && /closing balance/.test(how.text));
    t.ok('CSV and Excel downloads', !!named(/\.csv$/) && !!named(/\.xlsx$/));
    await page.screenshot({ path: path.join(SHOTS, 'review-pdf.png'), fullPage: false });

    // ---- keyboard ----
    t.section('UI: keyboard');
    // (focused directly: a click could land on the sticky header once the page has scrolled)
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.focus('#tb tr:nth-child(1) .nar-in');
    await page.keyboard.press('ArrowDown');
    t.eq('↓ goes to the next row, same column', await page.evaluate(() => [document.activeElement.className, document.activeElement.closest('tr').dataset.id]), ['nar-in', '2']);
    await page.keyboard.press('ArrowUp');
    t.eq('↑ goes back', await page.evaluate(() => document.activeElement.closest('tr').dataset.id), '1');
    // edit a narration, then Esc puts it back
    const before = await page.$eval('#tb tr:nth-child(1) .nar-in', e => e.textContent);
    await page.keyboard.type(' EXTRA');
    await page.keyboard.press('Escape');
    t.eq('Esc cancels a narration edit', await page.$eval('#tb tr:nth-child(1) .nar-in', e => e.textContent), before);
    // a ledger typed and Enter: saved, and the next row's ledger box has focus
    await page.focus('#tb tr:nth-child(1) .led');
    await page.$eval('#tb tr:nth-child(1) .led', e => e.select());
    await page.keyboard.type('Office Rent');
    await page.keyboard.press('Enter');
    await sleep(100);
    t.eq('Enter saves the ledger and goes down', await page.evaluate(() => [document.activeElement.className.split(' ')[0], document.activeElement.closest('tr').dataset.id]), ['led', '2']);
    t.eq('the ledger was saved', await page.$eval('#tb tr:nth-child(1) .led', e => e.value), 'Office Rent');
    await page.keyboard.press('ArrowRight'); // from the end of the (selected, unchanged) text → the voucher type
    await page.keyboard.down('Control'); await page.keyboard.press('KeyZ'); await page.keyboard.up('Control');
    await sleep(100);
    t.ok('Ctrl+Z undoes the ledger', (await page.$eval('#tb tr:nth-child(1) .led', e => e.value)) !== 'Office Rent');

    // ---- XLSX and CSV ----
    for (const f of ['table-serial.xlsx', 'table-stars.csv']) {
      const s = statements.find(x => x.file === f);
      await upload(path.join(SYN, f));
      t.section('UI: ' + f + ' upload → review → export');
      t.eq('review: every row', await rowCount(), s.rows.length);
      t.ok('balance badge green', /green/.test(await page.$eval('#balBadge', e => e.className)));
      await page.click('#bank', { clickCount: 3 }); await page.type('#bank', 'Test Bank A/c');
      await page.evaluate(() => { window.__dl.length = 0; });
      await page.click('#dlLedgers'); await sleep(100); await page.click('#dlVouchers');
      await page.waitForFunction(() => window.__dl.length >= 2, { timeout: 10000 }).catch(() => { });
      const fx = await page.evaluate(() => Promise.all(window.__dl));
      t.ok('ledgers and vouchers XML', fx.some(x => /step1_ledgers/.test(x.name)) && fx.some(x => /step2_vouchers/.test(x.name) && (x.text.match(/<VOUCHER /g) || []).length === s.rows.length));
    }

    // ---- 3,000 rows: the virtual grid ----
    t.section('UI: virtual grid');
    const perf = path.join(SYN, 'perf-60-pages.pdf');
    if (fs.existsSync(perf)) {
      await upload(perf);
      const n = await rowCount();
      const drawn = await page.$$eval('#tb tr', r => r.length);
      t.ok(`3,000 rows: only those in view are drawn (${drawn} of ${n})`, n >= 3000 && drawn < 200);
      await page.$eval('#tablebox', e => { e.scrollTop = e.scrollHeight; });
      await sleep(300);
      t.ok('scrolled to the end: the last row is drawn', await page.evaluate(n => !!document.querySelector(`#tb tr[aria-rowindex="${n + 1}"]`), n));
      const t0 = Date.now();
      await page.type('#q', 'UPI'); await sleep(50);
      t.ok(`search over 3,000 rows redraws quickly (${Date.now() - t0} ms)`, Date.now() - t0 < 1500);
      await page.$eval('#q', e => { e.value = ''; e.dispatchEvent(new Event('input')); });
      // the keyboard reaches a row outside the drawn window
      await page.$eval('#tablebox', e => { e.scrollTop = 0; });
      await sleep(200);
      await page.focus('#tb tr:nth-child(1) .pick');
      for (let i = 0; i < 60; i++) await page.keyboard.press('ArrowDown');
      t.eq('↓ 60 times: row 61 has focus', await page.evaluate(() => document.activeElement.closest('tr').dataset.id), '61');
    } else t.skip('virtual grid', 'perf-60-pages.pdf not generated');

    // ---- password prompt ----
    t.section('UI: password');
    const pw = statements.find(s => s.password);
    if (pw) {
      await upload(path.join(SYN, pw.file), '#pw.show');
      t.ok('a locked PDF asks for its password', await page.$eval('#pw', e => e.classList.contains('show')));
      await page.type('#pwd', pw.password);
      await page.click('#pw button[type=submit]');
      await page.waitForSelector('#review.show', { timeout: 30000 });
      t.eq('the right password opens it', await rowCount(), pw.rows.length);
    }

    // WCAG AA: every visible text against the background behind it (4.5:1, or 3:1 for large text)
    t.section('UI: contrast (AA)');
    await upload(path.join(SYN, 'hdfc.pdf'));
    const low = await page.evaluate(() => {
      const rgb = s => (s.match(/[\d.]+/g) || []).map(Number);
      const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const bgOf = el => { for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length >= 3 && (c.length < 4 || c[3] > 0.5)) return c; } return [255, 255, 255]; };
      const out = [];
      for (const el of document.querySelectorAll('body *')) {
        if (!el.offsetParent || el.closest('[hidden],#mapping,dialog,#toast') || el.disabled) continue;
        const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
        const cs = getComputedStyle(el);
        if (!own || cs.visibility === 'hidden' || +cs.opacity < 1 || parseFloat(cs.fontSize) === 0) continue;
        const fg = rgb(cs.color), bg = bgOf(el);
        const a = lum(fg) + 0.05, b = lum(bg) + 0.05, ratio = Math.max(a, b) / Math.min(a, b);
        const px = parseFloat(cs.fontSize), large = px >= 24 || (px >= 18.66 && +cs.fontWeight >= 700);
        if (ratio < (large ? 3 : 4.5)) out.push(`${el.tagName.toLowerCase()}.${el.className} "${el.textContent.trim().slice(0, 30)}" ${ratio.toFixed(2)}`);
      }
      return [...new Set(out)].slice(0, 10);
    });
    t.eq('no text under AA contrast on the review screen', low, []);

    t.eq('no page errors', errors, []);
    t.eq('no request leaves the page (fonts and libraries are local)', outside, []);
  } finally {
    await browser.close();
    srv.close();
  }
};
if (require.main === module) module.exports().then(() => t.done());

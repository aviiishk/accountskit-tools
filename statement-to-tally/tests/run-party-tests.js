// node tests/run-party-tests.js [statement.html]
// Tests party extraction, header detection, dates and amounts in the statement reader.
// The engine is taken from the HTML file's <script> block, so the tests run the same code the page runs.
const fs = require('fs');
const path = require('path');

const htmlPath = process.argv[2] || path.join(__dirname, '..', 'statement-to-tally (2).html');
const html = fs.readFileSync(htmlPath, 'utf8');
const start = html.indexOf('<script>/* Statement parsing and Tally XML building.');
if (start < 0) throw new Error('Engine script block not found in ' + htmlPath);
const src = html.slice(start + '<script>'.length, html.indexOf('</script>', start));
const mod = { exports: {} };
new Function('module', 'exports', src)(mod, mod.exports);
const C = mod.exports;

let failed = 0;
const line = (...cols) => console.log(cols.join(' | '));
const section = t => console.log('\n=== ' + t + ' ===');

// ---------- 1. party names ----------
section('Party names (tests/narration-fixtures.json)');
const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, 'narration-fixtures.json'), 'utf8')).cases;
const normName = s => String(s).toLowerCase().replace(/[^a-z0-9& ]/g, '').replace(/\s+/g, ' ').trim();
const perBank = {}, reportedFails = [];
for (const c of fixtures) {
  const r = C.extractParty(c.narration);
  const got = r.ledger ? '@' + r.ledger : r.party;
  const pass = c.expect.startsWith('@') ? got === c.expect : !got.startsWith('@') && normName(got) === normName(c.expect);
  const b = (perBank[c.bank] = perBank[c.bank] || { pass: 0, fail: 0 });
  b[pass ? 'pass' : 'fail']++;
  line(c.bank.padEnd(10), c.source.padEnd(8), c.narration.slice(0, 70).padEnd(70), ('"' + c.expect + '"').padEnd(32), ('"' + got + '"').padEnd(32), pass ? 'PASS' : 'FAIL');
  if (!pass) { if (c.source === 'observed') failed++; else reportedFails.push(c); }
}
section('Party names per bank');
for (const [b, n] of Object.entries(perBank)) line(b.padEnd(10), `${n.pass} pass`, `${n.fail} fail`);
const tot = Object.values(perBank).reduce((a, n) => ({ pass: a.pass + n.pass, fail: a.fail + n.fail }), { pass: 0, fail: 0 });
line('TOTAL'.padEnd(10), `${tot.pass} pass`, `${tot.fail} fail`);
if (reportedFails.length) { console.log('Failing "reported" cases:'); for (const c of reportedFails) console.log('  ' + c.bank + ': ' + c.narration); }

// ---------- 2. header detection ----------
section('Header detection (PART 0 layouts)');
const HEADERS = {
  'SBI online': ['Txn Date', 'Value Date', 'Description', 'Ref No./Cheque No.', 'Debit', 'Credit', 'Balance'],
  'SBI branch': ['Post Date', 'Value Date', 'Details', 'Chq.No', 'Debit', 'Credit', 'Balance'],
  'HDFC': ['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance'],
  'ICICI older': ['DATE', 'MODE', 'PARTICULARS', 'DEPOSITS', 'WITHDRAWALS', 'BALANCE'],
  'ICICI detailed': ['S No.', 'Value Date', 'Transaction Date', 'Cheque Number', 'Transaction Remarks', 'Withdrawal Amount (INR )', 'Deposit Amount (INR )', 'Balance (INR )'],
  'Axis': ['Tran Date', 'Chq No', 'Particulars', 'Debit', 'Credit', 'Balance', 'Init. Br'],
  'Union': ['S.No', 'Date', 'Transaction Id', 'Remarks', 'Amount(Rs.)', 'Balance(Rs.)'],
  'PNB': ['Date', 'Remarks', 'Instrument ID', 'Amount', 'Type', 'Balance'],
  'BoB branch': ['DATE', 'PARTICULARS', 'CHQ.NO.', 'WITHDRAWALS', 'DEPOSITS', 'BALANCE'],
  'BoB World': ['Date', 'Value Date', 'Transaction Details', 'Cheque Number', 'Debit', 'Credit', 'Balance'],
  'IDBI': ['Srl', 'Txn Date', 'Value Date', 'Cheque No', 'Description', 'CR/DR', 'CCY', 'Amount (INR)', 'Balance (INR)'],
  'Value Date only': ['Value Date', 'Narration', 'Debit', 'Credit', 'Balance']
};
// Expected column for each role, by header text.
const EXPECT = {
  'SBI online': { date: 'Txn Date', narration: 'Description', debit: 'Debit', credit: 'Credit', balance: 'Balance' },
  'SBI branch': { date: 'Post Date', narration: 'Details', debit: 'Debit', credit: 'Credit', balance: 'Balance' },
  'HDFC': { date: 'Date', narration: 'Narration', debit: 'Withdrawal Amt.', credit: 'Deposit Amt.', balance: 'Closing Balance' },
  'ICICI older': { date: 'DATE', narration: 'PARTICULARS', debit: 'WITHDRAWALS', credit: 'DEPOSITS', balance: 'BALANCE' },
  'ICICI detailed': { date: 'Transaction Date', narration: 'Transaction Remarks', debit: 'Withdrawal Amount (INR )', credit: 'Deposit Amount (INR )', balance: 'Balance (INR )' },
  'Axis': { date: 'Tran Date', narration: 'Particulars', debit: 'Debit', credit: 'Credit', balance: 'Balance' },
  'Union': { date: 'Date', narration: 'Remarks', amount: 'Amount(Rs.)', balance: 'Balance(Rs.)' },
  'PNB': { date: 'Date', narration: 'Remarks', amount: 'Amount', drcr: 'Type', balance: 'Balance' },
  'BoB branch': { date: 'DATE', narration: 'PARTICULARS', debit: 'WITHDRAWALS', credit: 'DEPOSITS', balance: 'BALANCE' },
  'BoB World': { date: 'Date', narration: 'Transaction Details', debit: 'Debit', credit: 'Credit', balance: 'Balance' },
  'IDBI': { date: 'Txn Date', narration: 'Description', amount: 'Amount (INR)', drcr: 'CR/DR', balance: 'Balance (INR)' },
  'Value Date only': { date: 'Value Date', narration: 'Narration', debit: 'Debit', credit: 'Credit', balance: 'Balance' }
};
// Lay the header out as PDF text items and read it with headerFromLines, the function the PDF reader uses.
for (const [bank, heads] of Object.entries(HEADERS)) {
  const items = []; let x = 20;
  for (const h of heads) { const w = h.length * 5; items.push({ x0: x, x1: x + w, y: 700, h: 8, str: h }); x += w + 30; }
  const hdr = C.headerFromLines([{ y: 700, h: 8, items }], 0);
  const found = {};
  if (hdr) for (const c of hdr.cols) if (c.type !== 'other' && !(c.type in found)) found[c.type] = c.str;
  const bad = Object.entries(EXPECT[bank]).filter(([t, h]) => found[t] !== h).map(([t, h]) => `${t}: want "${h}", got "${found[t] || ''}"`);
  // The same row as a spreadsheet header.
  let table = true;
  try { C.parseTable([heads, heads.map(() => '')]); } catch (e) { table = false; }
  const ok = !!hdr && !bad.length && table;
  if (!ok) failed++;
  line(bank.padEnd(16), ok ? 'PASS' : 'FAIL', hdr ? Object.entries(found).map(([t, h]) => `${t}=${h}`).join(', ') : 'no header found', bad.join('; '), table ? '' : 'parseTable did not find the header');
}
// A header split over two lines ("Withdrawal" / "Amt.").
{
  const l1 = [['Date', 20], ['Narration', 90], ['Withdrawal', 300], ['Deposit', 380], ['Closing', 460]].map(([s, x]) => ({ x0: x, x1: x + s.length * 5, y: 700, h: 8, str: s }));
  const l2 = [['Amt.', 305], ['Amt.', 385], ['Balance', 460]].map(([s, x]) => ({ x0: x, x1: x + s.length * 5, y: 691, h: 8, str: s }));
  const hdr = C.headerFromLines([{ y: 700, h: 8, items: l1 }, { y: 691, h: 8, items: l2 }], 0);
  const t = hdr ? hdr.cols.map(c => c.type) : [];
  const ok = !!hdr && ['date', 'narration', 'debit', 'credit', 'balance'].every(x => t.includes(x));
  if (!ok) failed++;
  line('Two-line header'.padEnd(16), ok ? 'PASS' : 'FAIL', hdr ? hdr.cols.map(c => `${c.type}=${c.str}`).join(', ') : 'no header found');
}

// ---------- 3. dates ----------
section('Dates (always day first)');
const DATES = [['1 Sep 2023', '2023-09-01'], ['10/12/22', '2022-12-10'], ['17-06-20', '2020-06-17'], ['07-10-2019', '2019-10-07'], ['28/06/2024 10:15:22 AM', '2024-06-28'], ['05-Sep-2026', '2026-09-05'], [45000, '2023-03-15'], ['11/04/2026', '2026-04-11'], ['11.04.2026', '2026-04-11'], ['2026-04-11', '2026-04-11'], ['5-Sep-26', '2026-09-05']];
for (const [inp, want] of DATES) {
  const got = C.parseDate(inp);
  if (got !== want) failed++;
  line(JSON.stringify(inp).padEnd(26), want, got, got === want ? 'PASS' : 'FAIL');
}

// ---------- 4. amounts ----------
section('Amounts');
const AMTS = [['1,23,456.78', 123456.78], ['339637.00', 339637], ['5956.65Cr', 5956.65], ['8,06,664.00Dr', -806664], ['528.50 (Cr)', 528.5], ['528.50 Cr', 528.5], ['(500.00)', -500], ['-584,141.00', -584141], ['₹ 1,000', 1000], ['Rs. 250', 250], ['0.00', 0], ['-', null], ['', null], ['100.00 (Dr)', -100]];
for (const [inp, want] of AMTS) {
  const a = C.parseAmount(inp);
  const got = a == null ? null : (a.sign < 0 ? -a.value : a.value);
  const ok = got === want || (got === 0 && want === 0);
  if (!ok) failed++;
  line(JSON.stringify(inp).padEnd(18), String(want).padEnd(10), String(got).padEnd(10), ok ? 'PASS' : 'FAIL');
}

// ---------- 5. a table read end to end: newest first, single amount with (Dr)/(Cr), footers ----------
section('Table: Union-style, newest first');
{
  const grid = [
    ['Statement of account'],
    ['S.No', 'Date', 'Transaction Id', 'Remarks', 'Amount(Rs.)', 'Balance(Rs.)'],
    ['1', '03/04/2026', 'S1', 'UPIAR/321287105988/DR/MOHIT KUMAR/PYTM/paytm-12345678', '100.00 (Dr)', '900.00 (Cr)'],
    ['2', '02/04/2026', 'S2', 'UPIAB/357711767663/CR/POOJA SHARMA/SBIN/9876543210@p', '500.00 (Cr)', '1,000.00 (Cr)'],
    ['3', '01/04/2026', 'S3', 'ATM CASH 42121 Balrampur', '500.00 (Dr)', '500.00 (Cr)'],
    ['', '', '', 'Closing Balance 900.00 Cr', '', '']
  ];
  const r = C.parseTable(grid);
  const ok = r.rows.length === 3 && r.rows[0].date === '2026-04-01' && r.rows.every(x => x.ok) && r.opening === 1000 && r.closing === 900 && r.rows[2].debit === 100;
  if (!ok) failed++;
  line('rows ' + r.rows.length, 'opening ' + r.opening, 'closing ' + r.closing, 'all ok ' + r.rows.every(x => x.ok), ok ? 'PASS' : 'FAIL');
}
section('Table: ICICI-style (Deposits before Withdrawals, B/F and Total rows, ******** row)');
{
  const grid = [
    ['DATE', 'MODE', 'PARTICULARS', 'DEPOSITS', 'WITHDRAWALS', 'BALANCE'],
    ['********', '', '********', '', '', ''],
    ['01-04-2026', '', 'B/F', '', '', '1,000.00'],
    ['02-04-2026', '', 'UPI/RAJESH PATEL/rajesh.p@okhdfcbank/Payment/HDFC BANK/412345678901/ICI1a2', '', '200.00', '800.00'],
    ['', '', 'continued text', '', '', ''],
    ['03-04-2026', '', 'NEFT-SBIN123456789012-MR RAMESH GARG-/ATTN//INB', '300.00', '', '1,100.00'],
    ['', '', 'Total:', '300.00', '200.00', '']
  ];
  const r = C.parseTable(grid);
  const ok = r.rows.length === 2 && r.opening === 1000 && r.rows.every(x => x.ok) && r.rows[0].debit === 200 && r.rows[1].credit === 300 && /continued text$/.test(r.rows[0].narration);
  if (!ok) failed++;
  line('rows ' + r.rows.length, 'opening ' + r.opening, 'narration: ' + r.rows[0].narration, ok ? 'PASS' : 'FAIL');
}

console.log('\n' + (failed ? `${failed} FAILED` : 'ALL PASSED'));
process.exit(failed ? 1 : 0);

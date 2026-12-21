// Stage A/B unit tests: token typing table, amounts, dates, day/month order, item splitting, gluing.
const { t } = require('./lib/check');
const K = require('../js/core/tokens.js');

module.exports = async function run() {
  t.section('Stage B: token typing');
  const table = [
    ['', 'blank'], ['-', 'blank'], ['—', 'blank'],
    ['02/09/2026', 'date'], ['2/9/26', 'date'], ['02-09-2026', 'date'], ['02.09.2026', 'date'], ['2026-09-02', 'date'],
    ['01-NOV-2026', 'date'], ['01 Nov 2026', 'date'], ['1-Sep-26', 'date'], ['Sep 2, 2026', 'date'], ['02/09/2026 03:02:50 PM', 'date'],
    ['20-11-2026 00:00:52', 'date'], ['02 sitambar 2026', 'date'], ['31/02/2026', 'id'],
    ['09:51:03 AM', 'time'], ['01-NOV-', 'datePart'], ['02/09/', 'datePart'], ['10 Sep', 'datePart'],
    ['1,23,456.78', 'amount'], ['123,456.78', 'amount'], ['500.00', 'amount'], ['(1,234.00)', 'amount'], ['-45.10', 'amount'],
    ['1,234.00 Cr', 'amount'], ['1,234.00Dr', 'amount'], ['₹ 1,234.50', 'amount'], ['Rs.20', 'amount'], ['INR 5,00,000.00', 'amount'], ['5.9', 'amount'], ['−12.00', 'amount'],
    ['1300', 'int'], ['2026', 'int'], ['7', 'amountPart'], ['36', 'amountPart'], ['1,33,12,', 'amountPart'], ['212.', 'amountPart'],
    ['DR', 'drcr'], ['Cr.', 'drcr'], ['D', 'drcr'], ['credit', 'drcr'],
    ['S84197169', 'id'], ['HDFC0000001', 'id'], ['UPI-123456789012', 'id'], ['123456789012', 'id'], ['NEFT:IN39937510582097/HDFC', 'id'],
    ['UPI/RAMESH KUMAR/SBIN', 'text'], ['Opening Balance', 'text'], ['12,34', 'text'], ['１,２３４.００', 'amount']
  ];
  let bad = 0;
  for (const [s, want] of table) { const got = K.typeOf(s).k; if (got !== want) { bad++; t.log(`    "${s}": ${got}, want ${want}`); } }
  t.eq(`typing table (${table.length} cases)`, bad, 0);

  t.section('Stage B: amounts');
  const am = s => { const a = K.amountOf(s); return a && [a.value, a.sign, a.dec]; };
  t.eq('Indian grouping', am('1,33,12,212.36'), [13312212.36, 0, 2]);
  t.eq('western grouping', am('13,312,212.36'), [13312212.36, 0, 2]);
  t.eq('brackets are negative', am('(1,234.00)'), [1234, -1, 2]);
  t.eq('trailing minus', am('45.00-'), [45, -1, 2]);
  t.eq('Dr suffix', am('1,234.00 Dr'), [1234, -1, 2]);
  t.eq('Cr suffix in brackets', am('1,234.00 (Cr)'), [1234, 1, 2]);
  t.eq('no decimals', am('1300'), [1300, 0, -1]);
  t.eq('mixed grouping is not a number', am('1,234,56.00'), null);

  t.section('Stage B: dates and day/month order');
  const iso = (s, o) => K.resolveDate(K.dateParts(s), o);
  t.eq('day first', iso('02/09/2026', 'dmy'), '2026-09-02');
  t.eq('month first', iso('02/09/2026', 'mdy'), '2026-02-09');
  t.eq('named month ignores the order', iso('01-NOV-26', 'mdy'), '2026-11-01');
  // a two-digit year is never more than a year past today (the rule changed from "below 80 is 20xx")
  {
    const Y = new Date().getFullYear(), yy = n => String(n % 100).padStart(2, '0');
    t.eq('two-digit year: this year and next are 20xx', [iso(`21-04-${yy(Y)}`, 'dmy'), iso(`01/01/${yy(Y + 1)}`, 'dmy')], [`${Y}-04-21`, `${Y + 1}-01-01`]);
    t.eq('two-digit year: two years ahead is last century (rejected before 1990)', iso(`01/01/${yy(Y + 2)}`, 'dmy'), null);
    t.eq('two-digit year: 98 → 1998', iso('01/01/98', 'dmy'), '1998-01-01');
    t.eq('dd-mm-yy statement dates', iso('16-02-26', 'dmy'), '2026-02-16');
  }
  t.eq('impossible date', iso('29/02/2025', 'dmy'), null);
  const parts = l => l.map(K.dateParts);
  t.eq('order: a day over 12 decides (day first)', K.decideDateOrder(parts(['02/09/2026', '15/09/2026', '20/09/2026'])), { order: 'dmy', ambiguous: false });
  t.eq('order: a day over 12 decides (month first)', K.decideDateOrder(parts(['09/02/2026', '09/15/2026', '09/20/2026'])), { order: 'mdy', ambiguous: false });
  t.eq('order: monotonic decides when all fit', K.decideDateOrder(parts(['01/12/2026', '02/01/2026', '02/02/2026'])).order, 'mdy');
  t.eq('order: newest first still decides', K.decideDateOrder(parts(['30/09/2026', '20/09/2026', '13/09/2026'])).order, 'dmy');
  t.eq('order: both fit and both run one way → day first, ambiguous', K.decideDateOrder(parts(['05/05/2026', '06/06/2026'])), { order: 'dmy', ambiguous: true });

  t.section('Stage A: tokens from items, OCR and cells');
  const items = [{ x0: 10, x1: 400, y: 700, h: 8, str: '01/04/2026   UPI/RAMESH KUMAR/SBIN   500.00' }];
  const toks = K.fromItems(items, 1);
  t.eq('a whole row in one item is split at 3+ spaces', toks.map(x => x.text), ['01/04/2026', 'UPI/RAMESH KUMAR/SBIN', '500.00']);
  t.ok('split parts keep their x order', toks[0].x1 <= toks[1].x0 && toks[1].x1 <= toks[2].x0);
  const ocr = K.fromOcrItems([{ x0: 10, x1: 30, y: 700, h: 10, str: 'UPI/RAMESH' }, { x0: 33, x1: 60, y: 700.5, h: 10, str: 'KUMAR' }, { x0: 63, x1: 90, y: 700, h: 10, str: '500.00' }], 1);
  t.eq('OCR words become phrases, numbers stay apart', ocr.map(x => x.text), ['UPI/RAMESH KUMAR', '500.00']);
  const cells = K.typeTokens(K.fromGrid([['Date', 'Narration'], [new Date(2026, 3, 1), 'UPI/A\nB'], ['46113', 12.5]]));
  t.eq('cells: one token per line of a cell', cells.filter(x => x.row === 1 && x.col === 1).map(x => x.text), ['UPI/A', 'B']);
  t.eq('cells: a Date is a date', cells.find(x => x.row === 1 && x.col === 0).k, 'date');
  t.ok('cells: a 5-digit serial is flagged', cells.find(x => x.row === 2 && x.col === 0).serial === true);

  t.section('Stage B: gluing on a line');
  const line = K.typeTokens(K.fromItems([{ x0: 10, x1: 20, y: 0, h: 8, str: '01' }, { x0: 22, x1: 38, y: 0, h: 8, str: 'Nov' }, { x0: 40, x1: 60, y: 0, h: 8, str: '2026' }, { x0: 200, x1: 240, y: 0, h: 8, str: '1,234.00' }, { x0: 242, x1: 252, y: 0, h: 8, str: 'Cr' }], 1));
  const glued = K.glueLine(line);
  t.eq('date pieces and a Cr suffix are joined', glued.map(x => [x.text, x.k]), [['01 Nov 2026', 'date'], ['1,234.00 Cr', 'amount']]);
  t.eq('the suffix is the sign', glued[1].num.sign, 1);
};
if (require.main === module) module.exports().then(() => t.done());

/* "Adjust reading": the mapping screen. Shows the statement as the reader sees it, lets the user pick the header
   row, each column's type and the reading options, and previews the result live (debounced 150 ms).
   STT.mapping.open(src, { options, reason, onUse(res, options), onCancel() }); options: what the user chose before
   (the reader's manual options), or nothing for all Auto.
   src: { kind: 'pdf', pages } (text items per page, also from OCR) or { kind: 'sheet', sheets: [{name, grid}] }. */
(() => {
const STT = window.STT;
const R = STT.solve, T = STT.tableReader;
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => n == null || n === '' ? '' : Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dmy = d => d ? d.split('-').reverse().join('/') : '';

const TYPE_LABELS = [['date', 'Date'], ['vdate', 'Value date'], ['narration', 'Narration'], ['ref', 'Ref'], ['txnId', 'Transaction ID'], ['serial', 'Serial no.'], ['debit', 'Withdrawal'], ['credit', 'Deposit'], ['amount', 'Amount'], ['drcr', 'Dr/Cr'], ['balance', 'Balance'], ['ignore', 'Ignore']];
const typeName = t => (TYPE_LABELS.find(x => x[0] === t) || [0, 'Ignore'])[1];
const OPTION_SETS = {
  layout: { label: 'Rows', pdf: true, values: [['auto', 'Auto'], ['top', 'Date at the top'], ['centred', 'Date in the middle'], ['bottom', 'Date at the bottom'], ['gap', 'Split by gaps']] },
  join: { label: 'Wrapped narration', values: [['auto', 'Auto'], ['none', 'Join directly'], ['space', 'Add a space']] },
  dateOrder: { label: 'Date format', values: [['auto', 'Auto'], ['dmy', 'Day first'], ['mdy', 'Month first']] },
  swap: { label: 'Debit and credit', values: [['auto', 'Auto'], ['swap', 'Swap']] }
};
const SCALE = 1.3; // px per PDF point in the preview

let st = null; // { src, opts, cb, model, res, err, timer, prevFocus }

function open(src, cb = {}) {
  const o = cb.options || {};
  st = {
    src, cb, prevFocus: document.activeElement,
    // only what the user chose; everything else stays Auto
    opts: { headerLine: o.headerLine, headerRow: o.headerRow, sheet: o.sheet, columnTypes: Object.assign({}, o.columnTypes || {}), layout: o.layout || 'auto', join: o.join || 'auto', dateOrder: o.dateOrder || 'auto', swap: o.swap ? 'swap' : 'auto' }
  };
  $('mapWhy').textContent = cb.reason ? cb.reason + '. Pick the header row and what each column holds; the preview updates as you go.' : 'Pick the header row and what each column holds; the preview updates as you go.';
  $('mapping').hidden = false;
  document.body.classList.add('mapping-open');
  renderOptions();
  run(true);
  $('mapUse').focus();
}
function close() {
  $('mapping').hidden = true;
  document.body.classList.remove('mapping-open');
  clearTimeout(st && st.timer);
  const f = st && st.prevFocus; st = null;
  if (f && f.focus && document.contains(f)) f.focus();
}

// The options the reader takes (Auto values left out).
function readerOptions() {
  const o = st.opts, out = {};
  if (st.src.kind === 'pdf') { if (o.headerLine) out.headerLine = o.headerLine; if (o.layout !== 'auto') out.layout = o.layout; }
  else { if (o.headerRow != null) out.headerRow = o.headerRow; if (o.sheet) out.sheet = o.sheet; }
  if (Object.keys(o.columnTypes).length) out.columnTypes = Object.assign({}, o.columnTypes);
  if (o.join !== 'auto') out.join = o.join;
  if (o.dateOrder !== 'auto') out.dateOrder = o.dateOrder;
  if (o.swap === 'swap') out.swap = true;
  return out;
}

function schedule() { clearTimeout(st.timer); st.timer = setTimeout(() => run(false), 150); }
function run(first) {
  if (!st) return;
  const o = readerOptions();
  st.err = null;
  try {
    if (st.src.kind === 'pdf') {
      st.model = R.previewLines(st.src.pages, 40, o, { ocr: st.src.ocr });
      st.res = R.readStatement(st.src.pages, null, { options: o, ocr: st.src.ocr });
    } else {
      st.model = T.previewTable(st.src.sheets, o, 30);
      if (st.opts.sheet == null) st.opts.sheet = st.model.sheet;
      st.res = T.readTables(st.src.sheets, null, { options: Object.assign({ sheet: st.model.sheet }, o) });
    }
  } catch (e) {
    st.res = null; st.err = e.reason || e.message || String(e);
  }
  renderColumns(); renderSource(); renderResult();
  if (first) renderOptions();
}

// ---------- rendering ----------
function renderOptions() {
  const pdf = st.src.kind === 'pdf';
  let html = '';
  if (!pdf && st.model && st.model.sheets && st.model.sheets.length > 1) {
    html += `<label class="mo"><span>Sheet<\/span><select data-opt="sheet">${st.model.sheets.map(n => `<option ${n === st.opts.sheet ? 'selected' : ''}>${esc(n)}<\/option>`).join('')}<\/select><\/label>`;
  }
  for (const [k, def] of Object.entries(OPTION_SETS)) {
    if (def.pdf && !pdf) continue;
    const detected = k === 'layout' && st.res && st.opts.layout === 'auto' ? ` (${({ top: 'top', centred: 'middle', bottom: 'bottom', gap: 'gaps' })[st.res.layout] || 'top'})` : k === 'dateOrder' && st.res && st.opts.dateOrder === 'auto' && st.res.dateOrder ? ` (${st.res.dateOrder === 'mdy' ? 'month first' : 'day first'})` : k === 'join' && st.res && st.opts.join === 'auto' && st.res.join ? ` (${st.res.join === 'space' ? 'space' : 'direct'})` : '';
    html += `<label class="mo"><span>${def.label}<\/span><select data-opt="${k}">${def.values.map(([v, l]) => `<option value="${v}" ${st.opts[k] === v ? 'selected' : ''}>${esc(l)}${v === 'auto' ? detected : ''}<\/option>`).join('')}<\/select><\/label>`;
  }
  $('mapOpts').innerHTML = html;
}

function columns() {
  if (!st.model) return [];
  if (st.src.kind === 'pdf') return st.model.cols.map((c, k) => ({ key: c.str, label: c.str || 'Column ' + (k + 1), type: c.type, x0: c.x0, x1: c.x1 }));
  return st.model.cols.filter(c => c.label || st.model.rows.some(r => r[c.index])).map(c => ({ key: c.label ? c.label : '#' + c.index, label: c.label || 'Column ' + (c.index + 1), type: c.type, index: c.index }));
}
function renderColumns() {
  const cols = columns();
  $('mapCols').innerHTML = cols.length
    ? cols.map((c, k) => `<label class="mc"><span title="${esc(c.label)}">${esc(c.label)}<\/span><select data-col="${k}" aria-label="Column ${esc(c.label)} holds">${TYPE_LABELS.map(([v, l]) => `<option value="${v}" ${(c.type === v || (v === 'ignore' && (c.type === 'other' || !c.type))) ? 'selected' : ''}>${l}<\/option>`).join('')}<\/select><\/label>`).join('')
    : `<p class="hint">No header row found. Click the line with the column names (Date, Narration, Balance…) in the statement below.<\/p>`;
}

function renderSource() {
  const box = $('mapLines');
  if (st.src.kind === 'pdf') {
    const m = st.model, cols = columns();
    const w = Math.ceil(m.width * SCALE) + 16;
    const bands = cols.map(c => `<div class="band t-${c.type}" style="left:${(c.x0 * SCALE).toFixed(1)}px;width:${Math.max(4, (c.x1 - c.x0) * SCALE).toFixed(1)}px"><span class="chip">${esc(typeName(c.type))}<\/span><\/div>`).join('');
    const lines = m.lines.map((l, i) => `<div class="ml${i === m.headerIndex ? ' hdr' : ''}" data-i="${i}" role="button" tabindex="0" aria-pressed="${i === m.headerIndex}" aria-label="${esc((i === m.headerIndex ? 'Header row: ' : 'Mark as the header row: ') + l.text)}" title="${i === m.headerIndex ? 'Header row' : 'This is the header row'}">${l.items.map(it => `<span style="left:${(it.x0 * SCALE).toFixed(1)}px">${esc(it.str)}<\/span>`).join('')}<\/div>`).join('');
    box.className = 'map-lines pdf';
    box.innerHTML = `<div class="canvas" style="width:${w}px">${bands}<div class="chips-pad"><\/div>${lines}<\/div>`;
  } else {
    const m = st.model;
    const width = Math.max(0, ...m.rows.map(r => r.length));
    const cols = columns();
    const typeAt = k => { const c = cols.find(x => x.index === k); return c ? c.type : ''; };
    box.className = 'map-lines sheet';
    box.innerHTML = `<table><thead><tr><th><\/th>${Array.from({ length: width }, (_, k) => `<th class="t-${typeAt(k)}"><span class="chip">${esc(typeAt(k) ? typeName(typeAt(k)) : '')}<\/span><\/th>`).join('')}<\/tr><\/thead><tbody>${m.rows.map((r, i) => `<tr class="ml${i === m.headerRow ? ' hdr' : ''}" data-i="${i}" role="button" tabindex="0" aria-pressed="${i === m.headerRow}" title="${i === m.headerRow ? 'Header row' : 'This is the header row'}"><th>${i + 1}<\/th>${Array.from({ length: width }, (_, k) => `<td>${esc(r[k] || '')}<\/td>`).join('')}<\/tr>`).join('')}<\/tbody><\/table>`;
  }
}

function renderResult() {
  const b = $('mapBadge'), res = st.res;
  const total = res ? res.score.total : 0, ok = res ? res.score.ok : 0;
  let cls, text;
  if (!res || !res.rows.length) { cls = 'red'; text = 'No rows read' + (st.err || (res && res.reason) ? ': ' + (st.err || res.reason) : ''); }
  else {
    const pct = total ? ok / total : 0;
    cls = pct === 1 ? 'green' : pct >= 0.9 ? 'amber' : 'red';
    text = `${ok} of ${total} rows match the balance`;
  }
  b.className = 'score ' + cls; b.textContent = text;
  $('mapUse').disabled = !res || !res.rows.length;
  const rows = res ? res.rows.slice(0, 15) : [];
  $('mapRows').innerHTML = rows.length
    ? `<thead><tr><th>Date<\/th><th>Narration<\/th><th class="n">Withdrawal<\/th><th class="n">Deposit<\/th><th class="n">Balance<\/th><th><span class="sr">Matches<\/span><\/th><\/tr><\/thead><tbody>${rows.map(r => `<tr class="${r.ok ? '' : 'mis'}"><td class="d">${dmy(r.date)}<\/td><td class="nar">${esc(r.narration)}<\/td><td class="n">${r.debit ? fmt(r.debit) : ''}<\/td><td class="n">${r.credit ? fmt(r.credit) : ''}<\/td><td class="n">${fmt(r.balance)}<\/td><td class="okc" title="${r.ok ? 'Matches the balance' : 'Calculated ' + fmt(r.calc)}">${r.ok ? '✓' : '✗'}<\/td><\/tr>`).join('')}<\/tbody>`
    : '';
  $('mapMore').textContent = res && res.rows.length > 15 ? `First 15 of ${res.rows.length} rows` : '';
}

// ---------- events ----------
function pickHeader(i) {
  if (st.src.kind === 'pdf') {
    const l = st.model.lines[i]; if (!l) return;
    st.opts.headerLine = l.sig;
  } else st.opts.headerRow = i;
  st.opts.columnTypes = {}; // the labels change with the header
  run(false);
}
function wire() {
  $('mapLines').addEventListener('click', e => { const l = e.target.closest('.ml'); if (l && st) pickHeader(+l.dataset.i); });
  $('mapLines').addEventListener('keydown', e => { const l = e.target.closest('.ml'); if (l && st && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); pickHeader(+l.dataset.i); const again = $('mapLines').querySelector(`.ml[data-i="${l.dataset.i}"]`); if (again) again.focus(); } });
  $('mapCols').addEventListener('change', e => {
    const s = e.target.closest('select[data-col]'); if (!s || !st) return;
    const c = columns()[+s.dataset.col]; if (!c) return;
    st.opts.columnTypes[c.key] = s.value;
    // the reader keeps one column of each kind: the old holder of this type is cleared
    for (const other of columns()) if (other.key !== c.key && other.type === s.value && s.value !== 'ignore') st.opts.columnTypes[other.key] = 'ignore';
    schedule();
  });
  $('mapOpts').addEventListener('change', e => {
    const s = e.target.closest('select[data-opt]'); if (!s || !st) return;
    st.opts[s.dataset.opt] = s.value;
    if (s.dataset.opt === 'sheet') { st.opts.headerRow = null; st.opts.columnTypes = {}; }
    schedule();
  });
  $('mapUse').onclick = () => {
    if (!st || !st.res || !st.res.rows.length) return;
    clearTimeout(st.timer); run(false); // the latest choices, even inside the debounce
    const res = st.res, options = Object.assign(readerOptions(), { manual: true }), cb = st.cb;
    close();
    if (cb.onUse) cb.onUse(res, options);
  };
  $('mapCancel').onclick = () => { const cb = st && st.cb; close(); if (cb && cb.onCancel) cb.onCancel(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && st && !$('mapping').hidden) { e.preventDefault(); $('mapCancel').click(); } });
}
wire();

STT.mapping = { open, close, isOpen: () => !!st };
})();

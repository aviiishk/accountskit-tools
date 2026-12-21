/* pdf.js text → positioned items → lines and phrases. Browser (window.STT.pdfLines) and Node (module.exports). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./normalise.js'));
  else (root.STT = root.STT || {}).pdfLines = factory(root.STT.normalise);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (N) {
  'use strict';
  const { norm } = N;

  // pdf.js getTextContent().items → [{x0,x1,y,h,str}] (PDF units, y grows upwards).
  function itemsFromTextContent(items) {
    return items.map(it => ({ x0: it.transform[4], x1: it.transform[4] + it.width, y: it.transform[5], h: it.height || Math.abs(it.transform[3]) || 8, str: it.str }));
  }

  // OCR words (tesseract.js: {text, bbox:{x0,y0,x1,y1}} in image pixels, y grows downwards) → the same items.
  // scale = PDF units per image pixel; pageHeight in PDF units. The baseline is the bottom of the word box.
  function itemsFromOcrWords(words, scale, pageHeight) {
    return (words || []).filter(w => w && norm(w.text)).map(w => ({
      x0: w.bbox.x0 * scale, x1: w.bbox.x1 * scale,
      y: pageHeight - w.bbox.y1 * scale, h: Math.max(4, (w.bbox.y1 - w.bbox.y0) * scale),
      str: norm(w.text)
    }));
  }

  // Group items into lines (y within max(1.5, 0.35·h)), top → bottom, left → right.
  // Items are bucketed by y so a 3,000-row statement stays linear.
  function toLines(items) {
    const its = items.filter(i => i.str && i.str.trim()).sort((a, b) => b.y - a.y || a.x0 - b.x0);
    const lines = [];
    let recent = [];
    for (const it of its) {
      const tol = Math.max(1.5, it.h * 0.35);
      // items come sorted by y, so only lines started near this y can match
      recent = recent.filter(l => l.y - it.y <= 40);
      let line = recent.find(l => Math.abs(l.y - it.y) <= tol);
      if (!line) { line = { y: it.y, h: it.h, items: [] }; lines.push(line); recent.push(line); }
      line.items.push(it);
      line.h = Math.max(line.h, it.h);
    }
    lines.sort((a, b) => b.y - a.y);
    for (const l of lines) l.items.sort((a, b) => a.x0 - b.x0);
    return lines;
  }

  // Merge neighbouring items into phrases when the gap is under max(3, 0.45·h) (header cells, labels).
  function phrases(items) {
    const out = [];
    for (const it of items) {
      const last = out[out.length - 1];
      if (last && it.x0 - last.x1 < Math.max(3, it.h * 0.45)) { last.str += ' ' + it.str; last.x1 = Math.max(last.x1, it.x1); }
      else out.push({ x0: it.x0, x1: it.x1, str: it.str, h: it.h });
    }
    return out.map(p => ({ ...p, str: norm(p.str) }));
  }

  const lineText = l => norm(l.items.map(it => it.str).join(' '));
  const textCount = pages => pages.reduce((n, p) => n + p.filter(i => i.str && i.str.trim()).length, 0);

  return { itemsFromTextContent, itemsFromOcrWords, toLines, phrases, lineText, textCount };
});

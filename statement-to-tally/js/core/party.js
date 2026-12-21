/* Party names and special ledgers from the narration. Browser (window.STT.party) and Node (module.exports). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./normalise.js'));
  else (root.STT = root.STT || {}).party = factory(root.STT.normalise);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (N) {
  'use strict';
  const { norm } = N;

  // ---------- party name from the narration ----------
  // extractParty(narration) → { ledger: 'Bank Charges' } for a special ledger, { party: 'Name' }, or { party: '' } (Suspense).

  // Special ledgers, checked first and in this order (charges win over cash: "CASH DEP HOME BRN CHGS").
  // Keywords are whole tokens: the text is split on spaces and / - _ : . etc.
  const SPECIAL = [
    ['Bank Charges', ['CHGS', 'CHRGS', 'CHG', 'CHRG', 'CHARGE', 'CHARGES', 'SMS CHARGE', 'SMS CHG', 'ALERT CHG', 'ANNUAL FEE', 'ANNUAL CARDFEE', 'CARDFEE', 'CARD FEE', 'AMC', 'INCL GST', 'GST ON', 'CONSOLIDATED CHARGES', 'MIN BAL', 'CHRGS REV']],
    ['Interest Paid', ['INT COLL', 'INT DR']],
    ['Interest Received', ['INT PD', 'CREDIT INTEREST', 'INTEREST CREDIT', 'INTEREST CAPITALISED', 'INTEREST CAPITALIZED', 'INT CR', 'REFUND OF INTEREST']],
    ['TDS', ['TDS', 'TAX DEDUCTION']],
    ['Cashback Received', ['CASHBACK']],
    ['Insurance Premium', ['PMSBY', 'PMJJBY']],
    ['Fixed Deposit', ['SWEEP TRF', 'SWEEP TFR', 'TERM OF FD', 'TDR', 'E TDR', 'E STDR', 'STDR', 'FD BOOKING', 'FD CLOSURE']],
    ['Loan Account', ['LOAN RECOVERY', 'LOAN COLL', 'LOAN DISBURSEMENT']],
    ['Cash', ['ATM', 'NFS', 'NWD', 'CASH WDL', 'CCWD', 'ATW', 'CASH DEP', 'CASH DEPOSIT', 'BY CASH', 'SELF']]
  ];
  function specialLedger(text) {
    const toks = ' ' + text.toUpperCase().split(/[^A-Z0-9%&]+/).filter(Boolean).join(' ') + ' ';
    if (/GST\s*@/i.test(text)) return 'Bank Charges';
    for (const [ledger, keys] of SPECIAL) if (keys.some(k => toks.includes(' ' + k + ' '))) return ledger;
    return '';
  }

  const BANK_CODES = new Set('SBIN HDFC ICIC UTIB KKBK CNRB PUNB BARB UBIN IBKL IDIB BKID CBIN IOBA UCBA IDFB YESB INDB FDRL AUBL PYTM AIRP IPOS YBL MAHB PSIB RATN'.split(' '));
  const BANK_NAME = /^(state\s*ban\w*|punjab\s*na\w*|bank\s*of\s*india|bankofindia|bank\s*of\s*baroda|hdfc\s*bank|axis\s*bank|icici\s*bank|kotak(\s*mahindra)?(\s*bank)?|canara\s*bank|union\s*bank(\s*of\s*india)?|yes\s*bank|indian\s*bank|idbi\s*bank|paytm(\s*payments?\s*bank)?|airtel\s*payments?\s*bank)$/i;
  const REMARK = /^(upi|upiar|upiab|imps|neft|rtgs|mmt|ecs|inb|ach|nach|p2a|p2m|p2p|dr|cr|null|na|n\/a|nil|none|unknown|payment|payment from phone|payment from|paid|sent|received|request|check|mandateexecu|inetimps|others|transfer|salary|payment sys|inst|instrument|chq|cheque)$/i;
  const EDGE = /^(inb|upi|imps|neft|rtgs|mmt|null)$/i;      // dropped from either end of a name
  const MASKED = s => /^[X*]{2,}/i.test(s) || /X{4,}\d/i.test(s);

  // Clean a candidate name; '' when it is not a usable name.
  function cleanName(x) {
    let s = norm(x);
    for (let k = 0; k < 3; k++) s = s.replace(/^(?:mr|mrs|ms|miss|dr|m\/s|shri|smt|sri)\.?\s+/i, '').replace(/^(?:Mr|Ms|Mrs)(?=[A-Z]{2})/, '');
    s = s.replace(/[^\w .&()\-']/g, ' ').replace(/\s+/g, ' ').trim();
    let w = s.split(' ').filter(Boolean);
    // codes at either end; a long number at either end too, unless it is part of the only word
    while (w.length && (EDGE.test(w[0]) || (w.length > 1 && /^\d{4,}$/.test(w[0])))) w.shift();
    while (w.length && (EDGE.test(w[w.length - 1]) || (w.length > 1 && /^\d{4,}$/.test(w[w.length - 1])))) w.pop();
    s = w.join(' ').replace(/^[\s.,\-\/]+|[\s.,\-\/]+$/g, '');
    if (!s || /@/.test(x) || MASKED(s) || REMARK.test(s) || BANK_NAME.test(s) || BANK_CODES.has(s.toUpperCase())) return '';
    if ((s.match(/[A-Za-z]/g) || []).length < 3 || /^[\d\s]+$/.test(s)) return '';
    return s;
  }
  const titleCase = s => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s(\-.&\/])([a-z])/g, (m, a, b) => a + b.toUpperCase()) : s);

  // UPI / IMPS / NEFT / RTGS / ECS: the first segment that is not a code, a number or a reference.
  // { seg, name } where name '' means the segment is masked or not a name (Suspense).
  const RAIL = /(?:^|[^A-Za-z])(UPIA[RB]|UPI|IMPS(?:-IN)?|NEFT(?:\s+(?:CR|DR))?|RTGS(?:\s+(?:CR|DR))?|MMT\/IMPS|ECS)\s*([\/\-*:])/i;
  function railName(s) {
    const m = s.match(RAIL);
    if (!m) return null;
    const rest = s.slice(m.index + m[0].length);
    for (let seg of rest.split(m[2] === ':' ? /[:\/]/ : m[2])) {
      seg = norm(seg).replace(/[\-.,]+$/, '').trim();
      if (!seg || seg.length <= 2) continue;
      if (/^(UPI|UPIAR|UPIAB|IMPS|NEFT|RTGS|MMT|ECS|INB|P2A|P2M|P2P|P2B)$/i.test(seg)) continue;
      if (/^\d+$/.test(seg)) continue;
      if (MASKED(seg)) return { seg, name: '' };
      if (/\d/.test(seg) && /^[A-Za-z0-9]+$/.test(seg)) continue; // reference, UTR or IFSC
      return { seg, name: cleanName(seg) };
    }
    return { seg: '', name: '' };
  }

  // The patterns this app used before (Kotak and others); tried first and kept as they were, apart from cleaning.
  const OLD_PATTERNS = [
    /^UPI[\/\-]([^\/]+)\//i,                                   // UPI/NAME/BANK/...
    /IMPS[\/\-]\d+[\/\-]([^\/]+)\//i,                         // Recd:IMPS/123/NAME/...
    /^(?:MB|IB|NB)\s*:\s*(?:RECEIVED FROM|SENT TO|PAID TO|TRANSFER TO|TRANSFER FROM)\s+(.+)$/i,
    /^(?:PCD|PCI|POS)[\/\-]\d+[\/\-]([^\/]+)(?:\/|$)/i,         // card spends (Federal "POS/ref/MERCHANT" has no trailing slash)
    /^NACH[-\/](?:\d+[-\/])?(?:DR|CR)[-\/]([^-\/]+)/i,
    /^(?:NEFT|RTGS|IMPS)[\/\- ]+(?:[A-Z0-9]*\d[A-Z0-9]*[\/\- ]+)?([A-Za-z][A-Za-z .&]{2,})/i,
    /^(?:BY TRANSFER|TO TRANSFER|TRANSFER (?:FROM|TO))[\/\- :]+([A-Za-z][A-Za-z .&]{2,})/i
  ];
  // Bank-specific layouts that are not UPI/IMPS/NEFT/RTGS. Each captures the name.
  const NAME_PATTERNS = [
    /\bOF\s+(?:(?:MR|MRS|MS|M\/S|SHRI|SMT)\.?\s*)?([A-Za-z][A-Za-z .&]*?)\s+AT\b/i,                    // SBI branch: WDL TFR ... OF Mr. NAME AT 05106
    /^ACH\s*(?:DR|CR|D|C)?\b[\s\-]*(?:[A-Z]{4}\d{6,}\s+)?([^\-\/]+)/i,                                   // ACH D- NAME-123 ; ACHDr HDFC000170 NAME-
    /(?:SBIPOS|OTHPOS|OTHPG)\s*\d+\s*([^\/]+)/i,                                                         // SBI debit card
    /^(?:POS|ECOM)\s+(?:\S*\d\S*\s+)+([^\/]+)/i,                                                         // POS 512345XXXXXX1234 MERCHANT
    /^(?:VPS|IPS|PCD|PCI)\/(?:[^\/]*\d[^\/]*\/)*([^\/]+)/i,                                              // ICICI card codes
    /^BIL\/[A-Z]+\/[^\/]*\/([^\/]+)/i,                                                                   // BIL/ONL/ref/BILLER
    /\bIIN\/[^\/]*\/([^\/]+)/i,                                                                          // NET BANKING IIN/I-Debit/MERCHANT
    /^INB[\s\/]+([^\-\/]+)/i,                                                                            // INB Groww-Mutual Funds-
    /^BULK POSTING\s+\d+\s+\d+\s+(.+)$/i,
    /^(?:Sent|Recd|Rcvd)\s*:?\s*IMPS\s*\/?\d+\/?([A-Za-z][^\/]*)/i,                                     // SentIMPS123456789012Name/...
    /\b(?:FUNDS? TRANSFER|TRF|TRANSFER)\s+(?:FROM|TO|FR)\s+([A-Za-z][A-Za-z .&]{2,})/i,
    /\b(?:RECEIVED FROM|SENT TO)\s+([A-Za-z][A-Za-z .&]{2,})/i,
    /^FT[\s\-]+([A-Za-z][A-Za-z .&]{2,})/i,
    /\bCHQ PAID[\s\-]+(?!TO\b)([A-Za-z][A-Za-z .&]{2,})/i,
    /\bCLG\/([^\/]+)/i,
    /\bBY CLG\s+([A-Za-z][A-Za-z .&]{2,})/i
  ];
  // A card merchant ends at the first long number: "AMAZONIN 9999999999 NPA" → "AMAZONIN".
  const cutAtNumber = s => s.split(/\s+\d{5,}\b/)[0];

  // Federal Bank: "FT IMPS/IFI/ref/NAME/remark", "IFN/ref NAME acct", "NFT/ref NAME IFSC", "UPIOUT/ref/vpa@bank/...".
  // Returns null when the narration is not one of these, '' when it is but carries no name (IMPS/IFO → Suspense).
  function federalParty(raw) {
    const s = raw.replace(/^FT\s+/i, '');
    let m;
    if (/^IMPS\/IFO\//i.test(s)) return '';
    if ((m = s.match(/^IMPS\/IFI\/\d+\/([^\/]+)/i))) return norm(m[1]);
    if ((m = s.match(/^IFN\/\S+\s+([A-Za-z][A-Za-z .&]+?)(?=\s*\d|$)/))) return norm(m[1]);
    if ((m = s.match(/^NFT\/\S+\s+([A-Za-z][A-Za-z .&]+?)(?=\s*[A-Z]{4}0[A-Z0-9]{2,}|\s*\d|$)/))) return norm(m[1]);
    if ((m = s.match(/^RTG\/[A-Za-z0-9]*\d[A-Za-z0-9]*\s+([A-Za-z][A-Za-z .&]+?)(?=\s*\d|$)/))) return norm(m[1]);
    if ((m = s.match(/^RTG\/([A-Za-z][A-Za-z .&]+?)\//))) return norm(m[1]);
    if ((m = s.match(/^UPI(?:OUT|IN)\/\d+\/([^@\/]+)@/i))) {
      const id = m[1].replace(/([-.])\s+/g, '$1').replace(/\s+/g, '');
      return /^\d{10}$/.test(id) ? 'UPI ' + id : id;
    }
    return null;
  }

  function extractParty(narr) {
    const raw = norm(narr);
    if (!raw) return { party: '' };
    // SBI wrappers around the real narration.
    const s = raw.replace(/^(?:(?:TO|BY)\s+TRANSFER|DEP\s+TFR|WDL\s+TFR)[\s\-]+/i, '').replace(/^(?:DEBIT|CREDIT)-/i, '').replace(/[\s\-]+$/, '');
    const rail = railName(s);
    // A: special ledgers. For UPI/IMPS/NEFT the name segment is left out, so "SELF HELP GROUP" stays a party.
    const old = raw.replace(/([A-Za-z])([A-Z]{4}0[A-Z0-9]{6})$/, '$1'); // a trailing IFSC glued onto the name
    let sp = specialLedger(rail && rail.seg ? raw.replace(rail.seg, ' ') : raw);
    // Cash / SELF count only outside the name: "NEFT N0982... ABCD WXYZ0001000" is a transfer, not cash.
    if (sp === 'Cash' && /^(UPI|IMPS|NEFT|RTGS)\b/i.test(s)) {
      const m = OLD_PATTERNS.map(re => old.match(re)).find(Boolean);
      if (m && specialLedger(raw.replace(m[1], ' ')) !== 'Cash') sp = '';
    }
    if (sp) return { ledger: sp };
    const fed = federalParty(raw);
    if (fed !== null) return { party: fed };
    // B: the patterns used before, then UPI/IMPS/NEFT/RTGS, then the bank-specific layouts.
    for (const re of OLD_PATTERNS) {
      const m = old.match(re);
      if (m) { const x = cleanName(m[1]); if (x) return { party: x }; }
    }
    if (rail) return { party: rail.name ? titleCase(rail.name) : '' };
    for (const re of NAME_PATTERNS) {
      const m = s.match(re);
      if (!m) continue;
      const x = cleanName(cutAtNumber(m[1]));
      if (x) return { party: titleCase(x) };
    }
    return { party: '' };
  }
  // The party name only ('' for special ledgers and Suspense).
  function partyFrom(narr) { return extractParty(narr).party || ''; }
  return { SPECIAL, specialLedger, cleanName, titleCase, railName, federalParty, extractParty, partyFrom };
});

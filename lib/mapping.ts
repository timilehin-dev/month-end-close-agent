export type Side = 'bank' | 'books';
export type Field =
  | 'date'
  | 'description'
  | 'reference'
  | 'debit'
  | 'credit'
  | 'amount'
  | 'type'
  | 'balance';

export type Mapping = Partial<Record<Field, number>>;

export interface ReconRow {
  id: string;
  side: Side;
  line: number;
  date: string;
  description: string;
  reference: string;
  amount: number;
  raw: Record<string, string>;
}

export const FIELD_DEFS: { field: Field; label: string; hint: string }[] = [
  { field: 'date', label: 'Date', hint: 'Transaction or posting date.' },
  { field: 'description', label: 'Description', hint: 'Narration, details or particulars.' },
  { field: 'reference', label: 'Reference', hint: 'Ref, cheque number or transaction id.' },
  { field: 'debit', label: 'Debit', hint: 'Money out of the account.' },
  { field: 'credit', label: 'Credit', hint: 'Money into the account.' },
  { field: 'amount', label: 'Amount', hint: 'Use only if there is one amount column.' },
  { field: 'type', label: 'Type / Dr-Cr', hint: 'DR or CR column. Used with a single amount column.' },
  { field: 'balance', label: 'Balance', hint: 'Running balance. Shown, not used in matching.' },
];

const DATE_RULES: RegExp[] = [
  /^(transactiondate|transdate|trandate|txndate|tradedate|postingdate|entrydate|bookdate|date|dateoftransaction)$/,
  /^(valuedate|valuedt|effectivedate)$/,
];

const HEADER_RULES: [Field, RegExp][] = [
  [
    'description',
    /^(narration|description|transactiondescription|details|particulars|narrative|memo|remarks|transactiondetails|payeedetails|transactionnarration)$/,
  ],
  [
    'reference',
    /^(reference|ref|refno|referenceno|referencenumber|chequeno|cheque|instrumentno|transactionreference|txnref|trxref|receiptno|documentno|voucherno)$/,
  ],
  [
    'debit',
    /^(debit|debitamount|debits|withdrawal|withdrawals|withdrawalamount|dr|moneyout|outflow|paidout|debitsngn)$/,
  ],
  [
    'credit',
    /^(credit|creditamount|credits|deposit|deposits|depositamount|cr|moneyin|inflow|paidin|lodgement|lodgment)$/,
  ],
  ['amount', /^(amount|transactionamount|txnamount|amt|value|amountngn|nairaamount)$/],
  [
    'type',
    /^(type|drcr|drcrindicator|drcrflag|crdr|debitcredit|debitcreditindicator|transactiontype|entrytype|indicator)$/,
  ],
  ['balance', /^(balance|runningbalance|closingbalance|ledgerbalance|availablebalance|bookbalance)$/],
];

const DEBIT_TYPES = new Set(['dr', 'd', 'debit', 'withdrawal', 'withdrawals', 'out']);
const CREDIT_TYPES = new Set(['cr', 'c', 'credit', 'deposit', 'deposits', 'in']);

/** Lowercase and remove spaces, punctuation and bracketed units, e.g. "Debit Amount (NGN)". */
export function normalizeHeader(header: string): string {
  return header
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/₦/g, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Guess a column mapping from the header row. It covers common Nigerian bank
 * exports (GTBank, Zenith, Access, UBA, First Bank, Kuda) and general ledger
 * exports. The user can always override the guess.
 */
export function detectMapping(headers: string[]): Mapping {
  const mapping: Mapping = {};
  const used = new Set<number>();

  // Prefer the transaction or posting date over the value date when both exist.
  for (const rule of DATE_RULES) {
    let found = false;
    for (let i = 0; i < headers.length && !found; i++) {
      if (!used.has(i) && rule.test(normalizeHeader(headers[i]))) {
        mapping.date = i;
        used.add(i);
        found = true;
      }
    }
    if (found) break;
  }

  for (const [field, rule] of HEADER_RULES) {
    for (let i = 0; i < headers.length; i++) {
      if (used.has(i)) continue;
      if (rule.test(normalizeHeader(headers[i]))) {
        mapping[field] = i;
        used.add(i);
        break;
      }
    }
  }

  return mapping;
}

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function isoDate(year: number, month: number, day: number): string | null {
  let y = year;
  if (y < 100) y += y > 69 ? 1900 : 2000;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(y, month - 1, day));
  if (
    d.getUTCFullYear() !== y ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(y).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Parse the date formats found in Nigerian bank and ledger exports.
 * Day-first order is the default for numeric dates (05/11/2026 is 5 November).
 */
export function parseDate(value: string): string | null {
  const text = (value ?? '').trim();
  if (!text) return null;

  let m = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[T\s])/);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));

  m = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) return isoDate(Number(m[3]), Number(m[2]), Number(m[1]));

  m = text.match(/^(\d{1,2})[-\s]([A-Za-z]{3,9})[-\s](\d{2,4})$/);
  if (m) {
    const month = MONTHS[m[2].toLowerCase()];
    if (month) return isoDate(Number(m[3]), month, Number(m[1]));
  }

  m = text.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{2,4})$/);
  if (m) {
    const month = MONTHS[m[1].toLowerCase()];
    if (month) return isoDate(Number(m[3]), month, Number(m[2]));
  }

  m = text.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));

  return null;
}

/** Parse money as exported by banks: "₦1,234.50", "1 234.50", "(500.00)", "500 DR". */
export function parseAmount(value: string): number | null {
  let text = (value ?? '').trim();
  if (!text || text === '-' || /^(nil|n\/a|na)$/i.test(text)) return null;

  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }

  text = text
    .replace(/₦/g, '')
    .replace(/,/g, '')
    .replace(/\s/g, '')
    .replace(/^NGN/i, '')
    .replace(/^N(?=\d)/i, '');

  const suffix = text.match(/(CR|DR)$/i);
  if (suffix) {
    if (suffix[1].toUpperCase() === 'DR') negative = true;
    text = text.slice(0, -2);
  }

  if (text.endsWith('-')) {
    negative = true;
    text = text.slice(0, -1);
  }

  if (!/^[+-]?\d*(\.\d+)?$/.test(text) || text === '' || text === '.') return null;
  const number = Number(text);
  if (!Number.isFinite(number)) return null;
  return negative ? -Math.abs(number) : number;
}

export interface BuildResult {
  rows: ReconRow[];
  skipped: number;
  error?: string;
  /** Rows that used the amount column, and how many of those had no usable type value. */
  typeInfo: { amountRows: number; untyped: number };
}

/**
 * Turn a CSV table into reconciliation rows.
 * Debit becomes a negative amount and credit a positive amount, so both sides
 * use the same sign. A single amount column is used exactly as given.
 */
export function buildRows(table: string[][], mapping: Mapping, side: Side): BuildResult {
  if (!table.length)
    return { rows: [], skipped: 0, typeInfo: { amountRows: 0, untyped: 0 }, error: 'This file is empty.' };
  if (mapping.date === undefined) {
    return { rows: [], skipped: 0, typeInfo: { amountRows: 0, untyped: 0 }, error: 'Map a date column first.' };
  }
  const hasDebitCredit = mapping.debit !== undefined || mapping.credit !== undefined;
  if (!hasDebitCredit && mapping.amount === undefined) {
    return {
      rows: [],
      skipped: 0,
      typeInfo: { amountRows: 0, untyped: 0 },
      error: 'Map debit and credit columns, or an amount column.',
    };
  }

  const headers = table[0].map((h, i) => h.trim() || `Column ${i + 1}`);
  const rows: ReconRow[] = [];
  let skipped = 0;
  let amountRows = 0;
  let untyped = 0;

  for (let i = 1; i < table.length; i++) {
    const cells = table[i];
    const cell = (field: Field): string => {
      const index = mapping[field];
      return index === undefined ? '' : (cells[index] ?? '').trim();
    };

    const date = parseDate(cell('date'));
    const debit = parseAmount(cell('debit'));
    const credit = parseAmount(cell('credit'));
    const plain = parseAmount(cell('amount'));

    let amount: number | null = null;
    let usedAmountColumn = false;
    if (debit !== null && debit !== 0) amount = -Math.abs(debit);
    else if (credit !== null && credit !== 0) amount = Math.abs(credit);
    else if (plain !== null) {
      amount = plain;
      usedAmountColumn = true;
    }

    if (!date || amount === null || amount === 0) {
      skipped++;
      continue;
    }

    let rowUntyped = false;
    if (usedAmountColumn) {
      const typeValue = cell('type').toLowerCase().replace(/[^a-z]/g, '');
      if (DEBIT_TYPES.has(typeValue)) amount = -Math.abs(amount);
      else if (CREDIT_TYPES.has(typeValue)) amount = Math.abs(amount);
      else rowUntyped = true;
      amountRows++;
      if (rowUntyped) untyped++;
    }

    const raw: Record<string, string> = {};
    headers.forEach((header, index) => {
      const value = (cells[index] ?? '').trim();
      if (value) raw[header] = value;
    });

    rows.push({
      id: `${side === 'bank' ? 'B' : 'L'}${rows.length + 1}`,
      side,
      line: i + 1,
      date,
      description: cell('description'),
      reference: cell('reference'),
      amount,
      raw,
    });
  }

  return { rows, skipped, typeInfo: { amountRows, untyped } };
}

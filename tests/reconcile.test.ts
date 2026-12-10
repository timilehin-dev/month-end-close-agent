import { describe, expect, it } from 'vitest';
import { parseCsv } from '../lib/csv';
import { buildRows, detectMapping, parseAmount, parseDate, type ReconRow } from '../lib/mapping';
import { reconcile } from '../lib/reconcile';
import { generateSample } from '../lib/sample';

let counter = 0;
function row(overrides: Partial<ReconRow> = {}): ReconRow {
  counter++;
  return {
    id: `B${counter}`,
    side: 'bank',
    line: counter,
    date: '2026-11-05',
    description: 'TRF FROM ADEBAYO OGUNLEYE',
    reference: `NIP${counter}`,
    amount: 150000,
    raw: {},
    ...overrides,
  };
}

function books(overrides: Partial<ReconRow> = {}): ReconRow {
  return row({ side: 'books', id: `L${counter}`, ...overrides });
}

const defaults = { dateToleranceDays: 3, fuzzyThreshold: 0.6 };

describe('exact matching', () => {
  it('matches same amount on the same date', () => {
    const result = reconcile([row()], [books({ amount: 150000, date: '2026-11-05' })], defaults);
    expect(result.matched).toHaveLength(1);
    expect(result.matched[0].rule).toBe('exact');
    expect(result.bankOnly).toHaveLength(0);
    expect(result.booksOnly).toHaveLength(0);
  });

  it('matches same amount on the same date even when wording differs', () => {
    const result = reconcile(
      [row({ description: 'TRF FROM ADEBAYO OGUNLEYE' })],
      [books({ description: 'CUSTOMER PAYMENT LAGOS', amount: 150000 })],
      defaults,
    );
    expect(result.matched).toHaveLength(1);
  });
});

describe('date tolerance', () => {
  it('matches a same-amount row inside the window', () => {
    const result = reconcile(
      [row({ amount: 200000, date: '2026-11-05', description: 'PAYMENT TO TOTALENERGIES' })],
      [books({ amount: 200000, date: '2026-11-08', description: 'ATM WITHDRAWAL LAGOS', reference: 'ATM-9' })],
      defaults,
    );
    expect(result.matched).toHaveLength(1);
    expect(result.matched[0].rule).toBe('date_window');
    expect(result.matched[0].dayGap).toBe(3);
  });

  it('does not match outside the window without a reference or close wording', () => {
    const result = reconcile(
      [row({ amount: 200000, date: '2026-11-05', description: 'PAYMENT TO TOTALENERGIES' })],
      [books({ amount: 200000, date: '2026-11-11', description: 'OFFICE FURNITURE KANO', reference: 'ATM-9' })],
      defaults,
    );
    expect(result.matched).toHaveLength(0);
    expect(result.bankOnly).toHaveLength(1);
    expect(result.booksOnly).toHaveLength(1);
  });

  it('respects a zero-day window', () => {
    const result = reconcile(
      [row({ amount: 90000, date: '2026-11-05', description: 'PAYMENT TO TOTALENERGIES' })],
      [books({ amount: 90000, date: '2026-11-06', reference: 'OTHER', description: 'ATM WITHDRAWAL LAGOS' })],
      { dateToleranceDays: 0, fuzzyThreshold: 0.9 },
    );
    expect(result.matched).toHaveLength(0);
  });
});

describe('reference and description rules', () => {
  it('links same amount and same reference across dates', () => {
    const result = reconcile(
      [row({ amount: 77500, date: '2026-11-02', reference: 'FT/2026/8812', description: 'TRANSFER' })],
      [books({ amount: 77500, date: '2026-11-21', reference: 'ft20268812', description: 'Unknown credit' })],
      defaults,
    );
    expect(result.matched).toHaveLength(1);
    expect(result.matched[0].rule).toBe('reference');
  });

  it('uses the fuzzy description rule above the threshold', () => {
    const result = reconcile(
      [row({ amount: 640000, date: '2026-11-04', reference: 'A-1', description: 'PAYMENT TO DANGOTE CEMENT PLC INV 4821' })],
      [books({ amount: 640000, date: '2026-11-12', reference: 'B-2', description: 'DANGOTE CEMENT PLC INVOICE 4821 SETTLEMENT' })],
      { dateToleranceDays: 2, fuzzyThreshold: 0.55 },
    );
    expect(result.matched).toHaveLength(1);
    expect(result.matched[0].rule).toBe('description');
    expect(result.matched[0].similarity).toBeGreaterThanOrEqual(0.55);
  });

  it('leaves the same pair apart when the threshold is higher', () => {
    const result = reconcile(
      [row({ amount: 640000, date: '2026-11-04', reference: 'A-1', description: 'PAYMENT TO DANGOTE CEMENT PLC INV 4821' })],
      [books({ amount: 640000, date: '2026-11-12', reference: 'B-2', description: 'DANGOTE CEMENT PLC INVOICE 4821 SETTLEMENT' })],
      { dateToleranceDays: 2, fuzzyThreshold: 0.99 },
    );
    expect(result.matched).toHaveLength(0);
  });
});

describe('duplicates', () => {
  it('flags a repeated bank line and matches only one copy', () => {
    const original = row({ amount: 31500, date: '2026-11-09', reference: 'POS-771', description: 'POS SETTLEMENT' });
    const copy = row({ amount: 31500, date: '2026-11-09', reference: 'POS-771', description: 'POS SETTLEMENT' });
    const result = reconcile([original, copy], [books({ amount: 31500, date: '2026-11-09' })], defaults);

    expect(result.duplicates).toHaveLength(1);
    expect(result.duplicates[0].duplicates).toHaveLength(1);
    expect(result.matched).toHaveLength(1);
    expect(result.bankOnly).toHaveLength(0);
    expect(result.summary.duplicateCount).toBe(1);
  });

  it('does not call two ordinary same-amount rows duplicates', () => {
    const first = row({ amount: 50000, date: '2026-11-09', reference: 'A-1', description: 'TRANSFER FROM KOLA ADEBAYO' });
    const second = row({ amount: 50000, date: '2026-11-09', reference: 'B-2', description: 'TRANSFER FROM HALIMA TEXTILES' });
    const result = reconcile([first, second], [], defaults);
    expect(result.duplicates).toHaveLength(0);
  });
});

describe('amount differences', () => {
  it('pairs a short payment by reference and reports the gap', () => {
    const result = reconcile(
      [row({ amount: 186850, date: '2026-11-10', reference: 'INV-2211', description: 'RECEIPT FROM ZAINAB BELLO' })],
      [books({ amount: 192000, date: '2026-11-10', reference: 'INV-2211', description: 'RECEIPT FROM ZAINAB BELLO' })],
      defaults,
    );

    expect(result.matched).toHaveLength(0);
    expect(result.amountDifferences).toHaveLength(1);
    expect(result.amountDifferences[0].delta).toBe(-5150);
    expect(result.amountDifferences[0].rule).toBe('amount_difference');
    expect(result.summary.amountDifferenceValue).toBe(5150);
  });
});

describe('unmatched rows', () => {
  it('reports unrecorded bank items and book-only items with reasons', () => {
    const result = reconcile(
      [row({ amount: 420000, date: '2026-11-12', reference: 'NIP4471', description: 'TRF FROM ADEWALE VENTURES' })],
      [books({ amount: 315000, date: '2026-11-26', reference: 'CHQ4512', description: 'CHQ 004512 SUPPLIER PAYMENT' })],
      defaults,
    );

    expect(result.bankOnly).toHaveLength(1);
    expect(result.bankOnly[0].reason).toBe('unrecorded');
    expect(result.booksOnly).toHaveLength(1);
    expect(result.booksOnly[0].reason).toBe('not-cleared');
    expect(result.summary.bankOnlyValue).toBe(420000);
    expect(result.summary.booksOnlyValue).toBe(315000);
  });

  it('suggests timing when the same amount sits outside the window', () => {
    const result = reconcile(
      [row({ amount: 88000, date: '2026-11-05', description: 'TRF FROM OKONKWO' })],
      [books({ amount: 88000, date: '2026-11-11', description: 'CUSTOMER SETTLEMENT', reference: 'X1' })],
      defaults,
    );

    expect(result.bankOnly[0].reason).toBe('timing');
    expect(result.booksOnly[0].reason).toBe('timing');
  });

  it('summarises counts, totals and the biggest exceptions', () => {
    const result = reconcile(
      [
        row({ amount: 100000, date: '2026-11-03' }),
        row({ amount: 500000, date: '2026-11-04', reference: 'BIG-1', description: 'TRF FROM BIG CUSTOMER' }),
        row({ amount: 30000, date: '2026-11-05', reference: 'SMALL-1', description: 'SMS ALERT CHARGE' }),
      ],
      [books({ amount: 100000, date: '2026-11-03' })],
      defaults,
    );

    expect(result.summary.bankRows).toBe(3);
    expect(result.summary.booksRows).toBe(1);
    expect(result.summary.matchedCount).toBe(1);
    expect(result.summary.bankOnlyCount).toBe(2);
    expect(result.summary.bankOnlyValue).toBe(530000);
    expect(result.summary.biggest[0].amount).toBe(500000);
    expect(result.summary.lead).toContain('Start with');
  });
});

describe('messy headers and values', () => {
  const messyBank = [
    'Value Date,Trans Date,Narration,Ref No,Withdrawal (NGN),Deposit (₦),Running Balance',
    '05/11/2026,05/11/2026,"TRANSFER FROM ADEBAYO, LAGOS",NIP/2026/001,"₦1,250.00",,"₦500,000.00"',
    '06-11-2026,06-11-2026,PAYMENT TO DANGOTE CEMENT PLC,INV-902,450000.00,,50000.00',
  ].join('\n');

  it('detects common Nigerian bank headers', () => {
    const table = parseCsv(messyBank);
    const mapping = detectMapping(table[0]);
    expect(mapping.date).toBe(1);
    expect(mapping.description).toBe(2);
    expect(mapping.reference).toBe(3);
    expect(mapping.debit).toBe(4);
    expect(mapping.credit).toBe(5);
    expect(mapping.balance).toBe(6);

    const built = buildRows(table, mapping, 'bank');
    expect(built.error).toBeUndefined();
    expect(built.rows).toHaveLength(2);
    expect(built.rows[0].date).toBe('2026-11-05');
    expect(built.rows[0].amount).toBe(-1250);
    expect(built.rows[1].amount).toBe(-450000);
  });

  it('handles a ledger export with a single signed amount column', () => {
    const text = [
      'Date,Details,Reference,Amount',
      '2026-11-05,Receipt from customer,RC-1,250000.00',
      '05 Nov 2026,Bank charge,CH-1,(1500.00)',
    ].join('\n');
    const table = parseCsv(text);
    const mapping = detectMapping(table[0]);
    expect(mapping.amount).toBe(3);

    const built = buildRows(table, mapping, 'books');
    expect(built.rows).toHaveLength(2);
    expect(built.rows[0].amount).toBe(250000);
    expect(built.rows[1].amount).toBe(-1500);
  });

  it('parses dates and amounts in the formats banks use', () => {
    expect(parseDate('05/11/2026')).toBe('2026-11-05');
    expect(parseDate('5-Nov-26')).toBe('2026-11-05');
    expect(parseDate('2026-11-05T00:00:00Z')).toBe('2026-11-05');
    expect(parseDate('05 Nov 2026')).toBe('2026-11-05');
    expect(parseDate('not a date')).toBeNull();

    expect(parseAmount('₦1,234.50')).toBe(1234.5);
    expect(parseAmount('(500.00)')).toBe(-500);
    expect(parseAmount('2 500.00')).toBe(2500);
    expect(parseAmount('750.00 DR')).toBe(-750);
    expect(parseAmount('')).toBeNull();
  });

  it('builds an aligned pair from two differently shaped files', () => {
    const bankTable = parseCsv(messyBank);
    const booksTable = parseCsv(
      ['Posting Date,Particulars,Ref,Debit Amount,Credit Amount', '05/11/2026,ADEB LAGOS,REF001,"1,250.00",'].join('\n'),
    );
    const bankRows = buildRows(bankTable, detectMapping(bankTable[0]), 'bank');
    const bookRows = buildRows(booksTable, detectMapping(booksTable[0]), 'books');

    const result = reconcile(bankRows.rows, bookRows.rows, defaults);
    expect(result.matched).toHaveLength(1);
    expect(result.matched[0].rule).toBe('exact');
  });
});

describe('type / Dr-Cr column', () => {
  const text = [
    'Date,Description,Amount,Type,Reference',
    '2026-11-05,Payment,51581.00,DR,REF-1',
    '2026-11-06,Receipt,420000.00,CR,REF-2',
    '2026-11-07,Debit word,1000.00,Debit,REF-3',
    '2026-11-08,Withdrawal,500.00,withdrawal,REF-4',
    '2026-11-09,Deposit,700.00,deposit,REF-5',
    '2026-11-10,Out,300.00,OUT,REF-6',
    '2026-11-11,In,400.00,in,REF-7',
    '2026-11-12,Lowercase,250.00,dr,REF-8',
    '2026-11-13,Unknown,900.00,XYZ,REF-9',
    '2026-11-14,Empty,,,REF-10',
  ].join('\n');

  it('detects the type column and applies DR and CR', () => {
    const table = parseCsv(text);
    const mapping = detectMapping(table[0]);
    expect(mapping.type).toBe(3);

    const built = buildRows(table, mapping, 'books');
    expect(built.rows.map((item) => item.amount)).toEqual([
      -51581, 420000, -1000, -500, 700, -300, 400, -250, 900,
    ]);
    expect(built.typeInfo.untyped).toBe(1);
  });

  it('accepts lowercase DR and CR values', () => {
    const table = parseCsv(
      ['Date,Description,Amount,Type', '05/11/2026,Lower,250.00,dr', '06/11/2026,Upper,250.00,Cr'].join('\n'),
    );
    const built = buildRows(table, detectMapping(table[0]), 'books');
    expect(built.rows.map((item) => item.amount)).toEqual([-250, 250]);
    expect(built.typeInfo.untyped).toBe(0);
  });

  it('keeps the written sign for an unknown type value and reports it', () => {
    const table = parseCsv(['Date,Description,Amount,Type', '05/11/2026,Unknown,-75.50,MISC'].join('\n'));
    const built = buildRows(table, detectMapping(table[0]), 'books');
    expect(built.rows[0].amount).toBe(-75.5);
    expect(built.typeInfo).toEqual({ amountRows: 1, untyped: 1 });
  });

  it('lets debit and credit columns win over amount and type', () => {
    const table = parseCsv(
      [
        'Date,Description,Amount,Type,Debit,Credit',
        '2026-11-05,Payment,999.00,CR,500.00,',
        '2026-11-06,Receipt,999.00,DR,,700.00',
      ].join('\n'),
    );
    const mapping = detectMapping(table[0]);
    expect(mapping.amount).toBe(2);
    expect(mapping.type).toBe(3);
    expect(mapping.debit).toBe(4);
    expect(mapping.credit).toBe(5);

    const built = buildRows(table, mapping, 'books');
    expect(built.rows.map((item) => item.amount)).toEqual([-500, 700]);
    expect(built.typeInfo).toEqual({ amountRows: 0, untyped: 0 });
  });

  it('pairs a DR ledger line with a bank debit that differs only in date', () => {
    const bankTable = parseCsv(
      [
        'Trans Date,Narration,Reference,Debit,Credit,Balance',
        '05/11/2026,PAYMENT TO NIPOST,NIP-1,51581.00,,1000000.00',
      ].join('\n'),
    );
    const booksTable = parseCsv(
      ['Date,Description,Amount,Type,Reference', '24/11/2026,PAYMENT TO NIPOST,51581.00,DR,NIP-1'].join('\n'),
    );
    const bankRows = buildRows(bankTable, detectMapping(bankTable[0]), 'bank');
    const booksRows = buildRows(booksTable, detectMapping(booksTable[0]), 'books');

    const result = reconcile(bankRows.rows, booksRows.rows, defaults);
    expect(result.matched).toHaveLength(1);
    expect(result.matched[0].rule).toBe('reference');
    expect(result.bankOnly).toHaveLength(0);
    expect(result.booksOnly).toHaveLength(0);
  });
});

describe('date headers', () => {
  it('detects the common bank date headers', () => {
    for (const header of ['Trans Date', 'Transaction Date', 'Value Date', 'Posting Date', 'Txn Date']) {
      const mapping = detectMapping([header, 'Narration', 'Debit', 'Credit']);
      expect(mapping.date, header).toBe(0);
    }
  });

  it('prefers the transaction date over the value date', () => {
    const mapping = detectMapping(['Value Date', 'Trans Date', 'Narration', 'Debit', 'Credit']);
    expect(mapping.date).toBe(1);
  });
});

describe('sample data', () => {
  it('loads about 80 bank rows and 75 ledger rows with the planted exceptions', () => {
    const sample = generateSample();
    const bankTable = parseCsv(sample.bankCsv);
    const booksTable = parseCsv(sample.booksCsv);
    const bankRows = buildRows(bankTable, detectMapping(bankTable[0]), 'bank');
    const booksRows = buildRows(booksTable, detectMapping(booksTable[0]), 'books');

    expect(bankRows.rows).toHaveLength(80);
    expect(booksRows.rows).toHaveLength(75);

    const result = reconcile(bankRows.rows, booksRows.rows, defaults);
    expect(result.summary.bankRows).toBe(80);
    expect(result.summary.booksRows).toBe(75);
    expect(result.summary.duplicateCount).toBe(1);
    expect(result.amountDifferences).toHaveLength(1);
    expect(result.bankOnly.length).toBeGreaterThanOrEqual(7);
    expect(result.booksOnly.length).toBeGreaterThanOrEqual(3);
    expect(result.bankOnly.some((item) => item.reason === 'timing')).toBe(true);
  });
});

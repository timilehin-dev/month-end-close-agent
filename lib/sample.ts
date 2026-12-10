import { toCsv } from './csv';

function amountText(value: number): string {
  return value.toFixed(2);
}

function dateText(day: number): string {
  return `${String(day).padStart(2, '0')}/11/2026`;
}

function addDays(day: number, days: number): number {
  const result = day + days;
  if (result > 30) return result - 30;
  if (result < 1) return result + 30;
  return result;
}

const CUSTOMERS = [
  'ADEWALE VENTURES',
  'OGUNLEYE STORES',
  'CHINELO OKeke TRADING',
  'IFECO SUPPLIES',
  'BOLAJI & SONS',
  'MUSA IBRAHIM ENTERPRISES',
  'FUNKE ALABI',
  'TUNDE BALOGUN',
  'EMEKA NWOSU',
  'ZAINAB BELLO',
  'HALIMA TEXTILES',
  'OAKLEAF PHARMACY',
  'KOLA ADEBAYO',
  'BRIGHTFIELD SCHOOLS',
  'SAHEL FOODS',
];

const VENDORS = [
  'DANGOTE CEMENT PLC',
  'MTN NIGERIA',
  'LAGOS WATER CORPORATION',
  'TOTALENERGIES',
  'IKEJA ELECTRIC',
  'CWAY FOODS',
  'JULIUS BERGER',
  'SECUREID LTD',
  'FIRS TAX OFFICE',
  'EKO DISCO',
  'JUMIA NIGERIA',
  'NIPOST',
  'GLO NIGERIA',
  'AIR PEACE',
  'LAGOS STATE IGR',
];

interface SampleRow {
  date: number;
  description: string;
  reference: string;
  debit: number | null;
  credit: number | null;
}

/** Build a realistic, fake month of naira transactions. The seed is fixed, so the output never changes. */
export function generateSample(): {
  bankCsv: string;
  booksCsv: string;
  bankName: string;
  booksName: string;
} {
  const pairs: { bank: SampleRow; books: SampleRow }[] = [];

  for (let i = 0; i < 72; i++) {
    const isCredit = i % 3 === 0;
    const day = 1 + ((i * 7) % 27);
    const reference = `NIP${2026}${String(4100 + i * 7)}`;
    let amount: number;
    let description: string;

    if (isCredit) {
      amount = 25000 + i * 13250 + ((i * 7919) % 4000);
      description = `TRF FROM ${CUSTOMERS[i % CUSTOMERS.length]}`;
    } else {
      amount = 8500 + i * 4370 + ((i * 6151) % 2500);
      description = `PAYMENT TO ${VENDORS[i % VENDORS.length]} / INV-${7300 + i}`;
    }

    const base: SampleRow = {
      date: day,
      description,
      reference,
      debit: isCredit ? null : amount,
      credit: isCredit ? amount : null,
    };

    // Planted short payment: the bank moves 5,150 less than the books expect.
    if (i === 11) {
      const booksRow = { ...base };
      const bankRow =
        base.debit !== null
          ? { ...base, debit: base.debit - 5150 }
          : { ...base, credit: (base.credit ?? 0) - 5150 };
      pairs.push({ bank: bankRow, books: booksRow });
      continue;
    }

    // Planted timing differences: same amount, different reference, six days apart.
    if (i === 5 || i === 34) {
      const booksRow: SampleRow = {
        ...base,
        date: addDays(day, 6),
        reference: `CHQ${String(900 + i)}`,
        description: isCredit
          ? 'CHEQUE CLEARING CUSTOMER SETTLEMENT'
          : 'SUPPLIER SETTLEMENT CHEQUE',
      };
      pairs.push({ bank: base, books: booksRow });
      continue;
    }

    pairs.push({ bank: { ...base }, books: { ...base } });
  }

  const bank: SampleRow[] = pairs.map((pair) => pair.bank);
  const books: SampleRow[] = pairs.map((pair) => pair.books);

  // Two bank entries with no ledger entry at all.
  bank.push({
    date: 12,
    description: 'TRF FROM ADEWALE VENTURES / INV-4471',
    reference: 'NIP20264471',
    debit: null,
    credit: 420000,
  });
  bank.push({
    date: 23,
    description: 'TRF FROM BRIGHTFIELD SCHOOLS / FEES',
    reference: 'NIP20265208',
    debit: null,
    credit: 187500,
  });

  // Bank charges: real bank lines that rarely have a ledger twin.
  bank.push(
    { date: 1, description: 'SMS ALERT CHARGE', reference: 'SMS-1101', debit: 1500, credit: null },
    { date: 6, description: 'STAMP DUTY', reference: 'STAMP-1106', debit: 50, credit: null },
    { date: 15, description: 'COMMISSION ON TURNOVER', reference: 'COMM-1115', debit: 2450, credit: null },
    { date: 20, description: 'VAT ON COMMISSION', reference: 'VAT-1120', debit: 196, credit: null },
    { date: 28, description: 'ACCOUNT MAINTENANCE FEE', reference: 'MAINT-1128', debit: 1000, credit: null },
  );

  // One duplicate bank line: same date, same amount, same reference.
  const duplicateSource = bank[7];
  bank.push({ ...duplicateSource });

  // Three ledger cheques that have not reached the bank.
  books.push(
    { date: 26, description: 'CHQ 004512 - SUPPLIER PAYMENT', reference: 'CHQ004512', debit: 315000, credit: null },
    { date: 27, description: 'CHQ 004513 - RENT NOVEMBER', reference: 'CHQ004513', debit: 600000, credit: null },
    { date: 29, description: 'CHQ 004514 - CONSULTING FEE', reference: 'CHQ004514', debit: 240000, credit: null },
  );

  bank.sort((a, b) => a.date - b.date || a.description.localeCompare(b.description));
  books.sort((a, b) => a.date - b.date || a.description.localeCompare(b.description));

  const bankRows: (string | number)[][] = [
    ['Trans Date', 'Value Date', 'Narration', 'Reference', 'Debit', 'Credit', 'Balance'],
  ];
  let balance = 4820500;
  for (const row of bank) {
    balance += (row.credit ?? 0) - (row.debit ?? 0);
    bankRows.push([
      dateText(row.date),
      dateText(row.date),
      row.description,
      row.reference,
      row.debit === null ? '' : amountText(row.debit),
      row.credit === null ? '' : amountText(row.credit),
      amountText(balance),
    ]);
  }

  const booksRows: (string | number)[][] = [['Posting Date', 'Narration', 'Ref', 'Debit', 'Credit']];
  for (const row of books) {
    booksRows.push([
      dateText(row.date),
      row.description,
      row.reference,
      row.debit === null ? '' : amountText(row.debit),
      row.credit === null ? '' : amountText(row.credit),
    ]);
  }

  return {
    bankCsv: toCsv(bankRows),
    booksCsv: toCsv(booksRows),
    bankName: 'sample-bank-statement-nov-2026.csv',
    booksName: 'sample-ledger-nov-2026.csv',
  };
}

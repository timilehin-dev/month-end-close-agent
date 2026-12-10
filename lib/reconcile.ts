import type { ReconRow, Side } from './mapping';

export type RuleId =
  | 'exact'
  | 'date_window'
  | 'reference'
  | 'description'
  | 'amount_difference';

export const RULE_LABEL: Record<RuleId, string> = {
  exact: 'Exact amount, same date',
  date_window: 'Amount + date window',
  reference: 'Amount + reference',
  description: 'Amount + description',
  amount_difference: 'Amount differs, reference or wording',
};

/**
 * The description rule may bridge a wider date range than the amount rule,
 * because a strong wording match is a second identifier. It never changes an
 * amount.
 */
export const DESCRIPTION_WINDOW_DAYS = 10;

export interface ReconOptions {
  dateToleranceDays: number;
  fuzzyThreshold: number;
}

export interface Match {
  id: string;
  bank: ReconRow;
  books: ReconRow;
  rule: RuleId;
  dayGap: number;
  similarity: number;
  delta: number;
  note: string;
}

export type ReasonId = 'timing' | 'unrecorded' | 'not-cleared';

export interface Unmatched {
  row: ReconRow;
  reason: ReasonId;
  reasonLabel: string;
  detail: string;
}

export interface DuplicateGroup {
  side: Side;
  original: ReconRow;
  duplicates: ReconRow[];
}

export interface ExceptionItem {
  side: Side;
  row: ReconRow;
  kind: string;
  amount: number;
}

export interface Summary {
  bankRows: number;
  booksRows: number;
  matchedCount: number;
  matchedValue: number;
  bankOnlyCount: number;
  bankOnlyValue: number;
  booksOnlyCount: number;
  booksOnlyValue: number;
  amountDifferenceCount: number;
  amountDifferenceValue: number;
  duplicateCount: number;
  biggest: ExceptionItem[];
  lead: string;
}

export interface Outcome {
  matched: Match[];
  amountDifferences: Match[];
  bankOnly: Unmatched[];
  booksOnly: Unmatched[];
  duplicates: DuplicateGroup[];
  summary: Summary;
  options: ReconOptions;
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'from',
  'to',
  'of',
  'on',
  'by',
  'trf',
  'transfer',
  'payment',
  'pay',
  'pos',
  'nip',
  'ngn',
  'nigeria',
  'ltd',
  'limited',
  'plc',
  'ref',
  'transaction',
  'credit',
  'debit',
]);

function normalizeText(value: string): string {
  return (value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function bigrams(value: string): Map<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < value.length - 1; i++) {
    const gram = value.slice(i, i + 2);
    map.set(gram, (map.get(gram) ?? 0) + 1);
  }
  return map;
}

/** Sørensen–Dice similarity on character pairs, 0 to 1. Plain code, no model. */
export function similarity(a: string, b: string): number {
  const cleanA = normalizeText(a);
  const cleanB = normalizeText(b);
  if (!cleanA || !cleanB) return 0;
  if (cleanA === cleanB) return 1;

  const strippedA = cleanA
    .split(' ')
    .filter((word) => !STOP_WORDS.has(word))
    .join(' ');
  const strippedB = cleanB
    .split(' ')
    .filter((word) => !STOP_WORDS.has(word))
    .join(' ');
  const left = strippedA || cleanA;
  const right = strippedB || cleanB;

  const gramsA = bigrams(left);
  const gramsB = bigrams(right);
  let overlap = 0;
  let total = 0;
  gramsA.forEach((count, gram) => {
    total += count;
    overlap += Math.min(count, gramsB.get(gram) ?? 0);
  });
  gramsB.forEach((count) => {
    total += count;
  });

  return total === 0 ? 0 : (2 * overlap) / total;
}

const cents = (amount: number): number => Math.round(amount * 100);
const refKey = (reference: string): string =>
  (reference || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const sameRef = (a: ReconRow, b: ReconRow): boolean => {
  const key = refKey(a.reference);
  return key !== '' && key === refKey(b.reference);
};

export function dayGap(a: ReconRow, b: ReconRow): number {
  const first = Date.parse(`${a.date}T00:00:00Z`);
  const second = Date.parse(`${b.date}T00:00:00Z`);
  return Math.abs(Math.round((first - second) / 86_400_000));
}

interface Candidate {
  row: ReconRow;
  used: boolean;
}

function detectDuplicates(rows: ReconRow[]): {
  duplicateIds: Set<string>;
  groups: DuplicateGroup[];
} {
  const groups: DuplicateGroup[] = [];
  const duplicateIds = new Set<string>();
  const byAmount = new Map<number, ReconRow[]>();

  for (const row of rows) {
    const key = cents(row.amount);
    const list = byAmount.get(key);
    if (list) list.push(row);
    else byAmount.set(key, [row]);
  }

  byAmount.forEach((list) => {
    for (let i = 0; i < list.length; i++) {
      const original = list[i];
      if (duplicateIds.has(original.id)) continue;
      for (let j = i + 1; j < list.length; j++) {
        const copy = list[j];
        if (duplicateIds.has(copy.id)) continue;
        if (dayGap(original, copy) > 1) continue;
        if (sameRef(original, copy) || similarity(original.description, copy.description) >= 0.85) {
          duplicateIds.add(copy.id);
          let group = groups.find(
            (item) => item.side === original.side && item.original.id === original.id,
          );
          if (!group) {
            group = { side: original.side, original, duplicates: [] };
            groups.push(group);
          }
          group.duplicates.push(copy);
        }
      }
    }
  });

  return { duplicateIds, groups };
}

function describeUnmatched(
  row: ReconRow,
  opposite: ReconRow[],
  options: ReconOptions,
): Unmatched {
  const tolerance = Math.max(0, Math.floor(options.dateToleranceDays));
  const sameAmount = opposite.filter((item) => cents(item.amount) === cents(row.amount));
  const near = sameAmount
    .filter((item) => {
      const gap = dayGap(item, row);
      return gap > tolerance && gap <= 15;
    })
    .sort((a, b) => dayGap(a, row) - dayGap(b, row))[0];

  if (near) {
    const otherSide = row.side === 'bank' ? 'books' : 'bank';
    return {
      row,
      reason: 'timing',
      reasonLabel: 'Timing',
      detail: `The ${otherSide} ${otherSide === 'books' ? 'show' : 'shows'} this amount on ${formatDate(near.date)}, ${dayGap(near, row)} days away. That is outside the ${tolerance}-day window.`,
    };
  }

  if (row.side === 'bank') {
    if (Math.abs(row.amount) < 5000 && /charge|fee|comm|stamp|vat|sms|interest|maint/i.test(row.description)) {
      return {
        row,
        reason: 'unrecorded',
        reasonLabel: 'Bank charge',
        detail: 'No ledger line with this amount. It reads like a bank charge, so post it to charges.',
      };
    }
    return {
      row,
      reason: 'unrecorded',
      reasonLabel: 'Unrecorded',
      detail: 'No entry in the books with this amount and no close date match. Likely not recorded.',
    };
  }

  return {
    row,
    reason: 'not-cleared',
    reasonLabel: 'Not cleared',
    detail: 'No bank line with this amount. It has not cleared, or it is not in the bank file.',
  };
}

function moneyText(amount: number): string {
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 0,
  }).format(Math.abs(amount));
}

function formatDate(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(parsed);
}

function sumAbs(rows: ReconRow[]): number {
  return rows.reduce((total, row) => total + Math.abs(row.amount), 0);
}

function buildLead(summary: {
  bankOnly: Unmatched[];
  booksOnly: Unmatched[];
  amountDifferences: Match[];
  duplicates: DuplicateGroup[];
  matchedCount: number;
}): string {
  const bankValue = sumAbs(summary.bankOnly.map((item) => item.row));
  const booksValue = sumAbs(summary.booksOnly.map((item) => item.row));
  const diffValue = summary.amountDifferences.reduce(
    (total, item) => total + Math.abs(item.delta),
    0,
  );

  if (summary.bankOnly.length > 0 && bankValue >= booksValue && bankValue > 0) {
    const largest = [...summary.bankOnly].sort(
      (a, b) => Math.abs(b.row.amount) - Math.abs(a.row.amount),
    )[0];
    return `Start with the ${summary.bankOnly.length} bank line${summary.bankOnly.length === 1 ? '' : 's'} that the books do not carry: ${moneyText(bankValue)} in total. The largest is ${moneyText(largest.row.amount)} on ${formatDate(largest.row.date)}.`;
  }

  if (summary.booksOnly.length > 0) {
    const largest = [...summary.booksOnly].sort(
      (a, b) => Math.abs(b.row.amount) - Math.abs(a.row.amount),
    )[0];
    return `Start with the ${summary.booksOnly.length} ledger line${summary.booksOnly.length === 1 ? '' : 's'} with no bank entry: ${moneyText(booksValue)} in total. The largest is ${moneyText(largest.row.amount)} on ${formatDate(largest.row.date)}.`;
  }

  if (summary.amountDifferences.length > 0) {
    return `Amounts tie out. Start with the ${summary.amountDifferences.length} near-match${summary.amountDifferences.length === 1 ? '' : 'es'} where the naira value differs by ${moneyText(diffValue)} in total.`;
  }

  if (summary.duplicates.length > 0) {
    return 'Every amount pairs up. Check the duplicate lines before you sign off.';
  }

  return 'No open items within the rules. Check the duplicate table, then close.';
}

/**
 * Reconcile two sets of rows. Every match is deterministic and comes from the
 * rules below, in this order:
 *   1. same amount and same date
 *   2. same amount and date within the user's window
 *   3. same amount and same reference (any date)
 *   4. same amount and close description within 10 days
 *   5. near amount with the same reference or close description
 * Duplicates are found before matching and are left out of the match pool.
 */
export function reconcile(
  bankRows: ReconRow[],
  booksRows: ReconRow[],
  options: ReconOptions,
): Outcome {
  const tolerance = Math.max(0, Math.floor(options.dateToleranceDays));
  const threshold = Math.min(1, Math.max(0, options.fuzzyThreshold));

  const bankDuplicates = detectDuplicates(bankRows);
  const booksDuplicates = detectDuplicates(booksRows);
  const duplicates = [...bankDuplicates.groups, ...booksDuplicates.groups];
  const blocked = new Set<string>([
    ...bankDuplicates.duplicateIds,
    ...booksDuplicates.duplicateIds,
  ]);

  const bank: Candidate[] = bankRows
    .filter((row) => !blocked.has(row.id))
    .map((row) => ({ row, used: false }));
  const books: Candidate[] = booksRows
    .filter((row) => !blocked.has(row.id))
    .map((row) => ({ row, used: false }));

  const matched: Match[] = [];
  const amountDifferences: Match[] = [];
  let matchNumber = 0;

  const record = (
    bankCandidate: Candidate,
    booksCandidate: Candidate,
    rule: RuleId,
    target: Match[],
  ) => {
    bankCandidate.used = true;
    booksCandidate.used = true;
    matchNumber++;
    const delta = Math.round((bankCandidate.row.amount - booksCandidate.row.amount) * 100) / 100;
    const sim = similarity(bankCandidate.row.description, booksCandidate.row.description);
    target.push({
      id: `M${matchNumber}`,
      bank: bankCandidate.row,
      books: booksCandidate.row,
      rule,
      dayGap: dayGap(bankCandidate.row, booksCandidate.row),
      similarity: Math.round(sim * 100) / 100,
      delta,
      note:
        rule === 'exact'
          ? 'Same amount and same date.'
          : rule === 'date_window'
            ? `Same amount, ${dayGap(bankCandidate.row, booksCandidate.row)} day${dayGap(bankCandidate.row, booksCandidate.row) === 1 ? '' : 's'} apart.`
            : rule === 'reference'
              ? `Same amount and reference "${bankCandidate.row.reference}".`
              : rule === 'description'
                ? `Description similarity ${(sim * 100).toFixed(0)}%, at or above your ${(threshold * 100).toFixed(0)}% threshold.`
                : `Amounts differ by ${moneyText(delta)}.`,
    });
  };

  // Pass 1: exact amount and date.
  for (const bankCandidate of bank) {
    if (bankCandidate.used) continue;
    const candidates = books.filter(
      (item) =>
        !item.used &&
        cents(item.row.amount) === cents(bankCandidate.row.amount) &&
        item.row.date === bankCandidate.row.date,
    );
    if (!candidates.length) continue;
    candidates.sort((a, b) => {
      const ref = Number(sameRef(b.row, bankCandidate.row)) - Number(sameRef(a.row, bankCandidate.row));
      if (ref !== 0) return ref;
      const sim = similarity(b.row.description, bankCandidate.row.description) - similarity(a.row.description, bankCandidate.row.description);
      if (sim !== 0) return sim;
      return a.row.line - b.row.line;
    });
    record(bankCandidate, candidates[0], 'exact', matched);
  }

  // Pass 2: same amount, date inside the window.
  for (const bankCandidate of bank) {
    if (bankCandidate.used) continue;
    const candidates = books.filter((item) => {
      if (item.used || cents(item.row.amount) !== cents(bankCandidate.row.amount)) return false;
      const gap = dayGap(item.row, bankCandidate.row);
      return gap >= 1 && gap <= tolerance;
    });
    if (!candidates.length) continue;
    candidates.sort((a, b) => {
      const ref = Number(sameRef(b.row, bankCandidate.row)) - Number(sameRef(a.row, bankCandidate.row));
      if (ref !== 0) return ref;
      const gap = dayGap(a.row, bankCandidate.row) - dayGap(b.row, bankCandidate.row);
      if (gap !== 0) return gap;
      return similarity(b.row.description, bankCandidate.row.description) - similarity(a.row.description, bankCandidate.row.description);
    });
    record(bankCandidate, candidates[0], 'date_window', matched);
  }

  // Pass 3: same amount and reference, any date.
  for (const bankCandidate of bank) {
    if (bankCandidate.used) continue;
    const candidates = books.filter(
      (item) =>
        !item.used &&
        cents(item.row.amount) === cents(bankCandidate.row.amount) &&
        sameRef(item.row, bankCandidate.row),
    );
    if (!candidates.length) continue;
    candidates.sort((a, b) => dayGap(a.row, bankCandidate.row) - dayGap(b.row, bankCandidate.row));
    record(bankCandidate, candidates[0], 'reference', matched);
  }

  // Pass 4: same amount, close description, inside the description window.
  for (const bankCandidate of bank) {
    if (bankCandidate.used) continue;
    const candidates = books.filter((item) => {
      if (item.used) return false;
      if (cents(item.row.amount) !== cents(bankCandidate.row.amount)) return false;
      if (dayGap(item.row, bankCandidate.row) > Math.max(tolerance, DESCRIPTION_WINDOW_DAYS)) {
        return false;
      }
      return similarity(item.row.description, bankCandidate.row.description) >= threshold;
    });
    if (!candidates.length) continue;
    candidates.sort(
      (a, b) =>
        similarity(b.row.description, bankCandidate.row.description) -
        similarity(a.row.description, bankCandidate.row.description),
    );
    record(bankCandidate, candidates[0], 'description', matched);
  }

  // Pass 5: near amount with a shared reference or close wording.
  for (const bankCandidate of bank) {
    if (bankCandidate.used) continue;
    const candidates = books.filter((item) => {
      if (item.used) return false;
      const left = cents(bankCandidate.row.amount);
      const right = cents(item.row.amount);
      if (left === right) return false;
      if (Math.sign(left) !== Math.sign(right)) return false;
      if (dayGap(item.row, bankCandidate.row) > tolerance) return false;
      const delta = Math.abs(left - right);
      const cap = Math.max(100, 0.1 * Math.max(Math.abs(left), Math.abs(right)));
      if (delta > cap) return false;
      return (
        sameRef(item.row, bankCandidate.row) ||
        similarity(item.row.description, bankCandidate.row.description) >=
          Math.max(threshold, 0.5)
      );
    });
    if (!candidates.length) continue;
    candidates.sort((a, b) => {
      const sim =
        similarity(b.row.description, bankCandidate.row.description) -
        similarity(a.row.description, bankCandidate.row.description);
      if (sim !== 0) return sim;
      return (
        Math.abs(cents(a.row.amount) - cents(bankCandidate.row.amount)) -
        Math.abs(cents(b.row.amount) - cents(bankCandidate.row.amount))
      );
    });
    record(bankCandidate, candidates[0], 'amount_difference', amountDifferences);
  }

  const bankOnly = bank
    .filter((item) => !item.used)
    .map((item) =>
      describeUnmatched(
        item.row,
        booksRows.filter((row) => !blocked.has(row.id)),
        { dateToleranceDays: tolerance, fuzzyThreshold: threshold },
      ),
    );

  const booksOnly = books
    .filter((item) => !item.used)
    .map((item) =>
      describeUnmatched(
        item.row,
        bankRows.filter((row) => !blocked.has(row.id)),
        { dateToleranceDays: tolerance, fuzzyThreshold: threshold },
      ),
    );

  const bankOnlyValue = sumAbs(bankOnly.map((item) => item.row));
  const booksOnlyValue = sumAbs(booksOnly.map((item) => item.row));
  const matchedValue = matched.reduce(
    (total, item) => total + Math.abs(item.bank.amount),
    0,
  );
  const amountDifferenceValue = amountDifferences.reduce(
    (total, item) => total + Math.abs(item.delta),
    0,
  );

  const exceptionRows: ExceptionItem[] = [
    ...bankOnly.map((item) => ({
      side: 'bank' as Side,
      row: item.row,
      kind: item.reasonLabel,
      amount: item.row.amount,
    })),
    ...booksOnly.map((item) => ({
      side: 'books' as Side,
      row: item.row,
      kind: item.reasonLabel,
      amount: item.row.amount,
    })),
    ...amountDifferences.map((item) => ({
      side: 'bank' as Side,
      row: item.bank,
      kind: 'Amount difference',
      amount: item.delta,
    })),
  ];

  const biggest = [...exceptionRows]
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))
    .slice(0, 3);

  const lead = buildLead({
    bankOnly,
    booksOnly,
    amountDifferences,
    duplicates,
    matchedCount: matched.length,
  });

  return {
    matched,
    amountDifferences,
    bankOnly,
    booksOnly,
    duplicates,
    summary: {
      bankRows: bankRows.length,
      booksRows: booksRows.length,
      matchedCount: matched.length,
      matchedValue,
      bankOnlyCount: bankOnly.length,
      bankOnlyValue,
      booksOnlyCount: booksOnly.length,
      booksOnlyValue,
      amountDifferenceCount: amountDifferences.length,
      amountDifferenceValue,
      duplicateCount: duplicates.reduce((total, group) => total + group.duplicates.length, 0),
      biggest,
      lead,
    },
    options: { dateToleranceDays: tolerance, fuzzyThreshold: threshold },
  };
}

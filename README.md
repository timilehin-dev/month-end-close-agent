# Close Keeper

A month-end reconciliation checker for finance teams. Put a bank statement CSV and a
ledger export CSV side by side. Close Keeper matches the lines with fixed rules, shows
the rule behind every pair, and writes the remaining gaps in plain English.

Live: https://close-keeper-57640d.freebuff.site

Built for Olajide Timilehin Nurudeen, a finance operations analyst in Nigeria.

No account. No database. No uploads. The files stay in the browser tab.

## What it does

1. Reads two CSV files: a bank statement and a ledger / books export.
2. Guesses the columns (date, description, reference, debit, credit, amount,
   type / Dr-Cr, balance) from common bank and ledger headers, and lets the user change
   every guess.
3. Matches rows with plain deterministic code. No AI model is used, so no number is
   invented, guessed or changed.
4. Shows the other side of the close:
   - matched pairs, each with the rule that joined them and a link to both raw rows
   - lines in the bank but not in the books, with a suggested reason
   - lines in the books but not in the bank
   - duplicates on either side
   - near matches where the naira value differs (bank charges, short payments, FX)
5. Writes a summary in the voice of a colleague: row counts, how many paired, the value
   unmatched on each side, the three biggest exceptions and what to look at first.
6. Downloads any table as CSV.
7. Loads a sample month with one click: 80 fake bank rows and 75 fake ledger rows, naira
   amounts, with planted timing gaps, one duplicate, one short payment and two
   unrecorded receipts.

## Run it

```bash
npm install
npm run dev
```

Open http://localhost:3000.

```bash
npm test        # 26 unit tests
npm run build   # production build
```

The app needs Node 20 or later. There are no environment variables and no external
services.

## How the matching rules work

Matching runs in passes. Each pass runs only on rows that earlier passes did not use.
Debit is read as money out (negative), credit as money in (positive), so both sides use
the same sign. A single amount column is used exactly as given, unless a Type / Dr-Cr
column is mapped. Then DR (also D, Debit, Withdrawal, OUT) makes the amount negative and
CR (also C, Credit, Deposit, IN) makes it positive, in any letter case. If the type is
missing or unknown, the written sign stands, and the page says so. A mapped debit or
credit column wins over an amount plus type pair.

1. **Exact amount and same date.** The tightest rule runs first.
2. **Same amount and date inside the window.** The window is set by the user (default
   3 days). The closest date wins; a shared reference or closer wording breaks a tie.
3. **Same amount and same reference, any date.** The reference is treated as an
   identifier, so a late clearing still pairs.
4. **Same amount and close description.** Similarity must be at or above the user's
   threshold (default 60%), and the dates must be within 10 days. Similarity is the
   Sørensen–Dice score on character pairs, after lowercasing and removing common
   banking words such as "transfer", "payment", "ltd" and "nigeria". A threshold of 100%
   is not offered because wording is rarely identical.
5. **Near amount with a shared reference or close wording**, within the date window and
   no more than 10% apart (with a ₦1 floor). These are reported as amount differences,
   not matches. Both rows are marked as used so they do not show up again as unmatched.

Duplicates are found before matching starts. A row is held out as a duplicate when it is
on the same side, has the same amount, sits within one day of another row, and shares a
reference or has near-identical wording. The first copy stays in the match pool; later
copies are listed in the duplicate table with a link to the original.

Rows that stay unmatched get a suggested reason:

- **Timing** — the other side has the same amount between the window and 15 days away.
- **Unrecorded** — no ledger line with that amount.
- **Bank charge** — the same test, applied to fee-like bank lines under ₦5,000 with
  words such as "charge", "stamp" or "vat".
- **Not cleared** — a ledger line with no bank line of that amount.

### Header detection

Headers are lowercased and stripped of punctuation and bracketed units, then matched
against known names: `Trans Date`, `Transaction Date`, `Value Date`, `Posting Date`,
`Narration`, `Description`, `Particulars`, `Ref`, `Reference`, `Cheque No`, `Debit`,
`Withdrawal`, `Credit`, `Deposit`, `Amount`, `Type`, `Balance` and close variants. The
transaction or posting date is preferred over the value date.

### Value parsing

- Dates: `05/11/2026`, `5-11-2026`, `2026-11-05`, `05 Nov 2026`, `Nov 5, 2026`,
  `20261105`. Numeric dates are read day first.
- Amounts: `₦1,234.50`, `1 234.50`, `(500.00)`, `500 DR`, `NGN2500`. Parentheses and
  `DR` mean negative.
- Dr-Cr types: `DR`, `D`, `Debit`, `Withdrawal`, `OUT`; `CR`, `C`, `Credit`, `Deposit`,
  `IN`. Case does not matter.

## Design decisions

- **A note, not a dashboard.** The summary is a paragraph at the top, followed by
  figures, not a row of coloured cards. The tables are the main object on the page.
- **Paper, ink and one accent.** Background `#F2EFE9`, ink `#17140F`, warm grey
  `#A9A29A`, a single burnt-orange accent `#B4551F`, hairline rules `#E2DCD2`.
  Archivo for text, IBM Plex Mono for numbers and column labels, tabular figures,
  numbers right-aligned. 8% page margins and a 12-column grid. No gradients, no glass,
  no dark mode, no rounded cards.
- **Every match is explainable.** A rule chip names the rule, and the row link opens the
  raw values from both files. The code never edits an amount.
- **Deterministic and testable.** All matching lives in `lib/reconcile.ts`, apart from
  React, so it can be tested directly. CSV parsing is in `lib/csv.ts` and header/value
  parsing is in `lib/mapping.ts`.
- **Nothing leaves the tab.** Files are read with the browser `File` API and all work
  happens in the page. There is no server call, storage, cookie or database.
- **A visible threshold.** The description threshold and date window are controls on the
  results page. Changing either re-runs the match and the whole page updates.

## Tests

`npm test` runs 26 tests in `tests/reconcile.test.ts`:

- exact match, including different wording
- date tolerance inside and outside the window, and a zero-day window
- reference match across dates; description match above and below the threshold
- duplicate detection, and no false positive for two ordinary same-amount rows
- short payment reported as an amount difference
- unmatched rows on both sides with reasons, including timing
- summary counts, totals and biggest exceptions
- messy Nigerian bank headers, a single signed amount column, date and amount formats
- Dr-Cr type values: DR, CR, lowercase, unknown, and debit/credit winning over amount
- common date headers, including the preference for transaction date over value date
- the sample dataset's shape and planted exceptions

## Stack

Next.js (App Router) and TypeScript. No database and no API routes. Plain CSS.

## Limits

- CSV only. Excel files must be saved as CSV first.
- Dates are assumed day-first. A US-style month-first export will parse wrong.
- Matching is greedy: rows are matched in file order through the passes, not solved as an
  optimal assignment. This keeps the rules easy to explain.
- Header detection covers common names. Anything else needs a manual mapping.
- Duplicate detection is a strong heuristic, not a proof. Always check the source file
  before removing a line.

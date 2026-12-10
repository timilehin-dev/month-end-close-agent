'use client';

import { useMemo, useState } from 'react';
import { parseCsv, toCsv } from '@/lib/csv';
import {
  FIELD_DEFS,
  buildRows,
  detectMapping,
  type BuildResult,
  type Field,
  type Mapping,
  type ReconRow,
  type Side,
} from '@/lib/mapping';
import {
  DESCRIPTION_WINDOW_DAYS,
  reconcile,
  RULE_LABEL,
  type Match,
  type Outcome,
  type Unmatched,
} from '@/lib/reconcile';
import { generateSample } from '@/lib/sample';

type Phase = 'input' | 'mapping' | 'results';

interface Dataset {
  name: string;
  table: string[][];
  headers: string[];
  mapping: Mapping;
}

interface Peek {
  title: string;
  rows: { label: string; row: ReconRow }[];
}

const naira = new Intl.NumberFormat('en-NG', {
  style: 'currency',
  currency: 'NGN',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const money = (value: number): string => naira.format(value);

function formatDate(iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

function downloadCsv(name: string, rows: (string | number)[][]) {
  const blob = new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function typeNote(result: BuildResult, dataset: Dataset | null, label: string): string {
  if (!dataset || result.typeInfo.amountRows === 0 || dataset.mapping.amount === undefined) {
    return '';
  }
  if (dataset.mapping.type === undefined) {
    return `The ${label} file has an amount column but no mapped Type / Dr–Cr column, so its amount values keep their sign as written.`;
  }
  if (result.typeInfo.untyped > 0) {
    const count = result.typeInfo.untyped;
    return `${count} ${label} row${count === 1 ? ' has' : 's have'} a Type value that is not DR or CR, so ${count === 1 ? 'that amount keeps' : 'those amounts keep'} ${count === 1 ? 'its' : 'their'} sign as written.`;
  }
  return '';
}

const isReady = (dataset: Dataset | null): boolean => {
  if (!dataset) return false;
  const { mapping } = dataset;
  if (mapping.date === undefined) return false;
  return (
    mapping.debit !== undefined ||
    mapping.credit !== undefined ||
    mapping.amount !== undefined
  );
};

function scrollTop() {
  if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
}

function SectionHead({
  number,
  title,
  meta,
  onDownload,
}: {
  number: string;
  title: string;
  meta: string;
  onDownload?: () => void;
}) {
  return (
    <div className="section-head">
      <div className="section-label">
        <span className="eyebrow accent">{number}</span>
        <h2 className="section-title">{title}</h2>
      </div>
      <div className="section-meta">
        <span>{meta}</span>
        {onDownload ? (
          <button type="button" className="download" onClick={onDownload}>
            Download CSV
          </button>
        ) : null}
      </div>
    </div>
  );
}

function FileBox({
  side,
  dataset,
  onFile,
}: {
  side: Side;
  dataset: Dataset | null;
  onFile: (side: Side, file: File) => void;
}) {
  return (
    <div>
      <label className="file">
        <span className="label">
          {side === 'bank' ? 'Bank statement CSV' : 'Ledger export CSV'}
        </span>
        <input
          type="file"
          accept=".csv,text/csv"
          style={{ marginTop: '10px' }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) onFile(side, file);
          }}
        />
      </label>
      <p className="file-note">
        {dataset
          ? `${dataset.name} · ${Math.max(dataset.table.length - 1, 0)} rows`
          : side === 'bank'
            ? 'The statement you download from the bank. Date, narration and debit/credit columns are typical.'
            : 'The ledger, trial balance export or transaction list from your accounting file.'}
      </p>
    </div>
  );
}

function MappingPanel({
  side,
  dataset,
  onField,
  onFile,
}: {
  side: Side;
  dataset: Dataset | null;
  onField: (side: Side, field: Field, value: string) => void;
  onFile: (side: Side, file: File) => void;
}) {
  return (
    <div>
      <div className="map-head">
        <span className="eyebrow">{side === 'bank' ? 'Bank statement' : 'Ledger / books'}</span>
        <span className="map-filename">{dataset?.name ?? 'No file loaded'}</span>
      </div>

      {dataset ? (
        <>
          <div className="map-grid">
            {FIELD_DEFS.map((definition) => {
              const selected = dataset.mapping[definition.field];
              return (
                <label className="map-field" key={definition.field}>
                  <span className="label">{definition.label}</span>
                  <select
                    key={`${dataset.name}:${definition.field}:${selected ?? 'none'}`}
                    defaultValue={selected === undefined ? '' : String(selected)}
                    onChange={(event) => onField(side, definition.field, event.target.value)}
                  >
                    <option value="">Not mapped</option>
                    {dataset.headers.map((header, index) => (
                      <option key={`${header}-${index}`} value={String(index)}>
                        {header}
                      </option>
                    ))}
                  </select>
                </label>
              );
            })}
          </div>

          <p className="fine" style={{ marginTop: '12px' }}>
            Type / Dr–Cr is used only with a single Amount column. DR makes the amount
            negative; CR makes it positive. Debit and credit columns win when both are
            mapped.
          </p>

          <div className="preview">
            <span className="label">First rows, as read</span>
            <div className="tablewrap" style={{ marginTop: '8px' }}>
              <table className="data">
                <thead>
                  <tr>
                    {dataset.headers.map((header, index) => (
                      <th key={`${header}-${index}`} scope="col">
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {dataset.table.slice(1, 3).map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {dataset.headers.map((_, cellIndex) => (
                        <td key={cellIndex}>{row[cellIndex] ?? ''}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <label className="file" style={{ marginTop: '14px' }}>
            <span className="label">Replace file</span>
            <input
              type="file"
              accept=".csv,text/csv"
              style={{ marginTop: '8px' }}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) onFile(side, file);
              }}
            />
          </label>
        </>
      ) : (
        <label className="file">
          <span className="label">Choose a CSV</span>
          <input
            type="file"
            accept=".csv,text/csv"
            style={{ marginTop: '10px' }}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onFile(side, file);
            }}
          />
        </label>
      )}
    </div>
  );
}

function RowButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="linkbtn" onClick={onClick}>
      {label}
    </button>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="empty">{children}</p>;
}

export default function Page() {
  const [phase, setPhase] = useState<Phase>('input');
  const [bank, setBank] = useState<Dataset | null>(null);
  const [books, setBooks] = useState<Dataset | null>(null);
  const [notice, setNotice] = useState('');
  const [tolerance, setTolerance] = useState(3);
  const [threshold, setThreshold] = useState(0.6);
  const [peek, setPeek] = useState<Peek | null>(null);

  const built = useMemo(() => {
    if (!bank || !books) return null;
    return {
      bank: buildRows(bank.table, bank.mapping, 'bank'),
      books: buildRows(books.table, books.mapping, 'books'),
    };
  }, [bank, books]);

  const outcome: Outcome | null = useMemo(() => {
    if (!built) return null;
    if (built.bank.error || built.books.error) return null;
    if (!built.bank.rows.length || !built.books.rows.length) return null;
    return reconcile(built.bank.rows, built.books.rows, {
      dateToleranceDays: tolerance,
      fuzzyThreshold: threshold,
    });
  }, [built, tolerance, threshold]);

  const canRun = isReady(bank) && isReady(books) && Boolean(outcome);

  async function loadFile(side: Side, file: File) {
    setNotice('');
    try {
      const text = await file.text();
      const table = parseCsv(text);
      if (table.length < 2) {
        setNotice(`${file.name} has a header but no data rows.`);
        return;
      }
      const headers = table[0].map(
        (header, index) => header.trim() || `Column ${index + 1}`,
      );
      const dataset: Dataset = {
        name: file.name,
        table,
        headers,
        mapping: detectMapping(headers),
      };
      if (side === 'bank') setBank(dataset);
      else setBooks(dataset);
      setPhase('mapping');
    } catch {
      setNotice(`Could not read ${file.name}. Check that it is a plain CSV file.`);
    }
  }

  function loadSample() {
    const sample = generateSample();
    const bankTable = parseCsv(sample.bankCsv);
    const booksTable = parseCsv(sample.booksCsv);
    const bankHeaders = bankTable[0].map((header, index) => header.trim() || `Column ${index + 1}`);
    const booksHeaders = booksTable[0].map((header, index) => header.trim() || `Column ${index + 1}`);
    setBank({
      name: sample.bankName,
      table: bankTable,
      headers: bankHeaders,
      mapping: detectMapping(bankHeaders),
    });
    setBooks({
      name: sample.booksName,
      table: booksTable,
      headers: booksHeaders,
      mapping: detectMapping(booksHeaders),
    });
    setNotice('');
    setPhase('results');
    scrollTop();
  }

  function updateField(side: Side, field: Field, value: string) {
    const apply = (dataset: Dataset | null): Dataset | null => {
      if (!dataset) return dataset;
      const mapping: Mapping = { ...dataset.mapping };
      if (value === '') delete mapping[field];
      else mapping[field] = Number(value);
      return { ...dataset, mapping };
    };
    if (side === 'bank') setBank(apply);
    else setBooks(apply);
  }

  function reset() {
    setBank(null);
    setBooks(null);
    setNotice('');
    setPeek(null);
    setPhase('input');
    scrollTop();
  }

  const openMatch = (match: Match) => {
    setPeek({
      title: `Pair ${match.id} · ${RULE_LABEL[match.rule]}`,
      rows: [
        { label: 'Bank', row: match.bank },
        { label: 'Ledger', row: match.books },
      ],
    });
  };

  const openUnmatched = (item: Unmatched) => {
    setPeek({
      title: `${item.reasonLabel} · ${item.row.side === 'bank' ? 'Bank' : 'Ledger'} row ${item.row.id}`,
      rows: [{ label: item.row.side === 'bank' ? 'Bank' : 'Ledger', row: item.row }],
    });
  };

  const openRow = (label: string, row: ReconRow) => {
    setPeek({ title: `${label} row ${row.id}`, rows: [{ label, row }] });
  };

  function downloadMatched() {
    const rows: (string | number)[][] = [
      [
        'Bank date',
        'Bank description',
        'Bank reference',
        'Bank amount',
        'Books date',
        'Books description',
        'Books reference',
        'Books amount',
        'Rule',
        'Days apart',
        'Description similarity',
        'Bank row',
        'Books row',
      ],
    ];
    for (const match of outcome?.matched ?? []) {
      rows.push([
        match.bank.date,
        match.bank.description,
        match.bank.reference,
        match.bank.amount.toFixed(2),
        match.books.date,
        match.books.description,
        match.books.reference,
        match.books.amount.toFixed(2),
        RULE_LABEL[match.rule],
        match.dayGap,
        match.similarity,
        match.bank.id,
        match.books.id,
      ]);
    }
    downloadCsv('close-keeper-matched.csv', rows);
  }

  function downloadBankOnly() {
    const rows: (string | number)[][] = [
      ['Date', 'Description', 'Reference', 'Amount', 'Suggested reason', 'Detail', 'Row'],
    ];
    for (const item of outcome?.bankOnly ?? []) {
      rows.push([
        item.row.date,
        item.row.description,
        item.row.reference,
        item.row.amount.toFixed(2),
        item.reasonLabel,
        item.detail,
        item.row.id,
      ]);
    }
    downloadCsv('close-keeper-in-bank-not-books.csv', rows);
  }

  function downloadBooksOnly() {
    const rows: (string | number)[][] = [
      ['Date', 'Description', 'Reference', 'Amount', 'Suggested reason', 'Detail', 'Row'],
    ];
    for (const item of outcome?.booksOnly ?? []) {
      rows.push([
        item.row.date,
        item.row.description,
        item.row.reference,
        item.row.amount.toFixed(2),
        item.reasonLabel,
        item.detail,
        item.row.id,
      ]);
    }
    downloadCsv('close-keeper-in-books-not-bank.csv', rows);
  }

  function downloadDifferences() {
    const rows: (string | number)[][] = [
      ['Date', 'Description', 'Bank amount', 'Books amount', 'Difference', 'Rule', 'Bank row', 'Books row'],
    ];
    for (const match of outcome?.amountDifferences ?? []) {
      rows.push([
        match.bank.date,
        match.bank.description,
        match.bank.amount.toFixed(2),
        match.books.amount.toFixed(2),
        match.delta.toFixed(2),
        RULE_LABEL[match.rule],
        match.bank.id,
        match.books.id,
      ]);
    }
    downloadCsv('close-keeper-amount-differences.csv', rows);
  }

  function downloadDuplicates() {
    const rows: (string | number)[][] = [
      ['Side', 'Date', 'Description', 'Reference', 'Amount', 'Copies', 'Original row', 'Duplicate row'],
    ];
    for (const group of outcome?.duplicates ?? []) {
      for (const copy of group.duplicates) {
        rows.push([
          group.side,
          copy.date,
          copy.description,
          copy.reference,
          copy.amount.toFixed(2),
          group.duplicates.length + 1,
          group.original.id,
          copy.id,
        ]);
      }
    }
    downloadCsv('close-keeper-duplicates.csv', rows);
  }

  const skippedBank = built?.bank.skipped ?? 0;
  const skippedBooks = built?.books.skipped ?? 0;

  return (
    <main className="page">
      <header className="masthead">
        <div className="brand">Close Keeper</div>
        <div className="masthead-meta">
          <span>Month-end reconciliation</span>
          <span>Version 1</span>
        </div>
      </header>

      {phase === 'input' ? (
        <>
          <section className="hero">
            <span className="eyebrow accent">Bank statement × ledger</span>
            <h1>Find the gap before the close.</h1>
            <p className="lede">
              Two files go in: what the bank says and what your books say. Close Keeper
              pairs the lines with fixed rules, shows the rule behind every pair, and
              writes the remaining gaps in plain English. All matching is plain code.
            </p>
          </section>

          <section className="block">
            <div className="section-head">
              <div className="section-label">
                <span className="eyebrow accent">01</span>
                <h2 className="section-title">Source files</h2>
              </div>
              <div className="section-meta">
                <span>CSV · comma separated</span>
              </div>
            </div>

            <div className="grid12" style={{ marginTop: '20px' }}>
              <div className="span4">
                <FileBox side="bank" dataset={bank} onFile={loadFile} />
              </div>
              <div className="span4">
                <FileBox side="books" dataset={books} onFile={loadFile} />
              </div>
              <div className="span4">
                <div className="sample-box">
                  <span className="eyebrow">No files to hand?</span>
                  <p>
                    Load a fake November: 80 bank rows, 75 ledger rows, naira amounts.
                    It has planted timing gaps, a duplicate, a short payment and two
                    unrecorded receipts.
                  </p>
                  <div>
                    <button type="button" className="linkbtn" onClick={loadSample}>
                      Load sample data
                    </button>
                  </div>
                  <p className="fine">
                    Files stay in this browser tab. Nothing is uploaded, stored or sent
                    to a server. There is no account and no database.
                  </p>
                </div>
              </div>
            </div>

            {notice ? <p className="notice">{notice}</p> : null}
          </section>

          <section className="block">
            <div className="section-head">
              <div className="section-label">
                <span className="eyebrow accent">02</span>
                <h2 className="section-title">How the match works</h2>
              </div>
              <div className="section-meta">
                <span>Deterministic</span>
              </div>
            </div>
            <div className="grid12" style={{ marginTop: '20px' }}>
              <div className="span7">
                <ol className="rules">
                  <li>
                    <span className="n">01</span>
                    <span>Exact amount and the same date. The tightest rule, used first.</span>
                  </li>
                  <li>
                    <span className="n">02</span>
                    <span>
                      Same amount inside your date window (3 days by default). The closest
                      date wins.
                    </span>
                  </li>
                  <li>
                    <span className="n">03</span>
                    <span>Same amount and the same reference, whatever the date.</span>
                  </li>
                  <li>
                    <span className="n">04</span>
                    <span>
                      Same amount and close wording, at or above your threshold, within{' '}
                      {DESCRIPTION_WINDOW_DAYS} days.
                    </span>
                  </li>
                  <li>
                    <span className="n">05</span>
                    <span>
                      Near amounts with a shared reference or close wording become amount
                      differences, not matches.
                    </span>
                  </li>
                </ol>
              </div>
              <div className="span5">
                <p className="fine" style={{ fontSize: '13px' }}>
                  A repeated line on the same side, with the same amount and date and
                  either the same reference or near-identical wording, is held out as a
                  duplicate before matching starts. Each rule reads only the fields you
                  map. Amounts are never rounded, guessed or changed.
                </p>
                <p className="fine" style={{ fontSize: '13px', marginTop: '14px' }}>
                  Debit becomes money out and credit becomes money in, so both sides carry
                  the same sign. If a file has one amount column, it is used exactly as
                  written.
                </p>
              </div>
            </div>
          </section>
        </>
      ) : null}

      {phase === 'mapping' ? (
        <section className="block" style={{ marginTop: '40px' }}>
          <SectionHead
            number="02"
            title="Column mapping"
            meta="Auto-detected. Change any column."
          />
          <p className="fine" style={{ marginTop: '14px' }}>
            Check that each field points at the right column. The preview is the raw file,
            before any rule runs.
          </p>

          <div className="grid12" style={{ marginTop: '20px' }}>
            <div className="span6">
              <MappingPanel
                side="bank"
                dataset={bank}
                onField={updateField}
                onFile={loadFile}
              />
            </div>
            <div className="span6">
              <MappingPanel
                side="books"
                dataset={books}
                onField={updateField}
                onFile={loadFile}
              />
            </div>
          </div>

          {built && (built.bank.error || built.books.error) ? (
            <p className="notice">
              {built.bank.error ?? built.books.error} Map a date and a debit, credit or
              amount column on each side.
            </p>
          ) : null}
          {notice ? <p className="notice">{notice}</p> : null}

          <div className="actions">
            <button
              type="button"
              className="btn primary"
              disabled={!canRun}
              onClick={() => {
                setPhase('results');
                scrollTop();
              }}
            >
              Match the two files
            </button>
            <button type="button" className="btn ghost" onClick={loadSample}>
              Use sample data
            </button>
            <button type="button" className="btn ghost" onClick={reset}>
              Start over
            </button>
          </div>
          <p className="fine" style={{ marginTop: '16px' }}>
            {built
              ? `${built.bank.rows.length} bank rows and ${built.books.rows.length} ledger rows are ready. ${
                  skippedBank + skippedBooks > 0
                    ? `${skippedBank + skippedBooks} rows will be skipped because the date or amount is empty or zero.`
                    : 'No rows will be skipped.'
                }`
              : 'Pick a file for each side.'}
          </p>
          {built && bank && books
            ? [typeNote(built.bank, bank, 'bank'), typeNote(built.books, books, 'ledger')]
                .filter(Boolean)
                .map((note) => (
                  <p className="fine" key={note} style={{ marginTop: '8px' }}>
                    {note}
                  </p>
                ))
            : null}
        </section>
      ) : null}

      {phase === 'results' && outcome && bank && books ? (
        <>
          <section className="results-hero">
            <span className="eyebrow accent">Reconciliation note</span>
            <h1>What the two files say.</h1>
            <div className="toolbar">
              <span className="files">
                {bank.name} · {books.name}
              </span>
              <div className="tools">
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => {
                    setPhase('mapping');
                    scrollTop();
                  }}
                >
                  Adjust columns
                </button>
                <button type="button" className="btn ghost" onClick={reset}>
                  New files
                </button>
              </div>
            </div>
          </section>

          <section className="summary">
            <div className="grid12">
              <div className="span7">
                <p className="note">{outcome.summary.lead}</p>
                <p className="narrative">
                  {outcome.summary.bankRows} bank rows against {outcome.summary.booksRows}{' '}
                  ledger rows. {outcome.summary.matchedCount} line
                  {outcome.summary.matchedCount === 1 ? '' : 's'} paired, worth{' '}
                  {money(outcome.summary.matchedValue)} on the bank side. Still open:{' '}
                  {outcome.summary.bankOnlyCount} bank line
                  {outcome.summary.bankOnlyCount === 1 ? '' : 's'} worth{' '}
                  {money(outcome.summary.bankOnlyValue)} and{' '}
                  {outcome.summary.booksOnlyCount} ledger line
                  {outcome.summary.booksOnlyCount === 1 ? '' : 's'} worth{' '}
                  {money(outcome.summary.booksOnlyValue)}.
                  {outcome.summary.duplicateCount > 0
                    ? ` ${outcome.summary.duplicateCount} duplicate line${outcome.summary.duplicateCount === 1 ? ' is' : 's are'} held out.`
                    : ''}
                  {outcome.summary.amountDifferenceCount > 0
                    ? ` ${outcome.summary.amountDifferenceCount} near-match${outcome.summary.amountDifferenceCount === 1 ? '' : 'es'} ${outcome.summary.amountDifferenceCount === 1 ? 'differs' : 'differ'} by ${money(outcome.summary.amountDifferenceValue)} in total.`
                    : ''}
                </p>
              </div>
              <dl className="span5 figures">
                <div className="figure">
                  <dt>Bank rows</dt>
                  <dd>{outcome.summary.bankRows}</dd>
                </div>
                <div className="figure">
                  <dt>Ledger rows</dt>
                  <dd>{outcome.summary.booksRows}</dd>
                </div>
                <div className="figure">
                  <dt>Matched</dt>
                  <dd>{outcome.summary.matchedCount}</dd>
                </div>
                <div className="figure">
                  <dt>Duplicates</dt>
                  <dd>{outcome.summary.duplicateCount}</dd>
                </div>
                <div className="figure">
                  <dt>Unmatched bank</dt>
                  <dd className="accent">{money(outcome.summary.bankOnlyValue)}</dd>
                </div>
                <div className="figure">
                  <dt>Unmatched books</dt>
                  <dd className="accent">{money(outcome.summary.booksOnlyValue)}</dd>
                </div>
              </dl>
            </div>

            <div className="biggest">
              <div className="section-head">
                <div className="section-label">
                  <span className="eyebrow accent">a</span>
                  <h2 className="section-title">The three biggest exceptions</h2>
                </div>
                <div className="section-meta">
                  <span>By value</span>
                </div>
              </div>
              {outcome.summary.biggest.length ? (
                <div className="tablewrap">
                  <table className="data">
                    <thead>
                      <tr>
                        <th scope="col">Side</th>
                        <th scope="col">Date</th>
                        <th scope="col">Description</th>
                        <th scope="col">Why it is open</th>
                        <th scope="col" className="num">Amount</th>
                        <th scope="col">Row</th>
                      </tr>
                    </thead>
                    <tbody>
                      {outcome.summary.biggest.map((item) => (
                        <tr key={`${item.side}-${item.row.id}`}>
                          <td>{item.side === 'bank' ? 'Bank' : 'Books'}</td>
                          <td>{formatDate(item.row.date)}</td>
                          <td>
                            {item.row.description || 'No description'}
                            <span className="sub">{item.row.reference || 'No reference'}</span>
                          </td>
                          <td>{item.kind}</td>
                          <td className="num">{money(item.amount)}</td>
                          <td>
                            <RowButton
                              label={item.row.id}
                              onClick={() => openRow(item.side === 'bank' ? 'Bank' : 'Ledger', item.row)}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty>No exceptions. Every line has a partner.</Empty>
              )}
            </div>
          </section>

          <section className="block">
            <SectionHead
              number="01"
              title="Amount differences"
              meta={`${outcome.summary.amountDifferenceCount} pair${outcome.summary.amountDifferenceCount === 1 ? '' : 's'} · ${money(outcome.summary.amountDifferenceValue)}`}
              onDownload={downloadDifferences}
            />
            <p className="fine" style={{ marginTop: '10px' }}>
              Same reference or close wording, dates inside the window, but the naira value
              does not agree. Check bank charges, short payments and FX.
            </p>
            {outcome.amountDifferences.length ? (
              <div className="tablewrap" style={{ marginTop: '10px' }}>
                <table className="data">
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Description</th>
                      <th scope="col" className="num">Bank</th>
                      <th scope="col" className="num">Books</th>
                      <th scope="col" className="num">Difference</th>
                      <th scope="col">Rule</th>
                      <th scope="col">Rows</th>
                    </tr>
                  </thead>
                  <tbody>
                    {outcome.amountDifferences.map((match) => (
                      <tr key={match.id}>
                        <td>{formatDate(match.bank.date)}</td>
                        <td>
                          {match.bank.description || 'No description'}
                          <span className="sub">
                            {match.bank.reference || 'No reference'} · {match.books.description || 'No books description'}
                          </span>
                        </td>
                        <td className="num">{money(match.bank.amount)}</td>
                        <td className="num">{money(match.books.amount)}</td>
                        <td className="num">{money(match.delta)}</td>
                        <td>
                          <span className="rule accent">Rule 5</span>
                        </td>
                        <td>
                          <RowButton
                            label={`${match.bank.id} + ${match.books.id}`}
                            onClick={() => openMatch(match)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty>No amount differences inside the window.</Empty>
            )}
          </section>

          <section className="block">
            <SectionHead
              number="02"
              title="In bank, not in books"
              meta={`${outcome.summary.bankOnlyCount} line${outcome.summary.bankOnlyCount === 1 ? '' : 's'} · ${money(outcome.summary.bankOnlyValue)}`}
              onDownload={downloadBankOnly}
            />
            {outcome.bankOnly.length ? (
              <div className="tablewrap" style={{ marginTop: '10px' }}>
                <table className="data">
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Description</th>
                      <th scope="col">Reference</th>
                      <th scope="col" className="num">Amount</th>
                      <th scope="col">Suggested reason</th>
                      <th scope="col">Row</th>
                    </tr>
                  </thead>
                  <tbody>
                    {outcome.bankOnly.map((item) => (
                      <tr key={item.row.id}>
                        <td>{formatDate(item.row.date)}</td>
                        <td>{item.row.description || 'No description'}</td>
                        <td>{item.row.reference || '—'}</td>
                        <td className="num">{money(item.row.amount)}</td>
                        <td>
                          <span className="reason">{item.reasonLabel}</span>
                          <span className="reason-detail">{item.detail}</span>
                        </td>
                        <td>
                          <RowButton label={item.row.id} onClick={() => openUnmatched(item)} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty>Every bank line has a ledger partner.</Empty>
            )}
          </section>

          <section className="block">
            <SectionHead
              number="03"
              title="In books, not in bank"
              meta={`${outcome.summary.booksOnlyCount} line${outcome.summary.booksOnlyCount === 1 ? '' : 's'} · ${money(outcome.summary.booksOnlyValue)}`}
              onDownload={downloadBooksOnly}
            />
            {outcome.booksOnly.length ? (
              <div className="tablewrap" style={{ marginTop: '10px' }}>
                <table className="data">
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Description</th>
                      <th scope="col">Reference</th>
                      <th scope="col" className="num">Amount</th>
                      <th scope="col">Suggested reason</th>
                      <th scope="col">Row</th>
                    </tr>
                  </thead>
                  <tbody>
                    {outcome.booksOnly.map((item) => (
                      <tr key={item.row.id}>
                        <td>{formatDate(item.row.date)}</td>
                        <td>{item.row.description || 'No description'}</td>
                        <td>{item.row.reference || '—'}</td>
                        <td className="num">{money(item.row.amount)}</td>
                        <td>
                          <span className="reason">{item.reasonLabel}</span>
                          <span className="reason-detail">{item.detail}</span>
                        </td>
                        <td>
                          <RowButton label={item.row.id} onClick={() => openUnmatched(item)} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty>Every ledger line has a bank partner.</Empty>
            )}
          </section>

          <section className="block">
            <SectionHead
              number="04"
              title="Duplicates"
              meta={`${outcome.summary.duplicateCount} extra line${outcome.summary.duplicateCount === 1 ? '' : 's'}`}
              onDownload={downloadDuplicates}
            />
            <p className="fine" style={{ marginTop: '10px' }}>
              Held out of matching: same side, same amount and date, and the same reference
              or near-identical wording. Check the source file before you remove anything.
            </p>
            {outcome.duplicates.length ? (
              <div className="tablewrap" style={{ marginTop: '10px' }}>
                <table className="data">
                  <thead>
                    <tr>
                      <th scope="col">Side</th>
                      <th scope="col">Date</th>
                      <th scope="col">Description</th>
                      <th scope="col">Reference</th>
                      <th scope="col" className="num">Amount</th>
                      <th scope="col">Status</th>
                      <th scope="col">Rows</th>
                    </tr>
                  </thead>
                  <tbody>
                    {outcome.duplicates.flatMap((group) =>
                      group.duplicates.map((copy) => (
                        <tr key={copy.id}>
                          <td>{group.side === 'bank' ? 'Bank' : 'Books'}</td>
                          <td>{formatDate(copy.date)}</td>
                          <td>{copy.description || 'No description'}</td>
                          <td>{copy.reference || '—'}</td>
                          <td className="num">{money(copy.amount)}</td>
                          <td>
                            <span className="reason">Duplicate</span>
                            <span className="reason-detail">
                              Same as {group.original.id}, with {group.duplicates.length + 1}{' '}
                              copies on this side.
                            </span>
                          </td>
                          <td>
                            <RowButton
                              label={`${group.original.id} / ${copy.id}`}
                              onClick={() =>
                                setPeek({
                                  title: `Duplicate · ${group.original.id} and ${copy.id}`,
                                  rows: [
                                    {
                                      label: `${group.side === 'bank' ? 'Bank' : 'Ledger'} original`,
                                      row: group.original,
                                    },
                                    {
                                      label: `${group.side === 'bank' ? 'Bank' : 'Ledger'} duplicate`,
                                      row: copy,
                                    },
                                  ],
                                })
                              }
                            />
                          </td>
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty>No duplicate lines found on either side.</Empty>
            )}
          </section>

          <section className="block">
            <SectionHead
              number="05"
              title="Matched pairs"
              meta={`${outcome.summary.matchedCount} pair${outcome.summary.matchedCount === 1 ? '' : 's'} · ${money(outcome.summary.matchedValue)}`}
              onDownload={downloadMatched}
            />
            {outcome.matched.length ? (
              <div className="tablewrap" style={{ marginTop: '10px' }}>
                <table className="data">
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Bank line</th>
                      <th scope="col">Ledger line</th>
                      <th scope="col" className="num">Amount</th>
                      <th scope="col">Rule</th>
                      <th scope="col">Rows</th>
                    </tr>
                  </thead>
                  <tbody>
                    {outcome.matched.map((match) => (
                      <tr key={match.id}>
                        <td>{formatDate(match.bank.date)}</td>
                        <td>
                          {match.bank.description || 'No description'}
                          <span className="sub">{match.bank.reference || 'No reference'}</span>
                        </td>
                        <td>
                          {match.books.description || 'No description'}
                          <span className="sub">
                            {match.books.reference || 'No reference'} · {formatDate(match.books.date)}
                          </span>
                        </td>
                        <td className="num">{money(match.bank.amount)}</td>
                        <td>
                          <span className="rule">{RULE_LABEL[match.rule]}</span>
                        </td>
                        <td>
                          <RowButton
                            label={`${match.bank.id} + ${match.books.id}`}
                            onClick={() => openMatch(match)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty>No pairs under the current rules.</Empty>
            )}
          </section>

          <section className="block">
            <div className="section-head">
              <div className="section-label">
                <span className="eyebrow accent">06</span>
                <h2 className="section-title">Rules in use</h2>
              </div>
              <div className="section-meta">
                <span>Change and the table updates</span>
              </div>
            </div>
            <div className="grid12" style={{ marginTop: '18px' }}>
              <div className="span4">
                <p className="fine">
                  Every pair above came from these settings. Change one and the whole page
                  recalculates in this tab. A wider window finds more pairs; a higher
                  description threshold is stricter.
                </p>
              </div>
              <div className="span4">
                <div className="settings">
                  <label className="field">
                    <span className="label">Date window (days)</span>
                    <input
                      type="number"
                      min={0}
                      max={30}
                      step={1}
                      value={tolerance}
                      onChange={(event) => {
                        const next = Number(event.target.value);
                        setTolerance(Number.isFinite(next) ? Math.min(30, Math.max(0, Math.round(next))) : 0);
                      }}
                    />
                    <span className="field-hint">
                      Applied to rule 2, rule 5 and the description rule. Default 3.
                    </span>
                  </label>
                  <label className="field" style={{ marginTop: '4px' }}>
                    <span className="label">Description threshold</span>
                    <input
                      type="range"
                      min={30}
                      max={95}
                      step={5}
                      value={Math.round(threshold * 100)}
                      onChange={(event) => setThreshold(Number(event.target.value) / 100)}
                    />
                    <span className="field-row">
                      <span>{Math.round(threshold * 100)}% similar</span>
                      <span className="mono">rule 4</span>
                    </span>
                    <span className="field-hint">
                      Character-pair similarity after common banking words are removed.
                    </span>
                  </label>
                </div>
              </div>
              <div className="span4">
                <div className="download-row" style={{ marginTop: 0 }}>
                  <button type="button" className="download" onClick={downloadMatched}>
                    Matched pairs CSV
                  </button>
                  <button type="button" className="download" onClick={downloadBankOnly}>
                    Bank only CSV
                  </button>
                  <button type="button" className="download" onClick={downloadBooksOnly}>
                    Books only CSV
                  </button>
                  <button type="button" className="download" onClick={downloadDuplicates}>
                    Duplicates CSV
                  </button>
                  <button type="button" className="download" onClick={downloadDifferences}>
                    Amount differences CSV
                  </button>
                </div>
                <p className="fine" style={{ marginTop: '18px' }}>
                  Dates are read day first (05/11/2026 is 5 November). Debit is money out,
                  credit is money in.
                </p>
              </div>
            </div>
          </section>

          <p className="footnote">
            {skippedBank + skippedBooks > 0
              ? `${skippedBank + skippedBooks} rows were skipped because the date or amount is empty, zero or unreadable. `
              : ''}
            These results come from the two files in this tab. Nothing was uploaded. Check
            every exception against the source documents before you post a correction.
          </p>
          {built
            ? [typeNote(built.bank, bank, 'bank'), typeNote(built.books, books, 'ledger')]
                .filter(Boolean)
                .map((note) => (
                  <p className="fine" key={note} style={{ marginTop: '8px' }}>
                    {note}
                  </p>
                ))
            : null}
        </>
      ) : null}

      {phase === 'results' && !outcome ? (
        <section className="block">
          <SectionHead number="02" title="Cannot match yet" meta="Check the columns" />
          <p className="notice">
            {built?.bank.error ?? built?.books.error ?? notice ?? 'Load a bank file and a ledger file first.'}
          </p>
          <div className="actions">
            <button type="button" className="btn primary" onClick={() => setPhase('mapping')}>
              Adjust columns
            </button>
            <button type="button" className="btn ghost" onClick={reset}>
              New files
            </button>
          </div>
        </section>
      ) : null}

      {peek ? (
        <div className="sheet" role="dialog" aria-label="Row detail">
          <div className="sheet-inner">
            <div className="sheet-head">
              <span className="eyebrow">{peek.title}</span>
              <button type="button" className="linkbtn" onClick={() => setPeek(null)}>
                Close
              </button>
            </div>
            <div className="grid12">
              {peek.rows.map((entry) => (
                <div className="span6" key={`${entry.label}-${entry.row.id}`}>
                  <div className="sheet-row-head">
                    <span className="label">
                      {entry.label} row {entry.row.id}
                    </span>
                    <span className="mono">CSV line {entry.row.line}</span>
                  </div>
                  <table className="raw">
                    <tbody>
                      {Object.entries(entry.row.raw).length ? (
                        Object.entries(entry.row.raw).map(([key, value]) => (
                          <tr key={key}>
                            <th scope="row">{key}</th>
                            <td>{value}</td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <th scope="row">Read values</th>
                          <td>
                            {entry.row.date} · {entry.row.description} · {entry.row.reference} ·{' '}
                            {money(entry.row.amount)}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
            <p className="fine" style={{ marginTop: '14px' }}>
              Raw values exactly as they appeared in the file. Close Keeper does not change
              them.
            </p>
          </div>
        </div>
      ) : null}
    </main>
  );
}

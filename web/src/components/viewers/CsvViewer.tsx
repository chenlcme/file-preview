import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from "lucide-react";
import Papa from "papaparse";
import { useDeferredValue, useMemo, useState } from "react";
import { useI18n } from "../../lib/i18n";
import { CodeViewer } from "./CodeViewer";
import { TruncationNotice, ViewerSearch } from "./shared";
import type { TextViewerProps } from "./shared";

const pageSize = 200;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
type Sort = { column: number; direction: "asc" | "desc" };

function CsvTable(props: TextViewerProps) {
  const { locale, t } = useI18n();
  const [header, setHeader] = useState(true);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>();
  const [page, setPage] = useState(0);
  const filter = useDeferredValue(query.trim().toLowerCase());
  const { content, meta } = props;
  const parsed = useMemo(() => {
    const { data, errors } = Papa.parse<string[]>(content.content, {
      delimiter: meta.ext.toLowerCase().replace(/^\./, "") === "tsv" ? "\t" : ",",
      header: false,
      skipEmptyLines: "greedy",
    });
    const columns = data.reduce((max, row) => Math.max(max, row.length), 0);
    return { data, columns, error: errors[0]?.message };
  }, [content.content, meta.ext]);

  const rows = useMemo(() => {
    const raw = header ? parsed.data.slice(1) : parsed.data;
    const filtered = filter ? raw.filter((row) => row.some((value) => value.toLowerCase().includes(filter))) : raw;
    if (!sort || sort.column >= parsed.columns) return filtered;
    const { column, direction } = sort;
    return [...filtered].sort((a, b) => (direction === "asc" ? 1 : -1) * collator.compare(a[column] ?? "", b[column] ?? ""));
  }, [parsed, filter, header, sort]);
  const totalRows = Math.max(0, parsed.data.length - Number(header));
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const activePage = Math.min(page, pageCount - 1);
  const start = activePage * pageSize;
  const columns = Array.from({ length: parsed.columns }, (_, column) => column);

  function sortColumn(column: number) {
    setSort((current) => current?.column !== column ? { column, direction: "asc" }
      : current.direction === "asc" ? { column, direction: "desc" } : undefined);
    setPage(0);
  }

  return <section className="fp-panel" aria-label={t("csv.label")}>
    <div className="fp-toolbar" data-no-print="true">
      <ViewerSearch aria-label={t("csv.filterLabel")} placeholder={t("csv.filterPlaceholder")} value={query} onChange={(event) => {
        setQuery(event.target.value);
        setPage(0);
      }} />
      <label className="fp-check"><input type="checkbox" checked={header} onChange={(event) => {
        setHeader(event.target.checked);
        setPage(0);
      }} /> {t("csv.firstRowHeader")}</label>
      <span className="fp-spacer" />
      <span className="fp-stat" role="status">
        {rows.length !== totalRows
          ? t("csv.statsFiltered", {
              filtered: rows.length.toLocaleString(locale),
              total: totalRows.toLocaleString(locale),
              cols: parsed.columns.toLocaleString(locale),
            })
          : t("csv.statsTotal", {
              total: totalRows.toLocaleString(locale),
              cols: parsed.columns.toLocaleString(locale),
            })}
      </span>
    </div>
    {content.truncated && <TruncationNotice {...props} />}
    {parsed.error && <p className="fp-notice fp-error" role="status">{parsed.error}</p>}
    {columns.length > 0 && <div className="fp-csv-scroll fp-overflow" tabIndex={0} aria-label={t("csv.tableLabel")}>
      <table className="fp-csv">
        <thead><tr>{columns.map((column) => {
          const direction = sort?.column === column ? sort.direction : undefined;
          const SortIcon = direction === "asc" ? ArrowUp : direction === "desc" ? ArrowDown : ArrowUpDown;
          return <th scope="col" key={column} aria-sort={direction === "asc" ? "ascending" : direction === "desc" ? "descending" : undefined}>
            <button type="button" onClick={() => sortColumn(column)}>
              {header && parsed.data[0]?.[column] ? parsed.data[0][column] : t("csv.column", { index: column + 1 })}
              <SortIcon size={13} aria-hidden />
            </button>
          </th>;
        })}</tr></thead>
        <tbody>{rows.slice(start, start + pageSize).map((row, index) => <tr key={start + index}>
          {columns.map((column) => <td key={column}>{row[column]}</td>)}
        </tr>)}</tbody>
      </table>
    </div>}
    {!rows.length && <p className="main-message" role="status">{filter ? t("csv.noMatch") : t("csv.noRows")}</p>}
    {pageCount > 1 && <div className="fp-toolbar fp-footer" data-no-print="true">
      <span className="fp-stat">
        {t("csv.pageRange", {
          start: (start + 1).toLocaleString(locale),
          end: Math.min(start + pageSize, rows.length).toLocaleString(locale),
          total: rows.length.toLocaleString(locale),
        })}
      </span>
      <span className="fp-spacer" />
      <button type="button" className="fp-button" aria-label={t("csv.prevPage")} disabled={activePage === 0}
        onClick={() => setPage(activePage - 1)}><ChevronLeft size={16} /></button>
      <span className="fp-stat">{activePage + 1} / {pageCount}</span>
      <button type="button" className="fp-button" aria-label={t("csv.nextPage")} disabled={activePage + 1 === pageCount}
        onClick={() => setPage(activePage + 1)}><ChevronRight size={16} /></button>
    </div>}
  </section>;
}

export function CsvViewer(props: TextViewerProps) {
  return props.mode === "source" ? <CodeViewer {...props} /> : <CsvTable {...props} />;
}

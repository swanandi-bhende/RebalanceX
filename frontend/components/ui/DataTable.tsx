import type {ReactNode} from "react";

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  align?: "left" | "right";
  className?: string;
}

interface DataTableProps<T> {
  columns: Column<T>[];
  rows: T[];
  getRowKey: (row: T) => string;
  empty?: ReactNode;
  /** Optional per-row treatment, used to highlight a winning proposal. */
  rowClassName?: (row: T) => string;
}

/** Table with the template's caps header and hairline row separators; scrolls on narrow screens. */
export function DataTable<T>({columns, rows, getRowKey, empty, rowClassName}: DataTableProps<T>) {
  if (rows.length === 0 && empty) {
    return <div className="rounded-2xl border border-dashed border-line bg-card px-6 py-12 text-center text-sm text-ink-muted">{empty}</div>;
  }

  return (
    <div className="no-scrollbar overflow-x-auto rounded-2xl border border-line bg-card">
      <table className="w-full min-w-[640px] border-collapse text-sm">
        <thead>
          <tr className="border-b border-line">
            {columns.map((column) => (
              <th
                key={column.key}
                className={`px-5 py-3 text-[10px] font-semibold uppercase tracking-widest text-ink-muted ${
                  column.align === "right" ? "text-right" : "text-left"
                } ${column.className ?? ""}`}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={getRowKey(row)}
              className={`border-b border-line/70 last:border-0 transition-colors hover:bg-panel/60 ${rowClassName?.(row) ?? ""}`}
            >
              {columns.map((column) => (
                <td
                  key={column.key}
                  className={`px-5 py-4 align-middle ${column.align === "right" ? "text-right" : "text-left"} ${
                    column.className ?? ""
                  }`}
                >
                  {column.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

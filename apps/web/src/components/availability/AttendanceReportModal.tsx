"use client";

import React, { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { ChevronLeft, ChevronRight, Download, X } from "@/components/ui/icons";

type Cell = string | number;
interface SheetPage {
  header: string[];
  rows: Cell[][];
  page: number;
  pageSize: number;
  totalEmployees: number;
}

interface Props {
  workspaceId: string;
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD
  userIds: string[]; // empty = everyone
  onClose: () => void;
  onDownload: () => void;
  isDownloading: boolean;
}

const PAGE_SIZE = 25; // employees per page; the server pages and filters, so only one page is ever loaded

const dateLabel = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

// Same rows as the downloaded CSV (built by the server in buildAttendanceRows), shown in the app.
export function AttendanceReportModal({ workspaceId, from, to, userIds, onClose, onDownload, isDownloading }: Props) {
  const [page, setPage] = useState(1);
  const [sheet, setSheet] = useState<SheetPage | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const idsParam = userIds.join(",");

  useEffect(() => setPage(1), [from, to, idsParam]);

  useEffect(() => {
    const ctrl = new AbortController();
    setIsLoading(true);
    setError(null);
    api
      .get(`/api/availability/report/${workspaceId}`, {
        params: { from, to, format: "json", page, pageSize: PAGE_SIZE, ...(idsParam && { userIds: idsParam }) },
        signal: ctrl.signal,
      })
      .then((res) => setSheet(res.data))
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        setError(err?.response?.data?.error || "Could not load the attendance sheet. Please try again.");
      })
      .finally(() => !ctrl.signal.aborted && setIsLoading(false));
    return () => ctrl.abort();
  }, [workspaceId, from, to, idsParam, page]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const statusCol = sheet ? sheet.header.indexOf("Status") : -1;
  const pages = sheet ? Math.max(1, Math.ceil(sheet.totalEmployees / sheet.pageSize)) : 1;
  const firstEmployee = sheet ? (sheet.page - 1) * sheet.pageSize + 1 : 0;
  const lastEmployee = sheet ? Math.min(sheet.page * sheet.pageSize, sheet.totalEmployees) : 0;
  const range = from === to ? dateLabel(from) : `${dateLabel(from)} – ${dateLabel(to)}`;
  const pagerBtn =
    "p-1.5 rounded-lg border transition hover:opacity-85 disabled:opacity-40 disabled:cursor-not-allowed";

  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-xs flex items-center justify-center z-60 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Attendance sheet, ${range}`}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-6xl max-h-[90vh] flex flex-col rounded-2xl border shadow-2xl"
        style={{ backgroundColor: "var(--theme-bg-surface)", borderColor: "var(--theme-border)", color: "var(--theme-text-primary)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b" style={{ borderColor: "var(--theme-border)" }}>
          <div>
            <h3 className="text-sm sm:text-base font-bold text-[var(--theme-text)]">Attendance sheet · {range}</h3>
            <p className="text-xs mt-0.5" style={{ color: "var(--theme-text-muted)" }}>
              {userIds.length ? `${userIds.length} selected employee${userIds.length > 1 ? "s" : ""}` : "All employees"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={onDownload}
              disabled={isDownloading}
              className="h-8 px-3 rounded-xl border text-xs flex items-center gap-1.5 transition hover:opacity-85 disabled:opacity-50"
              style={{ backgroundColor: "var(--theme-bg-app)", borderColor: "var(--theme-border)" }}
            >
              <Download size={13} />
              <span>{isDownloading ? "Preparing…" : "Download CSV"}</span>
            </button>
            <button onClick={onClose} aria-label="Close" className="p-1.5 text-[var(--theme-text-muted)] hover:text-[var(--theme-text)]">
              <X size={16} />
            </button>
          </div>
        </div>

        <div className={`flex-1 min-h-0 overflow-auto transition-opacity ${isLoading && sheet ? "opacity-50" : ""}`}>
          {error ? (
            <p className="p-6 text-sm text-red-600 dark:text-red-400">{error}</p>
          ) : !sheet ? (
            <p className="p-6 text-sm" style={{ color: "var(--theme-text-muted)" }}>Loading…</p>
          ) : sheet.rows.length === 0 ? (
            <p className="p-6 text-sm" style={{ color: "var(--theme-text-muted)" }}>No employees to show for this selection.</p>
          ) : (
            <table className="w-full text-xs border-collapse">
              <thead className="sticky top-0" style={{ backgroundColor: "var(--theme-bg-surface)" }}>
                <tr>
                  {sheet.header.map((h) => (
                    <th
                      key={h}
                      className="text-left font-semibold px-3 py-2 border-b whitespace-nowrap"
                      style={{ borderColor: "var(--theme-border)", color: "var(--theme-text-muted)" }}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sheet.rows.map((r, i) => {
                  const isTotal = r[2] === "TOTAL";
                  return (
                    <tr
                      key={i}
                      className={isTotal ? "font-semibold" : undefined}
                      style={isTotal ? { backgroundColor: "var(--theme-bg-surface-hover)" } : undefined}
                    >
                      {r.map((c, j) => (
                        <td
                          key={j}
                          className={`px-3 py-1.5 border-b whitespace-nowrap ${
                            j === statusCol && c === "Absent"
                              ? "text-red-600 dark:text-red-400"
                              : j === statusCol && c === "In progress"
                                ? "text-amber-700 dark:text-amber-400"
                                : ""
                          }`}
                          style={{ borderColor: "var(--theme-border)" }}
                        >
                          {c}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {sheet && sheet.totalEmployees > 0 && (
          <div
            className="flex items-center justify-between gap-3 px-4 py-2.5 border-t text-xs"
            style={{ borderColor: "var(--theme-border)", color: "var(--theme-text-muted)" }}
          >
            <span>
              Employees {firstEmployee}–{lastEmployee} of {sheet.totalEmployees}
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPage((p) => p - 1)}
                disabled={isLoading || page <= 1}
                aria-label="Previous page"
                className={pagerBtn}
                style={{ borderColor: "var(--theme-border)" }}
              >
                <ChevronLeft size={14} />
              </button>
              <span>
                Page {page} of {pages}
              </span>
              <button
                onClick={() => setPage((p) => p + 1)}
                disabled={isLoading || page >= pages}
                aria-label="Next page"
                className={pagerBtn}
                style={{ borderColor: "var(--theme-border)" }}
              >
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

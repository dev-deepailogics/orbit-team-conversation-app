"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Search } from "@/components/ui/icons";

export interface PickerItem {
  id: string;
  name: string;
  detail?: string; // shown muted after the name, e.g. @username
}

interface Props {
  items: PickerItem[];
  selected: string[]; // empty = all
  onChange: (ids: string[]) => void;
  max: number;
  /** Plural noun for what is being picked, e.g. "employees", "assignees". */
  noun?: string;
}

/** Multi-select dropdown with search, used for a report's people and project filters. Searching happens in the browser
 * over a list the app already holds; only this many matches are drawn at a time, so long lists stay responsive. */
const VISIBLE_MATCHES = 50;

export function ReportPicker({ items, selected, onChange, max, noun = "employees" }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const chosen = useMemo(() => new Set(selected), [selected]);
  const q = query.trim().toLowerCase();
  const matches = useMemo(
    () => (q ? items.filter((m) => m.name.toLowerCase().includes(q) || m.detail?.toLowerCase().includes(q)) : items),
    [items, q],
  );
  const atMax = selected.length >= max;

  const toggle = (id: string) =>
    onChange(chosen.has(id) ? selected.filter((x) => x !== id) : atMax ? selected : [...selected, id]);

  const label =
    selected.length === 0
      ? `All ${noun}`
      : selected.length === 1
        ? items.find((m) => m.id === selected[0])?.name ?? "1 selected"
        : `${selected.length} ${noun}`;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="px-2.5 py-1 rounded-xl border text-xs flex items-center gap-1.5 max-w-[180px]"
        style={{ backgroundColor: "var(--theme-bg-app)", borderColor: "var(--theme-border)", color: "var(--theme-text-primary)" }}
      >
        <span className="truncate">{label}</span>
        <ChevronDown size={12} />
      </button>

      {open && (
        <div
          className="absolute right-0 mt-1 w-72 rounded-xl border shadow-xl z-50 flex flex-col"
          style={{ backgroundColor: "var(--theme-bg-surface)", borderColor: "var(--theme-border)" }}
        >
          <div className="p-2 border-b" style={{ borderColor: "var(--theme-border)" }}>
            <label
              className="h-8 px-2 rounded-lg border flex items-center gap-1.5 text-xs"
              style={{ backgroundColor: "var(--theme-bg-app)", borderColor: "var(--theme-border)" }}
            >
              <Search size={13} style={{ color: "var(--theme-text-muted)" }} />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search ${noun}`}
                aria-label={`Search ${noun}`}
                className="flex-1 bg-transparent outline-none"
              />
            </label>
          </div>

          <div role="listbox" aria-multiselectable="true" className="max-h-64 overflow-y-auto py-1 text-xs">
            {matches.length === 0 ? (
              <p className="px-3 py-2" style={{ color: "var(--theme-text-muted)" }}>No one matches.</p>
            ) : (
              matches.slice(0, VISIBLE_MATCHES).map((m) => {
                const isOn = chosen.has(m.id);
                return (
                  <label
                    key={m.id}
                    role="option"
                    aria-selected={isOn}
                    className={`px-3 py-1.5 flex items-center gap-2 cursor-pointer hover:bg-black/5 dark:hover:bg-white/10 ${
                      !isOn && atMax ? "opacity-50 cursor-not-allowed" : ""
                    }`}
                  >
                    <input type="checkbox" checked={isOn} disabled={!isOn && atMax} onChange={() => toggle(m.id)} />
                    <span className="truncate">{m.name}</span>
                    {m.detail && (
                      <span className="truncate" style={{ color: "var(--theme-text-muted)" }}>{m.detail}</span>
                    )}
                  </label>
                );
              })
            )}
            {matches.length > VISIBLE_MATCHES && (
              <p className="px-3 py-1.5" style={{ color: "var(--theme-text-muted)" }}>
                {matches.length - VISIBLE_MATCHES} more. Type to narrow the list.
              </p>
            )}
          </div>

          <div
            className="p-2 border-t flex items-center justify-between text-xs"
            style={{ borderColor: "var(--theme-border)", color: "var(--theme-text-muted)" }}
          >
            <span>{atMax ? `Up to ${max}; use All for more` : selected.length ? `${selected.length} selected` : `All ${noun}`}</span>
            <button
              type="button"
              onClick={() => onChange([])}
              disabled={selected.length === 0}
              className="px-2 py-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50"
            >
              All {noun}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

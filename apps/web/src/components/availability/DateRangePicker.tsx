"use client";

import React, { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Calendar, ChevronLeft, ChevronRight } from "@/components/ui/icons";

// Dates are plain YYYY-MM-DD strings (the server's format); all math is done in UTC so time zones never shift a day.
const DAY_MS = 86_400_000;
const toDay = (d: string) => Date.parse(`${d}T00:00:00Z`) / DAY_MS;
const fromDay = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => fromDay(toDay(d) + n);
export const addMonths = (ym: string, n: number) => {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};
/** The month grid (Monday first): leading blanks, then every date of the month. */
export function monthGrid(ym: string): (string | null)[] {
  const [y, m] = ym.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  return [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => `${ym}-${String(i + 1).padStart(2, "0")}`)];
}
/** Quick ranges, all ending no later than `today`. */
export function presets(today: string): { label: string; from: string; to: string }[] {
  const month = today.slice(0, 7);
  const lastMonth = addMonths(month, -1);
  return [
    { label: "Today", from: today, to: today },
    { label: "Yesterday", from: addDays(today, -1), to: addDays(today, -1) },
    { label: "Last 7 days", from: addDays(today, -6), to: today },
    { label: "Last 30 days", from: addDays(today, -29), to: today },
    { label: "This month", from: `${month}-01`, to: today },
    { label: "Last month", from: `${lastMonth}-01`, to: addDays(`${month}-01`, -1) },
  ];
}

const fmt = (d: string, withYear: boolean) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", {
    day: "numeric",
    month: "short",
    ...(withYear && { year: "numeric" }),
    timeZone: "UTC",
  });
export const rangeLabel = (from: string, to: string) =>
  from === to
    ? fmt(from, true)
    : `${fmt(from, from.slice(0, 4) !== to.slice(0, 4))} – ${fmt(to, true)}`;
const monthLabel = (ym: string) =>
  new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

interface Props {
  from: string;
  to: string;
  max: string; // last selectable day (today)
  onChange: (from: string, to: string) => void;
}

/** One calendar: click a start day, then an end day (either order). Days after `max` can't be picked. */
export function DateRangePicker({ from, to, max, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(to.slice(0, 7));
  const [anchor, setAnchor] = useState<string | null>(null); // first click of a new range
  const [hover, setHover] = useState<string | null>(null);

  const [lo, hi] = anchor
    ? [anchor, hover ?? anchor].sort()
    : [from, to];

  const openChange = (o: boolean) => {
    setOpen(o);
    setAnchor(null);
    setHover(null);
    if (o) setView(to.slice(0, 7));
  };
  const pick = (d: string) => {
    if (!anchor) return setAnchor(d);
    const [a, b] = [anchor, d].sort();
    onChange(a, b);
    openChange(false);
  };

  return (
    <Popover.Root open={open} onOpenChange={openChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`Attendance sheet dates: ${rangeLabel(from, to)}`}
          className="px-2.5 py-1 rounded-xl border text-xs flex items-center gap-1.5"
          style={{ backgroundColor: "var(--theme-bg-app)", borderColor: "var(--theme-border)", color: "var(--theme-text-primary)" }}
        >
          <Calendar size={13} />
          <span>{rangeLabel(from, to)}</span>
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          className="z-50 rounded-xl border shadow-xl flex text-xs"
          style={{ backgroundColor: "var(--theme-bg-surface)", borderColor: "var(--theme-border)", color: "var(--theme-text-primary)" }}
        >
          <div className="flex flex-col p-2 gap-0.5 border-r min-w-[110px]" style={{ borderColor: "var(--theme-border)" }}>
            {presets(max).map((p) => {
              const active = !anchor && p.from === from && p.to === to;
              return (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => {
                    onChange(p.from, p.to);
                    openChange(false);
                  }}
                  className="px-2.5 py-1.5 rounded-lg text-left hover:bg-black/5 dark:hover:bg-white/10"
                  style={active ? { color: "var(--theme-primary)", fontWeight: 700 } : undefined}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <div className="p-3 w-[252px]">
            <div className="flex items-center justify-between mb-2">
              <button
                type="button"
                onClick={() => setView((v) => addMonths(v, -1))}
                aria-label="Previous month"
                className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10"
              >
                <ChevronLeft size={14} />
              </button>
              <span className="font-semibold">{monthLabel(view)}</span>
              <button
                type="button"
                onClick={() => setView((v) => addMonths(v, 1))}
                disabled={view >= max.slice(0, 7)}
                aria-label="Next month"
                className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-30 disabled:cursor-not-allowed"
              >
                <ChevronRight size={14} />
              </button>
            </div>

            <div className="grid grid-cols-7 text-center mb-1" style={{ color: "var(--theme-text-muted)" }}>
              {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
                <span key={i} className="py-1">{d}</span>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-y-0.5" onMouseLeave={() => setHover(null)}>
              {monthGrid(view).map((d, i) => {
                if (!d) return <span key={`blank-${i}`} />;
                const disabled = d > max;
                const isEnd = d === lo || d === hi;
                const inRange = d > lo && d < hi;
                return (
                  <button
                    key={d}
                    type="button"
                    disabled={disabled}
                    onClick={() => pick(d)}
                    onMouseEnter={() => anchor && setHover(d)}
                    aria-label={fmt(d, true)}
                    aria-pressed={isEnd || inRange}
                    className={`h-8 rounded-lg transition disabled:opacity-30 disabled:cursor-not-allowed ${
                      isEnd ? "font-bold" : "hover:bg-black/5 dark:hover:bg-white/10"
                    } ${d === max && !isEnd ? "underline underline-offset-2" : ""}`}
                    style={
                      isEnd
                        ? { backgroundColor: "var(--theme-primary)", color: "var(--theme-primary-text)" }
                        : inRange
                          ? { backgroundColor: "var(--theme-bg-surface-hover)" }
                          : undefined
                    }
                  >
                    {Number(d.slice(8))}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 min-h-[16px]" style={{ color: "var(--theme-text-muted)" }}>
              {anchor ? "Now pick the end date" : "Pick a start date"}
            </p>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

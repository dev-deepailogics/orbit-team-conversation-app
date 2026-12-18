"use client";

import React, { useRef, useState } from "react";
import {
  Board,
  Summary,
  List,
  ListTodo,
  FlaskConical,
  PlayCircle,
  Rocket,
  BarChart3,
  ListChecks,
  ChevronDown,
} from "@/components/ui/icons";
import { useClickOutside } from "../../lib/useClickOutside";

interface ProjectViewSwitcherProps {
  activeSection: string;
  onSectionChange: (section: string) => void;
}

const VIEWS = [
  { id: "summary", label: "Summary", Icon: Summary },
  { id: "board", label: "Board", Icon: Board },
  { id: "list", label: "List", Icon: List },
] as const;

// Testing module (SOW §13): grouped under one "Testing" dropdown. These sections render in ProjectBoardView.
const TESTING_VIEWS = [
  { id: "qa", label: "Quality overview", Icon: BarChart3 },
  { id: "backlog", label: "Backlog & sprints", Icon: ListTodo },
  { id: "testcases", label: "Test cases", Icon: FlaskConical },
  { id: "testruns", label: "Test runs", Icon: PlayCircle },
  { id: "mytests", label: "My tests", Icon: ListChecks },
  { id: "releases", label: "Releases", Icon: Rocket },
] as const;

export const QA_SECTIONS = TESTING_VIEWS.map((v) => v.id) as readonly string[];
export const isQaSection = (section: string) => QA_SECTIONS.includes(section);

const TabLabel: React.FC<{ active: boolean; children: React.ReactNode }> = ({ active, children }) => (
  <span
    className={`h-[46px] px-1 flex items-center gap-2 text-sm whitespace-nowrap transition-colors ${
      active ? "font-semibold" : "font-medium group-hover:opacity-80"
    }`}
    style={{ color: active ? "var(--theme-primary-hover)" : "var(--theme-text-muted)" }}
  >
    {children}
  </span>
);

const Underline: React.FC<{ active: boolean }> = ({ active }) => (
  <span className="h-0.5 w-full" style={{ backgroundColor: active ? "var(--theme-primary)" : "transparent" }} />
);

export const ProjectViewSwitcher: React.FC<ProjectViewSwitcherProps> = ({ activeSection, onSectionChange }) => {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useClickOutside(menuRef, open, () => setOpen(false));

  const testingActive = isQaSection(activeSection);
  const current = TESTING_VIEWS.find((v) => v.id === activeSection);

  return (
    <div role="tablist" className="flex items-start gap-5 h-12 shrink-0">
      {VIEWS.map(({ id, label, Icon }) => {
        const active = activeSection === id;
        return (
          <button
            key={id}
            role="tab"
            aria-selected={active}
            onClick={() => onSectionChange(id)}
            className="flex flex-col items-center h-12 shrink-0 group"
          >
            <TabLabel active={active}>
              <Icon size={16} />
              {label}
            </TabLabel>
            <Underline active={active} />
          </button>
        );
      })}

      <div ref={menuRef} className="relative">
        <button
          role="tab"
          aria-selected={testingActive}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex flex-col items-center h-12 shrink-0 group"
        >
          <TabLabel active={testingActive}>
            <FlaskConical size={16} />
            {current ? `Testing · ${current.label}` : "Testing"}
            <ChevronDown size={14} />
          </TabLabel>
          <Underline active={testingActive} />
        </button>
        {open && (
          <div
            role="menu"
            className="absolute left-0 top-full mt-1 w-56 rounded-[14px] border p-1.5 z-50 flex flex-col gap-0.5"
            style={{
              backgroundColor: "var(--theme-bg-app)",
              borderColor: "var(--theme-border)",
              boxShadow: "0 12px 16px rgba(20, 26, 46, 0.2)",
            }}
          >
            {TESTING_VIEWS.map(({ id, label, Icon }) => {
              const active = activeSection === id;
              return (
                <button
                  key={id}
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    onSectionChange(id);
                  }}
                  className={`h-9 px-2.5 rounded-lg flex items-center gap-2.5 text-[13px] text-left ${
                    active ? "" : "hover:bg-[var(--theme-fill-hover)]"
                  }`}
                  style={{
                    backgroundColor: active ? "var(--theme-selected)" : undefined,
                    color: active ? "var(--theme-primary-hover)" : "var(--theme-text)",
                    fontWeight: active ? 600 : 500,
                  }}
                >
                  <Icon size={14} />
                  {label}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

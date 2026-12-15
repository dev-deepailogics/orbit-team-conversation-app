import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { MoreVertical } from 'lucide-react';

export interface MoreMenuItem {
  key: string;
  label: string;
  Icon: React.ElementType;
  onClick: () => void;
  /** Shown highlighted (e.g. a pinned message). */
  active?: boolean;
  danger?: boolean;
}

const MENU_WIDTH = 210;

/** The "More actions" (vertical three dots) button of a message toolbar and the menu it opens. */
export const MessageMoreMenu: React.FC<{
  items: MoreMenuItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}> = ({ items, open, onOpenChange }) => {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  // Below the button, or above it when there is no room; kept inside the window
  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return setPos(null);
    const r = buttonRef.current.getBoundingClientRect();
    const height = menuRef.current?.offsetHeight ?? items.length * 36 + 8;
    const top = r.bottom + height + 8 > window.innerHeight ? Math.max(8, r.top - height - 4) : r.bottom + 4;
    const left = Math.min(Math.max(8, r.right - MENU_WIDTH), window.innerWidth - MENU_WIDTH - 8);
    setPos({ top, left });
  }, [open, items.length]);

  useEffect(() => {
    if (!open) return;
    const close = () => onOpenChange(false);
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node) && !buttonRef.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open, onOpenChange]);

  if (items.length === 0) return null;
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => onOpenChange(!open)}
        title="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        className="p-1 text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] hover:bg-[var(--theme-bg-surface-hover)] rounded transition"
      >
        <MoreVertical size={14} />
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          style={{ position: 'fixed', top: pos?.top ?? -9999, left: pos?.left ?? -9999, width: MENU_WIDTH }}
          className="z-50 py-1 bg-[var(--theme-bg-app)] border border-[var(--theme-border)] rounded-xl shadow-2xl"
        >
          {items.map(({ key, label, Icon, onClick, active, danger }) => (
            <button
              key={key}
              type="button"
              role="menuitem"
              onClick={() => {
                onOpenChange(false);
                onClick();
              }}
              className={`w-full flex items-center gap-2.5 px-3 py-1.5 text-[13px] text-left transition hover:bg-[var(--theme-bg-surface-hover)] ${
                danger ? 'text-[#DC2626]' : active ? 'text-[#D97706]' : 'text-[var(--theme-text)]'
              }`}
            >
              <Icon size={14} className="shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
};

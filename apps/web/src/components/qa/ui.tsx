'use client';

import React from 'react';
import type {
  DefectSeverity,
  ReleaseStatus,
  RunCounts,
  StepResultStatus,
  TestRunStatus,
  TicketType,
  WorkspaceMember,
} from '@orbit/types';
import { Bug, Check, CheckSquare, BookOpen, Layers, Loader2, X } from 'lucide-react';

// ---- labels: technical enum -> friendly UI name ----
export const TYPE_META: Record<TicketType, { label: string; hint: string; color: string; icon: any }> = {
  EPIC: { label: 'Feature', hint: 'A large piece of work made of several requirements', color: '#8B5CF6', icon: Layers },
  STORY: { label: 'Requirement', hint: 'What a user needs; test cases verify it', color: '#10B981', icon: BookOpen },
  TASK: { label: 'Task', hint: 'Technical work', color: '#3B82F6', icon: CheckSquare },
  DEFECT: { label: 'Bug', hint: 'Something does not work as expected', color: '#EF4444', icon: Bug },
};
export const TICKET_TYPES: TicketType[] = ['STORY', 'TASK', 'DEFECT', 'EPIC'];

export const SEVERITY_META: Record<DefectSeverity, { label: string; color: string }> = {
  CRITICAL: { label: 'Critical', color: '#DC2626' },
  MAJOR: { label: 'Major', color: '#F97316' },
  MINOR: { label: 'Minor', color: '#EAB308' },
  TRIVIAL: { label: 'Trivial', color: '#64748B' },
};
export const SEVERITIES: DefectSeverity[] = ['CRITICAL', 'MAJOR', 'MINOR', 'TRIVIAL'];

export const RUN_META: Record<TestRunStatus, { label: string; color: string }> = {
  PASSED: { label: 'Passed', color: '#16A34A' },
  FAILED: { label: 'Failed', color: '#DC2626' },
  BLOCKED: { label: 'Blocked', color: '#F59E0B' },
  IN_PROGRESS: { label: 'In progress', color: '#3B82F6' },
  SKIPPED: { label: 'Skipped', color: '#94A3B8' },
  NOT_RUN: { label: 'Not run', color: '#CBD5E1' },
};
export const RUN_ORDER: TestRunStatus[] = ['PASSED', 'FAILED', 'BLOCKED', 'IN_PROGRESS', 'SKIPPED', 'NOT_RUN'];

export const STEP_META: Record<StepResultStatus, { label: string; color: string }> = {
  PASS: { label: 'Pass', color: '#16A34A' },
  FAIL: { label: 'Fail', color: '#DC2626' },
  BLOCKED: { label: 'Blocked', color: '#F59E0B' },
  NOT_RUN: { label: 'Not run', color: '#94A3B8' },
};

export const RELEASE_META: Record<ReleaseStatus, { label: string; color: string }> = {
  PLANNED: { label: 'Planned', color: '#64748B' },
  IN_QA: { label: 'In QA', color: '#3B82F6' },
  READY: { label: 'Awaiting approval', color: '#F59E0B' },
  APPROVED: { label: 'Approved', color: '#16A34A' },
  RELEASED: { label: 'Released', color: '#7C3AED' },
};

export const ROLE_LABEL: Record<string, string> = {
  MANAGER: 'Manager',
  QA_LEAD: 'QA Lead',
  TESTER: 'Tester',
  DEVELOPER: 'Developer',
  VIEWER: 'Viewer',
};

export const fmtDate = (d?: string | null) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
export const toDateInput = (d?: string | null) => (d ? new Date(d).toISOString().slice(0, 10) : '');

export const memberOptions = (members: WorkspaceMember[]) =>
  members.filter((m) => m.user).map((m) => ({ id: m.user!.id, name: m.user!.displayName || m.user!.username }));

// ---- primitives (theme-variable based, light & dark) ----
const surface = { backgroundColor: 'var(--theme-bg-surface)', borderColor: 'var(--theme-border)', color: 'var(--theme-text-primary)' };
const inputStyle = { backgroundColor: 'var(--theme-bg-surface-hover)', borderColor: 'var(--theme-border)', color: 'var(--theme-text-primary)' };

export const Pill: React.FC<{ color: string; children: React.ReactNode; solid?: boolean; title?: string }> = ({ color, children, solid, title }) => (
  <span
    title={title}
    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold whitespace-nowrap"
    style={solid ? { backgroundColor: color, color: '#fff' } : { backgroundColor: `${color}1f`, color, border: `1px solid ${color}40` }}
  >
    {children}
  </span>
);

export const TypeBadge: React.FC<{ type?: TicketType | null; compact?: boolean }> = ({ type, compact }) => {
  const meta = TYPE_META[type || 'TASK'];
  const Icon = meta.icon;
  return (
    <Pill color={meta.color} title={meta.hint}>
      <Icon size={10} />
      {!compact && meta.label}
    </Pill>
  );
};

export const SeverityBadge: React.FC<{ severity?: DefectSeverity | null }> = ({ severity }) =>
  severity ? <Pill color={SEVERITY_META[severity].color}>{SEVERITY_META[severity].label}</Pill> : null;

export const RunBadge: React.FC<{ status?: TestRunStatus | null }> = ({ status }) => {
  const meta = RUN_META[status || 'NOT_RUN'];
  return <Pill color={meta.color === '#CBD5E1' ? '#94A3B8' : meta.color}>{meta.label}</Pill>;
};

type BtnVariant = 'primary' | 'ghost' | 'danger' | 'outline';
export const Btn: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; small?: boolean; busy?: boolean }> = ({
  variant = 'outline',
  small,
  busy,
  className = '',
  children,
  disabled,
  style,
  ...rest
}) => {
  const base = `inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed ${small ? 'px-2 py-1 text-[11px]' : 'px-3 py-1.5 text-xs'}`;
  const styles: Record<BtnVariant, React.CSSProperties> = {
    primary: { backgroundColor: 'var(--theme-primary, #007A5A)', color: '#fff' },
    danger: { backgroundColor: '#DC2626', color: '#fff' },
    ghost: { color: 'var(--theme-text-muted)' },
    outline: { ...inputStyle, borderWidth: 1 },
  };
  return (
    <button
      type="button"
      disabled={disabled || busy}
      className={`${base} ${variant === 'ghost' ? 'hover:bg-black/5 dark:hover:bg-white/10' : 'hover:opacity-90'} ${className}`}
      style={{ ...styles[variant], ...style }}
      {...rest}
    >
      {busy && <Loader2 size={12} className="animate-spin" />}
      {children}
    </button>
  );
};

export const Field: React.FC<{ label: string; children: React.ReactNode; hint?: string; className?: string }> = ({ label, children, hint, className = '' }) => (
  <label className={`block ${className}`}>
    <span className="block text-[11px] font-semibold uppercase tracking-wider mb-1" style={{ color: 'var(--theme-text-muted)' }}>
      {label}
    </span>
    {children}
    {hint && <span className="block text-[10px] mt-1" style={{ color: 'var(--theme-text-muted)' }}>{hint}</span>}
  </label>
);

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className = '', style, ...rest }, ref) => (
  <input ref={ref} className={`w-full rounded-lg border px-2.5 py-1.5 text-sm focus:outline-none ${className}`} style={{ ...inputStyle, ...style }} {...rest} />
));
Input.displayName = 'Input';

export const TextArea: React.FC<React.TextareaHTMLAttributes<HTMLTextAreaElement>> = ({ className = '', style, ...rest }) => (
  <textarea className={`w-full rounded-lg border px-2.5 py-1.5 text-sm focus:outline-none resize-y ${className}`} style={{ ...inputStyle, ...style }} {...rest} />
);

export const Select: React.FC<React.SelectHTMLAttributes<HTMLSelectElement>> = ({ className = '', style, children, ...rest }) => (
  <select className={`w-full rounded-lg border px-2 py-1.5 text-sm focus:outline-none cursor-pointer ${className}`} style={{ ...inputStyle, ...style }} {...rest}>
    {children}
  </select>
);

export const Card: React.FC<{ children: React.ReactNode; className?: string; onClick?: () => void; active?: boolean }> = ({ children, className = '', onClick, active }) => (
  <div
    onClick={onClick}
    className={`rounded-xl border ${onClick ? 'cursor-pointer hover:shadow-sm' : ''} ${className}`}
    style={{ ...surface, ...(active ? { borderColor: 'var(--theme-primary, #007A5A)', boxShadow: '0 0 0 1px var(--theme-primary, #007A5A)' } : {}) }}
  >
    {children}
  </div>
);

export const Modal: React.FC<{ title: React.ReactNode; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; wide?: boolean }> = ({ title, onClose, children, footer, wide }) => (
  <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-[60] p-3" onMouseDown={onClose}>
    <div
      className={`rounded-2xl border shadow-2xl w-full ${wide ? 'max-w-3xl' : 'max-w-lg'} max-h-[90vh] flex flex-col`}
      style={surface}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between px-5 py-3 border-b" style={{ borderColor: 'var(--theme-border)' }}>
        <h3 className="text-sm font-bold min-w-0 flex-1">{title}</h3>
        <button onClick={onClose} className="p-1 rounded hover:bg-black/5 dark:hover:bg-white/10" aria-label="Close">
          <X size={16} />
        </button>
      </div>
      <div className="p-5 overflow-y-auto space-y-3">{children}</div>
      {footer && <div className="flex justify-end gap-2 px-5 py-3 border-t" style={{ borderColor: 'var(--theme-border)' }}>{footer}</div>}
    </div>
  </div>
);

export const Empty: React.FC<{ title: string; children?: React.ReactNode }> = ({ title, children }) => (
  <div className="text-center py-10 px-4 rounded-xl border border-dashed" style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-text-muted)' }}>
    <p className="text-sm font-semibold" style={{ color: 'var(--theme-text-primary)' }}>{title}</p>
    {children && <div className="text-xs mt-1">{children}</div>}
  </div>
);

export const Loading: React.FC = () => (
  <div className="flex items-center justify-center py-10" style={{ color: 'var(--theme-text-muted)' }}>
    <Loader2 size={18} className="animate-spin" />
  </div>
);

export const ErrorText: React.FC<{ error?: string | null }> = ({ error }) =>
  error ? <p className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{error}</p> : null;

// Stacked bar of run results; segments in fixed status order.
export const RunProgress: React.FC<{ counts?: RunCounts; showLegend?: boolean }> = ({ counts, showLegend }) => {
  if (!counts || !counts.total) return <div className="h-2 rounded-full" style={{ backgroundColor: 'var(--theme-bg-surface-hover)' }} />;
  return (
    <div>
      <div className="flex h-2 rounded-full overflow-hidden gap-px" style={{ backgroundColor: 'var(--theme-bg-surface-hover)' }}>
        {RUN_ORDER.map((s) =>
          counts[s] ? (
            <div key={s} title={`${RUN_META[s].label}: ${counts[s]}`} style={{ width: `${(counts[s] / counts.total) * 100}%`, backgroundColor: RUN_META[s].color }} />
          ) : null,
        )}
      </div>
      {showLegend && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1.5 text-[10px]" style={{ color: 'var(--theme-text-muted)' }}>
          {RUN_ORDER.filter((s) => counts[s]).map((s) => (
            <span key={s} className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: RUN_META[s].color }} />
              {RUN_META[s].label} {counts[s]}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export const SectionHeader: React.FC<{ title: string; subtitle?: string; actions?: React.ReactNode }> = ({ title, subtitle, actions }) => (
  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
    <div className="min-w-0">
      <h2 className="text-sm font-bold" style={{ color: 'var(--theme-text-primary)' }}>{title}</h2>
      {subtitle && <p className="text-xs" style={{ color: 'var(--theme-text-muted)' }}>{subtitle}</p>}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
  </div>
);

// In-app replacement for window.confirm(): `const [ask, confirmEl] = useConfirm()`,
// render {confirmEl}, then `if (await ask('Delete this?')) ...`.
export function useConfirm() {
  const [state, setState] = React.useState<null | { title: string; message: React.ReactNode; confirmLabel: string; resolve: (ok: boolean) => void }>(null);
  const ask = React.useCallback(
    (message: React.ReactNode, opts: { title?: string; confirmLabel?: string } = {}) =>
      new Promise<boolean>((resolve) => setState({ message, resolve, title: opts.title ?? 'Are you sure?', confirmLabel: opts.confirmLabel ?? 'Delete' })),
    [],
  );
  const close = (ok: boolean) => {
    state?.resolve(ok);
    setState(null);
  };
  const confirmEl = state ? (
    <Modal
      title={state.title}
      onClose={() => close(false)}
      footer={<><Btn variant="ghost" onClick={() => close(false)}>Cancel</Btn><Btn variant="danger" autoFocus onClick={() => close(true)}>{state.confirmLabel}</Btn></>}
    >
      <p className="text-sm">{state.message}</p>
    </Modal>
  ) : null;
  return [ask, confirmEl] as const;
}

// Themed checkbox: the native one renders as a filled dark box under a dark
// color-scheme even when unchecked, which reads as "selected".
export const Checkbox: React.FC<Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>> = ({ checked, className = '', style, ...rest }) => (
  <span className={`relative inline-flex w-4 h-4 shrink-0 ${className}`}>
    <input
      type="checkbox"
      checked={checked}
      className="appearance-none m-0 w-4 h-4 rounded-[4px] border cursor-pointer transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
      style={{
        borderColor: checked ? 'var(--theme-primary, #007A5A)' : 'var(--theme-text-muted)',
        backgroundColor: checked ? 'var(--theme-primary, #007A5A)' : 'transparent',
        ...style,
      }}
      {...rest}
    />
    {checked && <Check size={11} strokeWidth={3.5} className="absolute inset-0 m-auto text-white pointer-events-none" />}
  </span>
);

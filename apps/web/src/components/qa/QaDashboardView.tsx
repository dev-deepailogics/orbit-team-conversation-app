'use client';

import React, { useEffect, useState } from 'react';
import type { DefectSeverity, QaMetrics, Release, RunCounts, Sprint, TestRunStatus } from '@orbit/types';
import { AlertTriangle, FileText } from 'lucide-react';
import {
  Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { downloadFile, errorMessage, useQa } from '../../lib/qaApi';
import {
  Btn, Card, Empty, ErrorText, Loading, Pill, RUN_META, RUN_ORDER, RunBadge, SectionHeader, Select, SEVERITIES, SEVERITY_META, TypeBadge,
} from './ui';

interface Dashboard {
  metrics: QaMetrics;
  trend: { day: string; opened: number; resolved: number }[];
  openDefects: { id: string; title: string; issueNumber: number | null; severity: DefectSeverity | null; createdAt: string; assignee: { displayName: string } | null; column: { name: string } }[];
  cycles: { id: string; name: string; planName: string; status: string; counts: RunCounts }[];
}
interface TraceRow {
  id: string; title: string; type: any; issueNumber: number | null;
  tests: { id: string; key: string; title: string; lastRunStatus: TestRunStatus | null }[];
  defects: { id: string; title: string; issueNumber: number | null; severity: DefectSeverity | null; open: boolean }[];
  covered: boolean; passing: boolean;
}

// Categorical slots 1–2 (validated for light & dark surfaces).
const SERIES = { light: ['#2a78d6', '#eb6834'], dark: ['#3987e5', '#d95926'] };

function useIsDark() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const el = document.documentElement;
    const read = () => setDark(el.classList.contains('dark') || el.dataset.theme === 'dark');
    read();
    const obs = new MutationObserver(read);
    obs.observe(el, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

const axis = { tick: { fill: 'var(--theme-text-muted)', fontSize: 10 }, axisLine: false, tickLine: false } as const;
const tooltipStyle = {
  contentStyle: { backgroundColor: 'var(--theme-bg-surface)', border: '1px solid var(--theme-border)', borderRadius: 8, fontSize: 11, color: 'var(--theme-text-primary)' },
  labelStyle: { color: 'var(--theme-text-primary)', fontWeight: 600 },
  itemStyle: { color: 'var(--theme-text-primary)' },
};

const Tile: React.FC<{ label: string; value: string; sub: string; warn?: boolean }> = ({ label, value, sub, warn }) => (
  <Card className="p-4">
    <p className="text-[10px] font-bold uppercase tracking-wider opacity-60">{label}</p>
    <p className="text-2xl font-bold mt-1 tabular-nums">{value}</p>
    <p className="text-[11px] opacity-70 flex items-center gap-1">{warn && <AlertTriangle size={11} className="text-red-600" />}{sub}</p>
  </Card>
);

export const QaDashboardView: React.FC<{ projectId: string }> = ({ projectId }) => {
  const releases = useQa<Release[]>(projectId, '/releases');
  const sprints = useQa<Sprint[]>(projectId, '/sprints');
  const [releaseId, setReleaseId] = useState('');
  const [sprintId, setSprintId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const scope = new URLSearchParams();
  if (releaseId) scope.set('releaseId', releaseId);
  if (sprintId) scope.set('sprintId', sprintId);
  const qs = scope.toString();
  const dash = useQa<Dashboard>(projectId, `/qa/dashboard?${qs}`);
  const trace = useQa<TraceRow[]>(projectId, `/qa/traceability?${qs}`);
  const dark = useIsDark();
  const [opened, resolved] = SERIES[dark ? 'dark' : 'light'];

  const exportFile = (path: string, name: string) => downloadFile(projectId, path, name).catch((e) => setError(errorMessage(e)));

  const d = dash.data;
  const m = d?.metrics;
  const cycleData = (d?.cycles ?? []).map((c) => ({ name: `${c.planName} · ${c.name}`, ...c.counts }));
  const severityData = SEVERITIES.map((s) => ({ name: SEVERITY_META[s].label, count: m?.openDefects[s] ?? 0 }));
  const uncovered = (trace.data ?? []).filter((r) => !r.covered);

  return (
    <div className="p-3 sm:p-6 w-full space-y-4">
      <SectionHeader
        title="QA dashboard"
        subtitle="Execution, pass rate, bugs and coverage. Numbers use each test's latest result."
        actions={
          <>
            <Select className="!w-44 text-xs" value={releaseId} onChange={(e) => setReleaseId(e.target.value)} aria-label="Release">
              <option value="">All releases</option>
              {(releases.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
            <Select className="!w-36 text-xs" value={sprintId} onChange={(e) => setSprintId(e.target.value)} aria-label="Sprint">
              <option value="">All sprints</option>
              {(sprints.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
            <Btn small onClick={() => exportFile(`/qa/export.pdf?${qs}`, 'qa-summary.pdf')}><FileText size={11} /> PDF</Btn>
            <Select className="!w-36 text-xs" value="" aria-label="CSV export" onChange={(e) => e.target.value && exportFile(`/qa/export.csv?report=${e.target.value}&${qs}`, `${e.target.value}.csv`)}>
              <option value="">CSV export…</option>
              <option value="runs">Test runs</option>
              <option value="defects">Bugs</option>
              <option value="traceability">Traceability</option>
            </Select>
          </>
        }
      />
      <ErrorText error={error || dash.error} />
      {dash.loading || !m ? <Loading /> : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Tile label="Pass rate" value={`${m.passRate}%`} sub={`${m.runs.PASSED} passed of ${m.executed} executed`} />
            <Tile label="Execution progress" value={`${m.progress}%`} sub={`${m.runs.NOT_RUN + m.runs.IN_PROGRESS} of ${m.runs.total} still to run`} />
            <Tile label="Requirement coverage" value={`${m.coverage}%`} sub={`${m.requirements - m.coveredRequirements} requirements without tests`} warn={m.requirements > m.coveredRequirements} />
            <Tile label="Open bugs" value={String(m.openDefectsTotal)} sub={`${m.openDefects.CRITICAL} critical · ${m.openDefects.MAJOR} major`} warn={m.openDefects.CRITICAL > 0} />
          </div>

          <div className="grid gap-3 lg:grid-cols-2">
            <Card className="p-4">
              <p className="text-xs font-bold mb-2">Results by cycle</p>
              {!cycleData.length ? <Empty title="No cycles in this scope" /> : (
                <div style={{ height: Math.max(140, cycleData.length * 44 + 60) }}>
                  <ResponsiveContainer>
                    <BarChart data={cycleData} layout="vertical" margin={{ left: 8, right: 16 }} barCategoryGap={10}>
                      <CartesianGrid horizontal={false} stroke="var(--theme-border)" strokeOpacity={0.5} />
                      <XAxis type="number" allowDecimals={false} {...axis} />
                      <YAxis type="category" dataKey="name" width={130} {...axis} />
                      <Tooltip {...tooltipStyle} cursor={{ fill: 'var(--theme-bg-surface-hover)' }} />
                      <Legend wrapperStyle={{ fontSize: 10, color: 'var(--theme-text-muted)' }} iconSize={8} />
                      {RUN_ORDER.map((s, i) => (
                        <Bar
                          key={s}
                          dataKey={s}
                          name={RUN_META[s].label}
                          stackId="runs"
                          fill={RUN_META[s].color}
                          stroke="var(--theme-bg-surface)"
                          strokeWidth={2}
                          radius={i === RUN_ORDER.length - 1 ? [0, 4, 4, 0] : 0}
                          maxBarSize={22}
                        />
                      ))}
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Card>

            <Card className="p-4">
              <p className="text-xs font-bold mb-2">Bugs opened vs resolved (last 30 days)</p>
              <div style={{ height: 220 }}>
                <ResponsiveContainer>
                  <LineChart data={d!.trend} margin={{ left: -16, right: 12, top: 4 }}>
                    <CartesianGrid vertical={false} stroke="var(--theme-border)" strokeOpacity={0.5} />
                    <XAxis dataKey="day" tickFormatter={(v: string) => v.slice(5)} minTickGap={24} {...axis} />
                    <YAxis allowDecimals={false} {...axis} />
                    <Tooltip {...tooltipStyle} cursor={{ stroke: 'var(--theme-text-muted)', strokeDasharray: '3 3' }} />
                    <Legend wrapperStyle={{ fontSize: 10, color: 'var(--theme-text-muted)' }} iconSize={8} />
                    <Line type="monotone" dataKey="opened" name="Opened" stroke={opened} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: 'var(--theme-bg-surface)', strokeWidth: 2 }} />
                    <Line type="monotone" dataKey="resolved" name="Resolved" stroke={resolved} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: 'var(--theme-bg-surface)', strokeWidth: 2 }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
              <details className="text-[11px] mt-1 opacity-80">
                <summary className="cursor-pointer">View data</summary>
                <table className="w-full mt-1 tabular-nums">
                  <thead><tr className="text-left opacity-60"><th>Day</th><th>Opened</th><th>Resolved</th></tr></thead>
                  <tbody>{d!.trend.filter((t) => t.opened || t.resolved).map((t) => <tr key={t.day}><td>{t.day}</td><td>{t.opened}</td><td>{t.resolved}</td></tr>)}</tbody>
                </table>
              </details>
            </Card>

            <Card className="p-4">
              <p className="text-xs font-bold mb-2">Open bugs by severity</p>
              <div style={{ height: 180 }}>
                <ResponsiveContainer>
                  <BarChart data={severityData} margin={{ left: -16, right: 12, top: 4 }}>
                    <CartesianGrid vertical={false} stroke="var(--theme-border)" strokeOpacity={0.5} />
                    <XAxis dataKey="name" {...axis} />
                    <YAxis allowDecimals={false} {...axis} />
                    <Tooltip {...tooltipStyle} cursor={{ fill: 'var(--theme-bg-surface-hover)' }} />
                    <Bar dataKey="count" name="Open bugs" fill={opened} radius={[4, 4, 0, 0]} maxBarSize={36} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <Card className="overflow-hidden">
              <p className="text-xs font-bold px-4 pt-4 pb-2">Outstanding bugs</p>
              {!d!.openDefects.length ? <p className="text-xs px-4 pb-4 opacity-70">No open bugs 🎉</p> : (
                <ul className="max-h-56 overflow-y-auto divide-y" style={{ borderColor: 'var(--theme-border)' }}>
                  {d!.openDefects.map((b) => (
                    <li key={b.id} className="flex items-center gap-2 px-4 py-1.5 text-xs" style={{ borderColor: 'var(--theme-border)' }}>
                      {b.severity ? <Pill color={SEVERITY_META[b.severity].color}>{SEVERITY_META[b.severity].label}</Pill> : <Pill color="#64748B">—</Pill>}
                      <span className="font-mono opacity-60">#{b.issueNumber ?? '—'}</span>
                      <span className="truncate flex-1">{b.title}</span>
                      <span className="opacity-60 hidden sm:inline">{b.column.name}</span>
                      <span className="opacity-60 w-24 truncate text-right">{b.assignee?.displayName ?? 'Unassigned'}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4 pb-2">
              <p className="text-xs font-bold">Requirements traceability</p>
              {uncovered.length > 0 && <Pill color="#DC2626">{uncovered.length} without tests</Pill>}
            </div>
            {trace.loading ? <Loading /> : !trace.data?.length ? <p className="text-xs px-4 pb-4 opacity-70">No requirements in this scope. Mark tickets as “Requirement” on the board.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[10px] uppercase tracking-wider opacity-60 border-b" style={{ borderColor: 'var(--theme-border)' }}>
                      <th className="px-4 py-2">Requirement</th><th className="px-2 py-2">Tests & latest result</th><th className="px-2 py-2">Bugs</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trace.data.map((r) => (
                      <tr key={r.id} className="border-b last:border-b-0 align-top" style={{ borderColor: 'var(--theme-border)' }}>
                        <td className="px-4 py-2 min-w-[14rem]"><div className="flex items-center gap-1.5"><TypeBadge type={r.type} compact /> <span className="font-mono opacity-60">#{r.issueNumber ?? '—'}</span> {r.title}</div></td>
                        <td className="px-2 py-2">
                          {!r.tests.length ? <Pill color="#DC2626">No tests</Pill> : (
                            <div className="flex flex-wrap gap-1">{r.tests.map((t) => <span key={t.id} className="inline-flex items-center gap-1" title={t.title}><span className="font-mono">{t.key}</span><RunBadge status={t.lastRunStatus} /></span>)}</div>
                          )}
                        </td>
                        <td className="px-2 py-2">
                          {!r.defects.length ? <span className="opacity-50">—</span> : (
                            <div className="space-y-0.5">{r.defects.map((b) => <div key={b.id} className={b.open ? '' : 'line-through opacity-50'}>#{b.issueNumber ?? '—'} {b.title}</div>)}</div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
};

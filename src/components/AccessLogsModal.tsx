import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  clearEventAccessLogs,
  getEventAccessLogs,
  restrictVisitor,
  unrestrictVisitor,
} from '../lib/api';
import type { AccessLogEntry, AdminEvent, VisitorRestriction } from '../types';

interface AccessLogsModalProps {
  event: AdminEvent;
  onClose: () => void;
}

const SUSPENSION_OPTIONS = [
  { label: '1 hour', hours: 1 },
  { label: '24 hours', hours: 24 },
  { label: '7 days', hours: 24 * 7 },
  { label: '30 days', hours: 24 * 30 },
];

function parseDevice(userAgent: string | null): string {
  if (!userAgent) return 'Unknown';
  const ua = userAgent.toLowerCase();
  if (ua.includes('iphone')) return 'iPhone';
  if (ua.includes('ipad')) return 'iPad';
  if (ua.includes('android')) return 'Android';
  if (ua.includes('mac os') || ua.includes('macintosh')) return 'Mac';
  if (ua.includes('windows')) return 'Windows';
  if (ua.includes('linux')) return 'Linux';
  return 'Browser';
}

function formatActivity(entry: AccessLogEntry): string {
  if (entry.action === 'selfie_match') {
    return entry.matched_count !== null
      ? `Selfie scan (${entry.matched_count} matched)`
      : 'Selfie scan';
  }
  if (entry.action === 'view_all') {
    return 'Viewed all photos';
  }
  return 'Entered gallery';
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function escapeCsvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function AccessLogsModal({ event, onClose }: AccessLogsModalProps) {
  const [tab, setTab] = useState<'activity' | 'restrictions'>('activity');
  const [logs, setLogs] = useState<AccessLogEntry[]>([]);
  const [restrictions, setRestrictions] = useState<VisitorRestriction[]>([]);
  const [uniqueVisitors, setUniqueVisitors] = useState(0);
  const [totalEntries, setTotalEntries] = useState(0);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyEmail, setBusyEmail] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Suspension menu for inline row action
  const [suspendTarget, setSuspendTarget] = useState<string | null>(null);

  // Manual restriction form in Access Control tab
  const [manualEmail, setManualEmail] = useState('');
  const [manualType, setManualType] = useState<'blocked' | 'suspended'>('blocked');
  const [manualHours, setManualHours] = useState(24);
  const [manualReason, setManualReason] = useState('');

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getEventAccessLogs(event.id);
      setLogs(res.logs);
      setRestrictions(res.restrictions ?? []);
      setUniqueVisitors(res.unique_visitors);
      setTotalEntries(res.total_entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load access logs.');
    } finally {
      setLoading(false);
    }
  }, [event.id]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  const restrictionMap = useMemo(() => {
    const map = new Map<string, VisitorRestriction>();
    for (const r of restrictions) {
      map.set(r.email.toLowerCase(), r);
    }
    return map;
  }, [restrictions]);

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter(
      (row) =>
        row.visitor_name.toLowerCase().includes(q) ||
        row.visitor_email.toLowerCase().includes(q),
    );
  }, [logs, search]);

  const handleBlock = async (email: string, reason?: string) => {
    const normalized = email.trim().toLowerCase();
    const confirmed = window.confirm(
      `Permanently block "${normalized}" from accessing "${event.title}"? Active sessions will be signed out immediately.`,
    );
    if (!confirmed) return;
    setBusyEmail(normalized);
    setError(null);
    try {
      const { restriction } = await restrictVisitor({
        event_id: event.id,
        email: normalized,
        restriction_type: 'blocked',
        reason,
      });
      setRestrictions((prev) => [
        restriction,
        ...prev.filter((r) => r.email.toLowerCase() !== normalized),
      ]);
      setSuspendTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to block email.');
    } finally {
      setBusyEmail(null);
    }
  };

  const handleSuspend = async (email: string, durationHours: number, reason?: string) => {
    const normalized = email.trim().toLowerCase();
    setBusyEmail(normalized);
    setError(null);
    try {
      const { restriction } = await restrictVisitor({
        event_id: event.id,
        email: normalized,
        restriction_type: 'suspended',
        duration_hours: durationHours,
        reason,
      });
      setRestrictions((prev) => [
        restriction,
        ...prev.filter((r) => r.email.toLowerCase() !== normalized),
      ]);
      setSuspendTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to suspend email.');
    } finally {
      setBusyEmail(null);
    }
  };

  const handleRestore = async (email: string) => {
    const normalized = email.trim().toLowerCase();
    setBusyEmail(normalized);
    setError(null);
    try {
      await unrestrictVisitor(event.id, normalized);
      setRestrictions((prev) => prev.filter((r) => r.email.toLowerCase() !== normalized));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to restore access.');
    } finally {
      setBusyEmail(null);
    }
  };

  const handleManualRestrict = async (e: React.FormEvent) => {
    e.preventDefault();
    const email = manualEmail.trim().toLowerCase();
    if (!email) return;
    if (manualType === 'blocked') {
      await handleBlock(email, manualReason.trim() || undefined);
    } else {
      await handleSuspend(email, manualHours, manualReason.trim() || undefined);
    }
    setManualEmail('');
    setManualReason('');
  };

  const handleExportCsv = () => {
    const headers = ['Name', 'Email', 'Verified', 'Activity', 'Matched Count', 'Device', 'Timestamp'];
    const lines = [headers.join(',')];
    for (const row of filteredLogs) {
      lines.push(
        [
          escapeCsvCell(row.visitor_name),
          escapeCsvCell(row.visitor_email),
          row.email_verified ? 'Yes' : 'No',
          escapeCsvCell(formatActivity(row)),
          row.matched_count !== null ? String(row.matched_count) : '',
          escapeCsvCell(parseDevice(row.user_agent)),
          escapeCsvCell(row.created_at),
        ].join(','),
      );
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${event.slug}-access-logs.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  const handleClear = async () => {
    const confirmed = window.confirm(`Clear all visitor access logs for "${event.title}"?`);
    if (!confirmed) return;
    setClearing(true);
    setError(null);
    try {
      await clearEventAccessLogs(event.id);
      setLogs([]);
      setUniqueVisitors(0);
      setTotalEntries(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to clear logs.');
    } finally {
      setClearing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Visitor access for ${event.title}`}
    >
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg border border-hairline bg-surface shadow-xl">
        <div className="flex items-center justify-between border-b border-hairline px-6 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">
              Visitor access
            </h2>
            <p className="truncate text-[12px] text-ink-muted">{event.title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-md text-ink-muted hover:bg-canvas hover:text-ink"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        {/* Summary & Tabs */}
        <div className="space-y-4 border-b border-hairline px-6 py-4">
          <div className="grid grid-cols-3 divide-x divide-hairline rounded-md border border-hairline bg-canvas">
            <div className="px-4 py-3">
              <div className="text-[11px] font-medium uppercase tracking-[0.04em] text-ink-subtle">
                Unique visitors
              </div>
              <div className="mt-1 text-[20px] font-semibold tracking-[-0.02em] text-ink tabular-nums">
                {uniqueVisitors}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[11px] font-medium uppercase tracking-[0.04em] text-ink-subtle">
                Total entries
              </div>
              <div className="mt-1 text-[20px] font-semibold tracking-[-0.02em] text-ink tabular-nums">
                {totalEntries}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[11px] font-medium uppercase tracking-[0.04em] text-ink-subtle">
                Restricted
              </div>
              <div className="mt-1 text-[20px] font-semibold tracking-[-0.02em] text-ink tabular-nums">
                {restrictions.length}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-md border border-hairline bg-canvas p-0.5">
              <button
                type="button"
                onClick={() => setTab('activity')}
                className={`h-8 rounded-[5px] px-3 text-[12px] font-medium transition-colors ${
                  tab === 'activity' ? 'bg-ink text-white' : 'text-ink-muted hover:text-ink'
                }`}
              >
                Activity
              </button>
              <button
                type="button"
                onClick={() => setTab('restrictions')}
                className={`h-8 rounded-[5px] px-3 text-[12px] font-medium transition-colors tabular-nums ${
                  tab === 'restrictions' ? 'bg-ink text-white' : 'text-ink-muted hover:text-ink'
                }`}
              >
                Access control ({restrictions.length})
              </button>
            </div>

            {tab === 'activity' && (
              <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
                <div className="relative min-w-[180px] max-w-xs flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-subtle" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search name or email"
                    className="h-8 w-full rounded-md border border-hairline bg-canvas pl-8 pr-3 text-[12px] text-ink placeholder:text-ink-subtle focus:border-ink focus:bg-surface focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  disabled={filteredLogs.length === 0}
                  onClick={handleExportCsv}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-hairline bg-surface px-2.5 text-[12px] font-medium text-ink hover:border-hairline-strong disabled:opacity-40"
                >
                  <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>CSV</span>
                </button>
                <button
                  type="button"
                  disabled={clearing || logs.length === 0}
                  onClick={handleClear}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-hairline bg-surface px-2.5 text-[12px] font-medium text-ink-muted hover:border-red-300 hover:text-status-err disabled:opacity-40"
                >
                  {clearing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                  )}
                  <span>Clear</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {error && (
          <div className="mx-6 mt-4 rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-[13px] text-status-err">
            {error}
          </div>
        )}

        {/* Body */}
        <div className="min-h-[280px] flex-1 overflow-auto">
          {loading ? (
            <div className="flex h-56 items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-ink-subtle" />
            </div>
          ) : tab === 'activity' ? (
            filteredLogs.length === 0 ? (
              <div className="flex h-56 flex-col items-center justify-center px-6 text-center">
                <p className="text-[14px] font-medium text-ink">
                  {logs.length === 0 ? 'No visitor entries yet' : 'No matching visitors'}
                </p>
              </div>
            ) : (
              <table className="w-full min-w-[700px] border-collapse text-left">
                <thead className="sticky top-0 z-10 bg-canvas">
                  <tr className="border-b border-hairline text-[11px] font-medium uppercase tracking-[0.05em] text-ink-subtle">
                    <th className="px-6 py-2.5">Visitor</th>
                    <th className="px-4 py-2.5">Activity</th>
                    <th className="px-4 py-2.5">Device</th>
                    <th className="px-4 py-2.5">Time</th>
                    <th className="px-6 py-2.5 text-right">Access</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {filteredLogs.map((row) => {
                    const emailKey = row.visitor_email.toLowerCase();
                    const restriction = restrictionMap.get(emailKey);
                    const isBusy = busyEmail === emailKey;

                    return (
                      <tr key={row.id} className="hover:bg-canvas/60">
                        <td className="px-6 py-3">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[13px] font-medium text-ink">
                              {row.visitor_name}
                            </span>
                            {row.email_verified && (
                              <span
                                title="Email verified via OTP"
                                className="inline-flex items-center gap-0.5 text-[11px] text-status-ok"
                              >
                                <CheckCircle2 className="h-3 w-3" strokeWidth={2} />
                              </span>
                            )}
                          </div>
                          <div className="text-[12px] text-ink-muted">{row.visitor_email}</div>
                        </td>
                        <td className="px-4 py-3 text-[13px] text-ink-muted tabular-nums">
                          {formatActivity(row)}
                        </td>
                        <td className="px-4 py-3 text-[12px] text-ink-subtle">
                          {parseDevice(row.user_agent)}
                        </td>
                        <td className="px-4 py-3 text-[12px] text-ink-subtle tabular-nums">
                          {formatTimestamp(row.created_at)}
                        </td>
                        <td className="px-6 py-3 text-right">
                          {restriction ? (
                            <div className="inline-flex items-center gap-2">
                              <span
                                className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${
                                  restriction.restriction_type === 'blocked'
                                    ? 'border-red-200 bg-red-50 text-status-err'
                                    : 'border-amber-200 bg-amber-50 text-amber-800'
                                }`}
                              >
                                {restriction.restriction_type === 'blocked' ? (
                                  'Blocked'
                                ) : (
                                  `Until ${formatTimestamp(restriction.expires_at!)}`
                                )}
                              </span>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleRestore(emailKey)}
                                className="inline-flex h-7 items-center gap-1 rounded border border-hairline bg-surface px-2 text-[11px] font-medium text-ink hover:border-ink disabled:opacity-40"
                              >
                                <RotateCcw className="h-3 w-3" />
                                <span>Restore</span>
                              </button>
                            </div>
                          ) : suspendTarget === row.id ? (
                            <div className="inline-flex flex-wrap items-center justify-end gap-1">
                              {SUSPENSION_OPTIONS.map((opt) => (
                                <button
                                  key={opt.hours}
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleSuspend(emailKey, opt.hours)}
                                  className="h-7 rounded border border-hairline bg-surface px-2 text-[11px] font-medium text-ink hover:border-ink"
                                >
                                  {opt.label}
                                </button>
                              ))}
                              <button
                                type="button"
                                onClick={() => setSuspendTarget(null)}
                                className="h-7 px-1.5 text-[11px] text-ink-subtle hover:text-ink"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setSuspendTarget(row.id)}
                                title="Temporarily remove access"
                                className="inline-flex h-7 items-center gap-1 rounded border border-hairline bg-surface px-2 text-[11px] font-medium text-ink-muted hover:border-hairline-strong hover:text-ink disabled:opacity-40"
                              >
                                <Clock className="h-3 w-3" strokeWidth={1.75} />
                                <span>Remove</span>
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleBlock(emailKey)}
                                title="Permanently block email"
                                className="inline-flex h-7 items-center gap-1 rounded border border-hairline bg-surface px-2 text-[11px] font-medium text-ink-muted hover:border-red-300 hover:text-status-err disabled:opacity-40"
                              >
                                <Ban className="h-3 w-3" strokeWidth={1.75} />
                                <span>Block</span>
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )
          ) : (
            <div className="space-y-5 p-6">
              {/* Manual add restriction */}
              <form
                onSubmit={handleManualRestrict}
                className="flex flex-wrap items-end gap-2.5 rounded-md border border-hairline bg-canvas p-4"
              >
                <div className="min-w-[200px] flex-1">
                  <label className="mb-1 block text-[11px] font-medium text-ink-muted">
                    Email address
                  </label>
                  <input
                    type="email"
                    required
                    value={manualEmail}
                    onChange={(e) => setManualEmail(e.target.value)}
                    placeholder="guest@example.com"
                    className="h-9 w-full rounded-md border border-hairline bg-surface px-3 text-[13px] text-ink placeholder:text-ink-subtle focus:border-ink focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-ink-muted">
                    Action
                  </label>
                  <select
                    value={manualType}
                    onChange={(e) =>
                      setManualType(e.target.value === 'suspended' ? 'suspended' : 'blocked')
                    }
                    className="h-9 rounded-md border border-hairline bg-surface px-3 text-[13px] text-ink focus:border-ink focus:outline-none"
                  >
                    <option value="blocked">Block permanently</option>
                    <option value="suspended">Remove temporarily</option>
                  </select>
                </div>
                {manualType === 'suspended' && (
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-ink-muted">
                      Duration
                    </label>
                    <select
                      value={manualHours}
                      onChange={(e) => setManualHours(Number(e.target.value))}
                      className="h-9 rounded-md border border-hairline bg-surface px-3 text-[13px] text-ink focus:border-ink focus:outline-none"
                    >
                      {SUSPENSION_OPTIONS.map((opt) => (
                        <option key={opt.hours} value={opt.hours}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="min-w-[140px] flex-1">
                  <label className="mb-1 block text-[11px] font-medium text-ink-muted">
                    Reason (optional)
                  </label>
                  <input
                    type="text"
                    value={manualReason}
                    onChange={(e) => setManualReason(e.target.value)}
                    placeholder="Optional note"
                    className="h-9 w-full rounded-md border border-hairline bg-surface px-3 text-[13px] text-ink placeholder:text-ink-subtle focus:border-ink focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!manualEmail.trim() || busyEmail !== null}
                  className="inline-flex h-9 items-center rounded-md bg-ink px-4 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-40"
                >
                  Apply
                </button>
              </form>

              {restrictions.length === 0 ? (
                <div className="py-12 text-center text-[13px] text-ink-subtle">
                  No blocked or suspended email addresses for this event.
                </div>
              ) : (
                <div className="overflow-hidden rounded-md border border-hairline">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-b border-hairline bg-canvas text-[11px] font-medium uppercase tracking-[0.05em] text-ink-subtle">
                        <th className="px-4 py-2.5">Email</th>
                        <th className="px-4 py-2.5">Status</th>
                        <th className="px-4 py-2.5">Note</th>
                        <th className="px-4 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-hairline">
                      {restrictions.map((item) => (
                        <tr key={item.id}>
                          <td className="px-4 py-3 text-[13px] font-medium text-ink">
                            {item.email}
                          </td>
                          <td className="px-4 py-3 text-[12px]">
                            <span
                              className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium ${
                                item.restriction_type === 'blocked'
                                  ? 'border-red-200 bg-red-50 text-status-err'
                                  : 'border-amber-200 bg-amber-50 text-amber-800'
                              }`}
                            >
                              {item.restriction_type === 'blocked'
                                ? 'Blocked permanently'
                                : `Suspended until ${formatTimestamp(item.expires_at!)}`}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-[12px] text-ink-muted">
                            {item.reason ?? '—'}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              disabled={busyEmail === item.email.toLowerCase()}
                              onClick={() => handleRestore(item.email)}
                              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-hairline bg-surface px-3 text-[12px] font-medium text-ink hover:border-ink disabled:opacity-40"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              <span>Restore access</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

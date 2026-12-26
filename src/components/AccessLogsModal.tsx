import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Loader2, Search, Trash2, X } from 'lucide-react';
import { clearEventAccessLogs, getEventAccessLogs } from '../lib/api';
import type { AccessLogEntry, AdminEvent } from '../types';

interface AccessLogsModalProps {
  event: AdminEvent;
  onClose: () => void;
}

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
  const [logs, setLogs] = useState<AccessLogEntry[]>([]);
  const [uniqueVisitors, setUniqueVisitors] = useState(0);
  const [totalEntries, setTotalEntries] = useState(0);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getEventAccessLogs(event.id);
      setLogs(res.logs);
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

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter(
      (row) =>
        row.visitor_name.toLowerCase().includes(q) ||
        row.visitor_email.toLowerCase().includes(q),
    );
  }, [logs, search]);

  const handleExportCsv = () => {
    const headers = ['Name', 'Email', 'Activity', 'Matched Count', 'Device', 'Timestamp'];
    const lines = [headers.join(',')];
    for (const row of filteredLogs) {
      lines.push(
        [
          escapeCsvCell(row.visitor_name),
          escapeCsvCell(row.visitor_email),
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
      aria-label={`Visitor access logs for ${event.title}`}
    >
      <div className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-hairline bg-surface shadow-xl">
        <div className="flex items-center justify-between border-b border-hairline px-6 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">
              Visitor access logs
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

        {/* Summary & Controls */}
        <div className="space-y-4 border-b border-hairline px-6 py-4">
          <div className="grid grid-cols-2 divide-x divide-hairline rounded-md border border-hairline bg-canvas">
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
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-subtle" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name or email"
                className="h-9 w-full rounded-md border border-hairline bg-canvas pl-9 pr-3 text-[13px] text-ink placeholder:text-ink-subtle focus:border-ink focus:bg-surface focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={filteredLogs.length === 0}
                onClick={handleExportCsv}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-hairline bg-surface px-3 text-[12px] font-medium text-ink hover:border-hairline-strong disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Export CSV</span>
              </button>
              <button
                type="button"
                disabled={clearing || logs.length === 0}
                onClick={handleClear}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-hairline bg-surface px-3 text-[12px] font-medium text-ink-muted hover:border-red-300 hover:text-status-err disabled:opacity-40"
              >
                {clearing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                )}
                <span>Clear</span>
              </button>
            </div>
          </div>
        </div>

        {/* Table */}
        <div className="min-h-[260px] flex-1 overflow-auto">
          {loading ? (
            <div className="flex h-52 items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-ink-subtle" />
            </div>
          ) : error ? (
            <div className="m-6 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-status-err">
              {error}
            </div>
          ) : filteredLogs.length === 0 ? (
            <div className="flex h-52 flex-col items-center justify-center px-6 text-center">
              <p className="text-[14px] font-medium text-ink">
                {logs.length === 0 ? 'No visitor entries yet' : 'No matching visitors'}
              </p>
              {logs.length === 0 && !event.require_visitor_info && (
                <p className="mt-1 text-[12px] text-ink-subtle">
                  Enable "Require visitor name and email before access" in Event settings to record visitors.
                </p>
              )}
            </div>
          ) : (
            <table className="w-full min-w-[580px] border-collapse text-left">
              <thead className="sticky top-0 bg-canvas">
                <tr className="border-b border-hairline text-[11px] font-medium uppercase tracking-[0.05em] text-ink-subtle">
                  <th className="px-6 py-2.5">Visitor</th>
                  <th className="px-4 py-2.5">Activity</th>
                  <th className="px-4 py-2.5">Device</th>
                  <th className="px-6 py-2.5 text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {filteredLogs.map((row) => (
                  <tr key={row.id} className="hover:bg-canvas/60">
                    <td className="px-6 py-3">
                      <div className="text-[13px] font-medium text-ink">{row.visitor_name}</div>
                      <div className="text-[12px] text-ink-muted">{row.visitor_email}</div>
                    </td>
                    <td className="px-4 py-3 text-[13px] text-ink-muted tabular-nums">
                      {formatActivity(row)}
                    </td>
                    <td className="px-4 py-3 text-[12px] text-ink-subtle">
                      {parseDevice(row.user_agent)}
                    </td>
                    <td className="px-6 py-3 text-right text-[12px] text-ink-subtle tabular-nums">
                      {formatTimestamp(row.created_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

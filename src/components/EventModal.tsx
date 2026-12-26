import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Download, Folder, Loader2, X } from 'lucide-react';
import { createAdminEvent, updateAdminEvent } from '../lib/api';
import { DriveFolderPicker } from './DriveFolderPicker';
import type { AdminEvent } from '../types';

interface EventModalProps {
  event?: AdminEvent;
  onSaved: (event: AdminEvent) => void;
  onClose: () => void;
}

function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function EventModal({ event, onSaved, onClose }: EventModalProps) {
  const isEditing = Boolean(event);

  const [title, setTitle] = useState(event?.title ?? '');
  const [slug, setSlug] = useState(event?.slug ?? '');
  const [slugEdited, setSlugEdited] = useState(isEditing);
  const [eventDate, setEventDate] = useState(event?.event_date ?? '');
  const [folder, setFolder] = useState<{ id: string; name: string } | null>(
    event ? { id: event.drive_folder_id, name: event.drive_folder_name } : null,
  );
  const [includeSubfolders, setIncludeSubfolders] = useState(event?.include_subfolders ?? false);
  const [allowViewAll, setAllowViewAll] = useState(event?.allow_view_all ?? true);
  const [requireVisitorInfo, setRequireVisitorInfo] = useState(event?.require_visitor_info ?? true);
  const [threshold, setThreshold] = useState(event?.match_threshold ?? 0.52);
  const [pin, setPin] = useState('');
  const [removePin, setRemovePin] = useState(false);
  const [isActive, setIsActive] = useState(event?.is_active ?? true);

  const [showFolderPicker, setShowFolderPicker] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  const shareUrl = event ? `${window.location.origin}/e/${event.slug}` : '';

  useEffect(() => {
    if (!shareUrl) return;
    QRCode.toDataURL(shareUrl, {
      width: 360,
      margin: 2,
      color: { dark: '#111111', light: '#FFFFFF' },
    })
      .then((url) => setQrDataUrl(url))
      .catch(() => setQrDataUrl(null));
  }, [shareUrl]);

  const handleCopy = async () => {
    if (!shareUrl) return;
    await navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleDownloadQr = () => {
    if (!qrDataUrl || !event) return;
    const anchor = document.createElement('a');
    anchor.href = qrDataUrl;
    anchor.download = `${event.slug}-qr.png`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!title.trim()) {
      setError('Enter an event title.');
      return;
    }
    if (!isEditing && !folder) {
      setError('Select a Google Drive folder.');
      return;
    }

    setSaving(true);
    try {
      if (isEditing && event) {
        const res = await updateAdminEvent({
          event_id: event.id,
          title: title.trim(),
          event_date: eventDate || null,
          include_subfolders: includeSubfolders,
          allow_view_all: allowViewAll,
          require_visitor_info: requireVisitorInfo,
          match_threshold: threshold,
          is_active: isActive,
          pin: removePin ? undefined : pin.trim() || undefined,
          remove_pin: removePin,
        });
        onSaved(res.event);
      } else {
        const res = await createAdminEvent({
          title: title.trim(),
          slug: slug.trim().toLowerCase(),
          event_date: eventDate || null,
          drive_folder_id: folder!.id,
          include_subfolders: includeSubfolders,
          allow_view_all: allowViewAll,
          require_visitor_info: requireVisitorInfo,
          pin: pin.trim() || undefined,
          match_threshold: threshold,
        });
        onSaved(res.event);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save event.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
        role="dialog"
        aria-modal="true"
        aria-label={isEditing ? 'Event settings' : 'Create event'}
      >
        <div className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-hairline bg-surface shadow-xl">
          <div className="flex items-center justify-between border-b border-hairline px-6 py-4">
            <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">
              {isEditing ? 'Event settings' : 'New event'}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex h-8 w-8 items-center justify-center rounded-md text-ink-muted hover:bg-canvas hover:text-ink"
            >
              <X className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>

          <form onSubmit={handleSubmit} className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-ink-muted">
                Event title
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (!slugEdited) {
                    setSlug(slugifyTitle(e.target.value));
                  }
                }}
                placeholder="Annual Summit 2026"
                className="h-9 w-full rounded-md border border-hairline bg-surface px-3 text-[13px] text-ink placeholder:text-ink-subtle focus:border-ink focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-ink-muted">
                  Event code
                </label>
                <input
                  type="text"
                  required
                  disabled={isEditing}
                  value={slug}
                  onChange={(e) => {
                    setSlugEdited(true);
                    setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''));
                  }}
                  placeholder="annual-summit-2026"
                  className="h-9 w-full rounded-md border border-hairline bg-surface px-3 font-mono text-[12px] text-ink placeholder:text-ink-subtle focus:border-ink focus:outline-none disabled:bg-canvas disabled:text-ink-subtle"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-ink-muted">
                  Date
                </label>
                <input
                  type="date"
                  value={eventDate}
                  onChange={(e) => setEventDate(e.target.value)}
                  className="h-9 w-full rounded-md border border-hairline bg-surface px-3 text-[13px] text-ink focus:border-ink focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-ink-muted">
                Google Drive folder
              </label>
              {isEditing ? (
                <div className="flex h-9 items-center gap-2 rounded-md border border-hairline bg-canvas px-3 text-[13px] text-ink-muted">
                  <Folder className="h-4 w-4 shrink-0" strokeWidth={1.6} />
                  <span className="truncate">{folder?.name}</span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowFolderPicker(true)}
                  className="flex h-10 w-full items-center justify-between rounded-md border border-hairline bg-canvas px-3 text-[13px] transition-colors hover:border-hairline-strong"
                >
                  <span className="flex min-w-0 items-center gap-2 text-ink">
                    <Folder className="h-4 w-4 shrink-0 text-ink-muted" strokeWidth={1.6} />
                    <span className="truncate">
                      {folder ? folder.name : 'Browse Drive folders'}
                    </span>
                  </span>
                  <span className="shrink-0 text-[12px] font-medium text-ink-muted">
                    {folder ? 'Change' : 'Select'}
                  </span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-ink-muted">
                  Match sensitivity
                </label>
                <select
                  value={threshold}
                  onChange={(e) => setThreshold(Number(e.target.value))}
                  className="h-9 w-full rounded-md border border-hairline bg-surface px-3 text-[13px] text-ink focus:border-ink focus:outline-none"
                >
                  <option value={0.46}>Strict (0.46)</option>
                  <option value={0.52}>Balanced (0.52)</option>
                  <option value={0.58}>Broad (0.58)</option>
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-ink-muted">
                  {isEditing && event?.has_pin ? 'New passcode (optional)' : 'Passcode (optional)'}
                </label>
                <input
                  type="text"
                  disabled={removePin}
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  placeholder={isEditing && event?.has_pin ? 'Leave blank to keep' : '4-16 chars'}
                  className="h-9 w-full rounded-md border border-hairline bg-surface px-3 text-[13px] text-ink placeholder:text-ink-subtle focus:border-ink focus:outline-none disabled:bg-canvas"
                />
              </div>
            </div>

            <div className="flex flex-col gap-2.5 pt-1">
              <label className="flex cursor-pointer items-center gap-2.5 text-[13px] text-ink">
                <input
                  type="checkbox"
                  checked={includeSubfolders}
                  onChange={(e) => setIncludeSubfolders(e.target.checked)}
                  className="h-4 w-4 rounded border-hairline-strong accent-ink"
                />
                <span>Include subfolders when syncing</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2.5 text-[13px] text-ink">
                <input
                  type="checkbox"
                  checked={allowViewAll}
                  onChange={(e) => setAllowViewAll(e.target.checked)}
                  className="h-4 w-4 rounded border-hairline-strong accent-ink"
                />
                <span>Allow visitors to view all event photos</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2.5 text-[13px] text-ink">
                <input
                  type="checkbox"
                  checked={requireVisitorInfo}
                  onChange={(e) => setRequireVisitorInfo(e.target.checked)}
                  className="h-4 w-4 rounded border-hairline-strong accent-ink"
                />
                <span>Require email verification (OTP) before access</span>
              </label>

              {isEditing && event?.has_pin && (
                <label className="flex cursor-pointer items-center gap-2.5 text-[13px] text-ink-muted">
                  <input
                    type="checkbox"
                    checked={removePin}
                    onChange={(e) => setRemovePin(e.target.checked)}
                    className="h-4 w-4 rounded border-hairline-strong accent-ink"
                  />
                  <span>Remove passcode protection</span>
                </label>
              )}

              {isEditing && (
                <label className="flex cursor-pointer items-center gap-2.5 text-[13px] text-ink">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                    className="h-4 w-4 rounded border-hairline-strong accent-ink"
                  />
                  <span>Gallery active for visitors</span>
                </label>
              )}
            </div>

            {/* Share link & QR code when editing */}
            {isEditing && event && (
              <div className="rounded-md border border-hairline bg-canvas p-4">
                <div className="mb-2 text-[12px] font-medium text-ink-muted">Share link</div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={shareUrl}
                    className="h-8 flex-1 rounded border border-hairline bg-surface px-2.5 font-mono text-[11px] text-ink"
                  />
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex h-8 items-center gap-1.5 rounded border border-hairline bg-surface px-2.5 text-[12px] font-medium text-ink hover:border-ink"
                  >
                    {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>

                {qrDataUrl && (
                  <div className="mt-4 flex items-center gap-4">
                    <img
                      src={qrDataUrl}
                      alt={`QR code for ${event.title}`}
                      className="h-20 w-20 rounded border border-hairline bg-white p-1"
                    />
                    <div>
                      <p className="text-[12px] font-medium text-ink">Venue QR code</p>
                      <p className="mt-0.5 text-[12px] text-ink-subtle">
                        Download and print for instant guest access.
                      </p>
                      <button
                        type="button"
                        onClick={handleDownloadQr}
                        className="mt-2 inline-flex h-7 items-center gap-1.5 rounded border border-hairline bg-surface px-2.5 text-[12px] font-medium text-ink hover:border-ink"
                      >
                        <Download className="h-3 w-3" />
                        <span>Download PNG</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {error && (
              <div className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-[13px] text-status-err">
                {error}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 border-t border-hairline pt-4">
              <button
                type="button"
                onClick={onClose}
                className="h-9 rounded-md border border-hairline px-4 text-[13px] font-medium text-ink-muted hover:border-hairline-strong hover:text-ink"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex h-9 items-center gap-2 rounded-md bg-ink px-4 text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{isEditing ? 'Save changes' : 'Create event'}</span>
              </button>
            </div>
          </form>
        </div>
      </div>

      {showFolderPicker && (
        <DriveFolderPicker
          onSelect={(selected) => {
            setFolder(selected);
            setShowFolderPicker(false);
          }}
          onClose={() => setShowFolderPicker(false)}
        />
      )}
    </>
  );
}

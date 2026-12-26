import { useEffect, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Download, Loader2, X } from 'lucide-react';
import type { MatchedPhoto } from '../types';
import { triggerSingleDownload } from '../lib/zipDownload';

interface LightboxModalProps {
  photos: MatchedPhoto[];
  index: number;
  selectedIds: Set<string>;
  onClose: () => void;
  onChangeIndex: (nextIndex: number) => void;
  onToggleSelect: (id: string) => void;
}

export function LightboxModal({
  photos,
  index,
  selectedIds,
  onClose,
  onChangeIndex,
  onToggleSelect,
}: LightboxModalProps) {
  const photo = photos[index];
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const isSelected = selectedIds.has(photo.id);
  const hasPrev = index > 0;
  const hasNext = index < photos.length - 1;

  useEffect(() => {
    setDownloadError(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && hasPrev) onChangeIndex(index - 1);
      if (e.key === 'ArrowRight' && hasNext) onChangeIndex(index + 1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasNext, hasPrev, index, onChangeIndex, onClose]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  const handleDownload = async () => {
    setDownloading(true);
    setDownloadError(null);
    try {
      await triggerSingleDownload(photo);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#0d0d0d]/95 text-white backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={photo.filename}
    >
      {/* Top toolbar */}
      <div className="flex h-16 shrink-0 items-center justify-between border-b border-white/10 px-6">
        <div className="flex min-w-0 items-center gap-4">
          <span className="truncate text-[13px] font-medium text-white/90">{photo.filename}</span>
          <span className="shrink-0 text-[12px] text-white/50 tabular-nums">
            {index + 1} / {photos.length}
          </span>
          {photo.similarity !== null && (
            <span className="hidden shrink-0 rounded border border-white/15 px-2 py-0.5 text-[11px] text-white/70 tabular-nums sm:inline">
              {photo.similarity}% match
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onToggleSelect(photo.id)}
            className={`inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-[13px] font-medium transition-colors ${
              isSelected
                ? 'border-white bg-white text-ink'
                : 'border-white/20 text-white/90 hover:border-white/40 hover:bg-white/10'
            }`}
          >
            <Check className="h-3.5 w-3.5" strokeWidth={2} />
            <span>{isSelected ? 'Selected' : 'Select'}</span>
          </button>
          <button
            type="button"
            onClick={handleDownload}
            disabled={downloading}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-white px-3.5 text-[13px] font-medium text-ink transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            {downloading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
            )}
            <span>Download</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="ml-1 flex h-9 w-9 items-center justify-center rounded-md text-white/70 transition-colors hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Image stage */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden p-4 sm:p-10">
        {hasPrev && (
          <button
            type="button"
            onClick={() => onChangeIndex(index - 1)}
            aria-label="Previous photo"
            className="absolute left-4 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/50 text-white/85 transition-colors hover:bg-white/15"
          >
            <ChevronLeft className="h-5 w-5" strokeWidth={1.75} />
          </button>
        )}

        <div className="relative flex max-h-full max-w-full items-center justify-center">
          {loadedUrl !== photo.full_url && (
            <Loader2 className="absolute h-6 w-6 animate-spin text-white/60" />
          )}
          <img
            key={photo.full_url}
            src={photo.full_url}
            alt={photo.filename}
            onLoad={() => setLoadedUrl(photo.full_url)}
            className={`max-h-[calc(100vh-128px)] max-w-full rounded-sm object-contain transition-opacity duration-200 ${
              loadedUrl === photo.full_url ? 'opacity-100' : 'opacity-0'
            }`}
          />
        </div>

        {hasNext && (
          <button
            type="button"
            onClick={() => onChangeIndex(index + 1)}
            aria-label="Next photo"
            className="absolute right-4 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/50 text-white/85 transition-colors hover:bg-white/15"
          >
            <ChevronRight className="h-5 w-5" strokeWidth={1.75} />
          </button>
        )}
      </div>

      {downloadError && (
        <div className="border-t border-white/10 bg-[#1a1111] px-6 py-2.5 text-center text-[13px] text-red-300">
          {downloadError}
        </div>
      )}
    </div>
  );
}

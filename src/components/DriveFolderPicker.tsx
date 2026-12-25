import { useCallback, useEffect, useState } from 'react';
import { ChevronRight, Folder, Loader2, Search, X } from 'lucide-react';
import { listDriveFolders, resolveDriveFolder } from '../lib/api';
import type { DriveFolderItem } from '../types';

interface DriveFolderPickerProps {
  onSelect: (folder: { id: string; name: string }) => void;
  onClose: () => void;
}

interface Breadcrumb {
  id: string;
  name: string;
}

export function DriveFolderPicker({ onSelect, onClose }: DriveFolderPickerProps) {
  const [breadcrumbs, setBreadcrumbs] = useState<Breadcrumb[]>([{ id: 'root', name: 'My Drive' }]);
  const [folders, setFolders] = useState<DriveFolderItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [pasteUrl, setPasteUrl] = useState('');
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentFolder = breadcrumbs[breadcrumbs.length - 1];

  const loadFolders = useCallback(async (parentId: string, query?: string) => {
    setLoading(true);
    setError(null);
    try {
      const { folders: items } = await listDriveFolders(parentId, query);
      setFolders(items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to list Drive folders.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const trimmed = search.trim();
    const timer = window.setTimeout(() => {
      loadFolders(currentFolder.id, trimmed || undefined);
    }, trimmed ? 300 : 0);
    return () => window.clearTimeout(timer);
  }, [currentFolder.id, loadFolders, search]);

  const handleResolveUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteUrl.trim()) return;
    setResolving(true);
    setError(null);
    try {
      const { folder } = await resolveDriveFolder(pasteUrl.trim());
      onSelect(folder);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not verify that folder.');
    } finally {
      setResolving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Select Google Drive folder"
    >
      <div className="flex max-h-[82vh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-hairline bg-surface shadow-xl">
        <div className="flex items-center justify-between border-b border-hairline px-5 py-4">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">
            Select Drive folder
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

        {/* Search + Breadcrumbs */}
        <div className="space-y-3 border-b border-hairline px-5 py-3.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-subtle" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search folders"
              className="h-9 w-full rounded-md border border-hairline bg-canvas pl-9 pr-3 text-[13px] text-ink placeholder:text-ink-subtle focus:border-ink focus:bg-surface focus:outline-none"
            />
          </div>

          {!search.trim() && (
            <nav className="flex flex-wrap items-center gap-1 text-[12px] text-ink-muted">
              {breadcrumbs.map((crumb, idx) => (
                <div key={crumb.id} className="flex items-center gap-1">
                  {idx > 0 && <ChevronRight className="h-3 w-3 text-ink-subtle" />}
                  <button
                    type="button"
                    onClick={() => setBreadcrumbs((prev) => prev.slice(0, idx + 1))}
                    className={`rounded px-1 py-0.5 hover:bg-canvas ${
                      idx === breadcrumbs.length - 1 ? 'font-medium text-ink' : ''
                    }`}
                  >
                    {crumb.name}
                  </button>
                </div>
              ))}
            </nav>
          )}
        </div>

        {/* Folder list */}
        <div className="min-h-[260px] flex-1 overflow-y-auto px-2 py-2">
          {loading ? (
            <div className="flex h-52 items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-ink-subtle" />
            </div>
          ) : error ? (
            <div className="m-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-status-err">
              {error}
            </div>
          ) : folders.length === 0 ? (
            <div className="flex h-52 items-center justify-center text-[13px] text-ink-subtle">
              No subfolders found.
            </div>
          ) : (
            <ul className="divide-y divide-hairline/60">
              {folders.map((folder) => (
                <li
                  key={folder.id}
                  className="flex items-center justify-between gap-3 rounded-md px-3 py-2.5 transition-colors hover:bg-canvas"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      setBreadcrumbs((prev) => [...prev, { id: folder.id, name: folder.name }]);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <Folder className="h-4 w-4 shrink-0 text-ink-muted" strokeWidth={1.6} />
                    <span className="truncate text-[13px] font-medium text-ink">
                      {folder.name}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelect({ id: folder.id, name: folder.name })}
                    className="shrink-0 rounded-md border border-hairline bg-surface px-3 py-1 text-[12px] font-medium text-ink transition-colors hover:border-ink"
                  >
                    Select
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Paste link or ID fallback */}
        <form
          onSubmit={handleResolveUrl}
          className="flex items-center gap-2 border-t border-hairline bg-canvas px-5 py-3.5"
        >
          <input
            type="text"
            value={pasteUrl}
            onChange={(e) => setPasteUrl(e.target.value)}
            placeholder="Or paste Drive folder URL or ID"
            className="h-9 flex-1 rounded-md border border-hairline bg-surface px-3 text-[13px] text-ink placeholder:text-ink-subtle focus:border-ink focus:outline-none"
          />
          <button
            type="submit"
            disabled={resolving || !pasteUrl.trim()}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-ink px-4 text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            {resolving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>Use link</span>
          </button>
        </form>
      </div>
    </div>
  );
}

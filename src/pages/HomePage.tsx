import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { SiteHeader } from '../components/SiteHeader';

export function HomePage() {
  const [code, setCode] = useState('');
  const navigate = useNavigate();

  const navigateToEvent = (mode: 'selfie' | 'all') => {
    const cleaned = code.trim().toLowerCase();
    if (!cleaned) return;
    const base = `/e/${encodeURIComponent(cleaned)}`;
    navigate(mode === 'all' ? `${base}?view=all` : base);
  };

  const handleOpen = (e: React.FormEvent) => {
    e.preventDefault();
    navigateToEvent('selfie');
  };

  return (
    <div className="flex min-h-screen flex-col bg-canvas">
      <SiteHeader />

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-6 py-20 sm:py-28">
        <div className="max-w-xl">
          <h1 className="text-[40px] font-semibold leading-[1.08] tracking-[-0.035em] text-ink sm:text-[54px]">
            Find your event photos.
          </h1>
          <p className="mt-5 text-[16px] leading-relaxed text-ink-muted">
            Enter an event code to match your photos with a selfie or browse the full event gallery.
          </p>

          <form onSubmit={handleOpen} className="mt-9 max-w-md space-y-2.5">
            <input
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="Event code (e.g. annual-summit)"
              aria-label="Event code"
              className="h-11 w-full rounded-md border border-hairline-strong bg-surface px-3.5 text-[14px] text-ink placeholder:text-ink-subtle focus:border-ink focus:outline-none"
            />
            <div className="flex flex-col gap-2.5 sm:flex-row">
              <button
                type="submit"
                disabled={!code.trim()}
                className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-md bg-ink px-5 text-[14px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
              >
                <span>Find by selfie</span>
                <ArrowRight className="h-4 w-4" strokeWidth={1.75} />
              </button>
              <button
                type="button"
                disabled={!code.trim()}
                onClick={() => navigateToEvent('all')}
                className="inline-flex h-11 flex-1 items-center justify-center rounded-md border border-hairline-strong bg-surface px-5 text-[14px] font-medium text-ink transition-colors hover:border-ink disabled:opacity-40"
              >
                View all photos
              </button>
            </div>
          </form>

          <div className="mt-5 text-[13px] text-ink-subtle">
            Organizing an event?{' '}
            <Link to="/admin" className="font-medium text-ink underline-offset-4 hover:underline">
              Open Admin Console
            </Link>
          </div>
        </div>

        <section className="mt-24 grid grid-cols-1 gap-8 border-t border-hairline pt-10 sm:grid-cols-3">
          <div>
            <div className="text-[11px] font-medium tracking-[0.06em] text-ink-subtle tabular-nums">
              01
            </div>
            <h2 className="mt-2 text-[14px] font-semibold text-ink">Private Google Drive</h2>
            <p className="mt-1.5 text-[13px] leading-relaxed text-ink-muted">
              Folders stay private. Photos are streamed only through short-lived signed links.
            </p>
          </div>
          <div>
            <div className="text-[11px] font-medium tracking-[0.06em] text-ink-subtle tabular-nums">
              02
            </div>
            <h2 className="mt-2 text-[14px] font-semibold text-ink">On-device selfie scan</h2>
            <p className="mt-1.5 text-[13px] leading-relaxed text-ink-muted">
              Facial descriptors are computed inside the browser without uploading your selfie.
            </p>
          </div>
          <div>
            <div className="text-[11px] font-medium tracking-[0.06em] text-ink-subtle tabular-nums">
              03
            </div>
            <h2 className="mt-2 text-[14px] font-semibold text-ink">Single or ZIP download</h2>
            <p className="mt-1.5 text-[13px] leading-relaxed text-ink-muted">
              Review high-resolution matches in a lightbox and download individual files or archives.
            </p>
          </div>
        </section>
      </main>

      <footer className="border-t border-hairline">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-2 px-6 py-5 text-[12px] text-ink-subtle sm:flex-row">
          <span>FrameFind</span>
          <span className="font-medium text-black opacity-100">
            © {new Date().getFullYear()} VasuHapani 💙 All rights reserved.
          </span>
          <span>Selfies are processed locally in your browser.</span>
        </div>
      </footer>
    </div>
  );
}

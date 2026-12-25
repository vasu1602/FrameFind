import { Terminal } from 'lucide-react';
import { SiteHeader } from './SiteHeader';

interface SetupNoticeProps {
  title?: string;
}

export function SetupNotice({ title = 'Backend configuration required' }: SetupNoticeProps) {
  return (
    <div className="min-h-screen bg-canvas">
      <SiteHeader />
      <main className="mx-auto max-w-xl px-6 py-24">
        <div className="rounded-lg border border-hairline bg-surface p-8">
          <div className="mb-5 flex h-10 w-10 items-center justify-center rounded-md border border-hairline bg-canvas text-ink">
            <Terminal className="h-4 w-4" strokeWidth={1.75} />
          </div>
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-ink">{title}</h1>
          <p className="mt-2 text-[14px] leading-relaxed text-ink-muted">
            Connect a Supabase project to enable private Google Drive access, face indexing, and signed photo delivery.
          </p>
          <div className="mt-6 rounded-md border border-hairline bg-canvas p-4 font-mono text-[12px] leading-6 text-ink">
            <div>VITE_SUPABASE_URL=https://your-project-ref.supabase.co</div>
            <div>VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...</div>
          </div>
          <p className="mt-4 text-[13px] text-ink-subtle">
            Copy <span className="font-mono text-ink-muted">.env.example</span> to{' '}
            <span className="font-mono text-ink-muted">.env</span>, add your project keys, and follow{' '}
            <span className="font-mono text-ink-muted">DEPLOYMENT.md</span>.
          </p>
        </div>
      </main>
    </div>
  );
}

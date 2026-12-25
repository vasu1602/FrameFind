import { Link } from 'react-router-dom';
import { BrandMark } from './BrandMark';

interface SiteHeaderProps {
  rightSlot?: React.ReactNode;
}

export function SiteHeader({ rightSlot }: SiteHeaderProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-hairline bg-canvas/90 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6">
        <Link
          to="/"
          className="flex items-center gap-2.5 text-ink transition-opacity hover:opacity-75"
        >
          <BrandMark size={24} />
          <span className="text-[15px] font-semibold tracking-[-0.02em]">FrameFind</span>
        </Link>
        <div className="flex items-center gap-4">
          {rightSlot ?? (
            <Link
              to="/admin"
              className="text-[13px] font-medium text-ink-muted transition-colors hover:text-ink"
            >
              Admin
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}

import JSZip from 'jszip';
import type { MatchedPhoto } from '../types';

function deduplicateFilename(name: string, used: Map<string, number>): string {
  const clean = name.trim() || 'photo.jpg';
  const count = used.get(clean) ?? 0;
  used.set(clean, count + 1);
  if (count === 0) return clean;
  const dot = clean.lastIndexOf('.');
  if (dot <= 0) return `${clean}-${count}`;
  return `${clean.slice(0, dot)}-${count}${clean.slice(dot)}`;
}

export async function downloadPhotosAsZip(
  photos: MatchedPhoto[],
  zipFilename: string,
  onProgress?: (completed: number, total: number) => void,
): Promise<{ downloaded: number; failed: number }> {
  const zip = new JSZip();
  const usedNames = new Map<string, number>();
  let downloaded = 0;
  let failed = 0;

  for (let i = 0; i < photos.length; i += 1) {
    const photo = photos[i];
    try {
      const res = await fetch(photo.download_url);
      if (!res.ok) {
        failed += 1;
      } else {
        const blob = await res.blob();
        const filename = deduplicateFilename(photo.filename, usedNames);
        zip.file(filename, blob);
        downloaded += 1;
      }
    } catch {
      failed += 1;
    }
    onProgress?.(i + 1, photos.length);
  }

  if (downloaded === 0) {
    throw new Error('Could not download the selected photos. Re-scan your selfie and try again.');
  }

  const archive = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(archive);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = zipFilename.endsWith('.zip') ? zipFilename : `${zipFilename}.zip`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);

  return { downloaded, failed };
}

export async function triggerSingleDownload(photo: MatchedPhoto): Promise<void> {
  const res = await fetch(photo.download_url);
  if (!res.ok) {
    throw new Error('Photo link expired. Re-scan your selfie to refresh download links.');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = photo.filename || 'photo.jpg';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

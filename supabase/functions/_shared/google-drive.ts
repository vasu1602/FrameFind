import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { decryptText, getTokenEncryptionSecret } from './crypto.ts';

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';

export interface DriveFolderItem {
  id: string;
  name: string;
  modifiedTime: string | null;
  parents: string[];
}

export interface DriveImageItem {
  id: string;
  name: string;
  mimeType: string;
  size: number | null;
  width: number | null;
  height: number | null;
  modifiedTime: string | null;
}

const SUPPORTED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export async function refreshGoogleAccessToken(refreshToken: string): Promise<string> {
  const clientId = Deno.env.get('GOOGLE_CLIENT_ID');
  const clientSecret = Deno.env.get('GOOGLE_CLIENT_SECRET');
  if (!clientId || !clientSecret) {
    throw new Error('Missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET secrets.');
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });

  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Google token refresh failed (${res.status}): ${detail.slice(0, 200)}`);
  }

  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) {
    throw new Error('Google token response omitted access_token.');
  }
  return data.access_token;
}

export async function getOwnerAccessToken(
  adminClient: SupabaseClient,
  ownerId: string,
): Promise<string> {
  const { data, error } = await adminClient
    .from('drive_credentials')
    .select('encrypted_refresh_token, iv')
    .eq('user_id', ownerId)
    .maybeSingle();

  if (error || !data) {
    throw new Error('Google Drive is not connected for this account. Reconnect Drive in Admin.');
  }

  const refreshToken = await decryptText(
    data.encrypted_refresh_token,
    data.iv,
    getTokenEncryptionSecret(),
  );
  return refreshGoogleAccessToken(refreshToken);
}

export async function listDriveFolders(
  accessToken: string,
  parentId: string,
  search?: string,
): Promise<DriveFolderItem[]> {
  const clauses: string[] = [
    "mimeType = 'application/vnd.google-apps.folder'",
    'trashed = false',
  ];

  const trimmedSearch = search?.trim();
  if (trimmedSearch) {
    clauses.push(`name contains '${escapeDriveQueryValue(trimmedSearch)}'`);
  } else {
    clauses.push(`'${escapeDriveQueryValue(parentId || 'root')}' in parents`);
  }

  const url = new URL(`${DRIVE_API_BASE}/files`);
  url.searchParams.set('q', clauses.join(' and '));
  url.searchParams.set('fields', 'files(id,name,modifiedTime,parents)');
  url.searchParams.set('orderBy', 'name');
  url.searchParams.set('pageSize', '100');
  url.searchParams.set('includeItemsFromAllDrives', 'true');
  url.searchParams.set('supportsAllDrives', 'true');

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Google Drive folder lookup failed (${res.status}): ${text.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    files?: Array<{ id: string; name: string; modifiedTime?: string; parents?: string[] }>;
  };

  return (data.files ?? []).map((f) => ({
    id: f.id,
    name: f.name,
    modifiedTime: f.modifiedTime ?? null,
    parents: f.parents ?? [],
  }));
}

export async function getDriveFolderMetadata(
  accessToken: string,
  folderId: string,
): Promise<{ id: string; name: string }> {
  const url = new URL(`${DRIVE_API_BASE}/files/${encodeURIComponent(folderId)}`);
  url.searchParams.set('fields', 'id,name,mimeType,trashed');
  url.searchParams.set('supportsAllDrives', 'true');

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!res.ok) {
    throw new Error('Folder could not be accessed with the connected Google account.');
  }

  const data = (await res.json()) as { id: string; name: string; mimeType?: string; trashed?: boolean };
  if (data.trashed || data.mimeType !== 'application/vnd.google-apps.folder') {
    throw new Error('Selected item is not an active Google Drive folder.');
  }
  return { id: data.id, name: data.name };
}

export async function listDriveImages(
  accessToken: string,
  rootFolderId: string,
  includeSubfolders: boolean,
): Promise<DriveImageItem[]> {
  const visitedFolders = new Set<string>();
  const queue: string[] = [rootFolderId];
  const images: DriveImageItem[] = [];
  const maxFolders = 60;
  const maxImages = 5000;

  while (queue.length > 0 && visitedFolders.size < maxFolders && images.length < maxImages) {
    const folderId = queue.shift()!;
    if (visitedFolders.has(folderId)) continue;
    visitedFolders.add(folderId);

    let pageToken: string | undefined;
    do {
      const url = new URL(`${DRIVE_API_BASE}/files`);
      const mimeClause = includeSubfolders
        ? "(mimeType contains 'image/' or mimeType = 'application/vnd.google-apps.folder')"
        : "mimeType contains 'image/'";
      url.searchParams.set('q', `'${escapeDriveQueryValue(folderId)}' in parents and trashed = false and ${mimeClause}`);
      url.searchParams.set(
        'fields',
        'nextPageToken,files(id,name,mimeType,size,modifiedTime,imageMediaMetadata(width,height))',
      );
      url.searchParams.set('pageSize', '200');
      url.searchParams.set('includeItemsFromAllDrives', 'true');
      url.searchParams.set('supportsAllDrives', 'true');
      if (pageToken) {
        url.searchParams.set('pageToken', pageToken);
      }

      const res = await fetch(url.toString(), {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Google Drive image listing failed (${res.status}): ${text.slice(0, 200)}`);
      }

      const data = (await res.json()) as {
        nextPageToken?: string;
        files?: Array<{
          id: string;
          name: string;
          mimeType: string;
          size?: string;
          modifiedTime?: string;
          imageMediaMetadata?: { width?: number; height?: number };
        }>;
      };

      for (const file of data.files ?? []) {
        if (file.mimeType === 'application/vnd.google-apps.folder') {
          if (includeSubfolders && !visitedFolders.has(file.id)) {
            queue.push(file.id);
          }
          continue;
        }
        if (!SUPPORTED_IMAGE_MIME_TYPES.has(file.mimeType.toLowerCase())) {
          continue;
        }
        images.push({
          id: file.id,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size ? Number(file.size) : null,
          width: file.imageMediaMetadata?.width ?? null,
          height: file.imageMediaMetadata?.height ?? null,
          modifiedTime: file.modifiedTime ?? null,
        });
        if (images.length >= maxImages) break;
      }

      pageToken = data.nextPageToken;
    } while (pageToken && images.length < maxImages);
  }

  return images;
}

export async function fetchDriveImageResponse(
  accessToken: string,
  fileId: string,
  mode: 'thumb' | 'index' | 'full' | 'download',
): Promise<Response> {
  if (mode === 'download') {
    const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
    return fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  }

  // Request a resized thumbnail from Drive for speed and broad format support (incl. HEIC/RAW).
  const sizePx = mode === 'thumb' ? 640 : mode === 'index' ? 1280 : 1600;
  const metaUrl = new URL(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`);
  metaUrl.searchParams.set('fields', 'thumbnailLink,mimeType');
  metaUrl.searchParams.set('supportsAllDrives', 'true');

  const metaRes = await fetch(metaUrl.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (metaRes.ok) {
    const meta = (await metaRes.json()) as { thumbnailLink?: string; mimeType?: string };
    if (meta.thumbnailLink) {
      const resizedUrl = meta.thumbnailLink.replace(/=s\d+.*$/, `=s${sizePx}`);
      const thumbRes = await fetch(resizedUrl, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (thumbRes.ok) {
        return thumbRes;
      }
      // Some Google thumbnail URLs omit auth requirement; retry once cleanly without header.
      const publicThumbRes = await fetch(resizedUrl);
      if (publicThumbRes.ok) {
        return publicThumbRes;
      }
    }
  }

  // Fallback to full media stream when thumbnail is unavailable.
  const mediaUrl = `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
  return fetch(mediaUrl, { headers: { Authorization: `Bearer ${accessToken}` } });
}

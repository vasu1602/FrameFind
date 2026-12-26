export interface PublicEventInfo {
  slug: string;
  title: string;
  event_date: string | null;
  requires_pin: boolean;
  match_threshold: number;
  indexed_photos: number;
  total_photos: number;
  allow_view_all: boolean;
  require_visitor_info: boolean;
}

export interface AdminEvent {
  id: string;
  slug: string;
  title: string;
  event_date: string | null;
  drive_folder_id: string;
  drive_folder_name: string;
  include_subfolders: boolean;
  allow_view_all: boolean;
  require_visitor_info: boolean;
  has_pin: boolean;
  match_threshold: number;
  is_active: boolean;
  total_photos: number;
  indexed_photos: number;
  failed_photos: number;
  total_faces: number;
  last_synced_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DriveConnectionStatus {
  connected: boolean;
  google_email: string | null;
  updated_at: string | null;
}

export interface DriveFolderItem {
  id: string;
  name: string;
  modifiedTime: string | null;
  parents: string[];
}

export interface PendingPhotoItem {
  id: string;
  filename: string;
  mime_type: string;
  index_status: 'pending' | 'failed';
}

export interface FaceDetectionResult {
  embedding: number[];
  box_x: number;
  box_y: number;
  box_w: number;
  box_h: number;
  detection_score: number;
  cropDataUrl?: string;
}

export interface MatchedPhoto {
  id: string;
  filename: string;
  mime_type: string;
  width: number | null;
  height: number | null;
  distance: number | null;
  similarity: number | null;
  thumb_url: string;
  full_url: string;
  download_url: string;
}

export interface MatchResponse {
  matched_count: number;
  page: number;
  page_size: number;
  has_more: boolean;
  threshold_used: number;
  expires_at: string;
  photos: MatchedPhoto[];
}

export interface AllPhotosResponse {
  total_count: number;
  page: number;
  page_size: number;
  has_more: boolean;
  expires_at: string;
  photos: MatchedPhoto[];
}

export interface VisitorSession {
  token: string;
  name: string;
  email: string;
}

export interface AccessLogEntry {
  id: string;
  visitor_name: string;
  visitor_email: string;
  action: 'enter' | 'selfie_match' | 'view_all';
  matched_count: number | null;
  email_verified: boolean;
  user_agent: string | null;
  created_at: string;
}

export interface VisitorRestriction {
  id: string;
  email: string;
  restriction_type: 'blocked' | 'suspended';
  expires_at: string | null;
  reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface AccessLogsResponse {
  unique_visitors: number;
  total_entries: number;
  logs: AccessLogEntry[];
  restrictions: VisitorRestriction[];
}

export interface EmbeddingSavePayload {
  photo_id: string;
  status: 'indexed' | 'failed' | 'skipped';
  error?: string;
  width?: number;
  height?: number;
  faces?: Array<{
    embedding: number[];
    box_x: number;
    box_y: number;
    box_w: number;
    box_h: number;
    detection_score: number;
  }>;
}

export type SensitivityPreset = 'strict' | 'balanced' | 'broad';

export const SENSITIVITY_THRESHOLDS: Record<SensitivityPreset, number> = {
  strict: 0.46,
  balanced: 0.52,
  broad: 0.58,
};

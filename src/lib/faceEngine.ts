import type * as FaceApiTypes from '@vladmandic/face-api';
import type { FaceDetectionResult } from '../types';

const MODEL_PATH = '/models';

let faceapiModule: typeof FaceApiTypes | null = null;
let loadPromise: Promise<typeof FaceApiTypes> | null = null;
let loaded = false;

export function areModelsLoaded(): boolean {
  return loaded;
}

async function getFaceApi(): Promise<typeof FaceApiTypes> {
  if (faceapiModule) return faceapiModule;
  const mod = await import('@vladmandic/face-api');
  faceapiModule = mod;
  return mod;
}

export async function loadFaceModels(onProgress?: (label: string) => void): Promise<void> {
  if (loaded && faceapiModule) return;
  if (loadPromise) {
    await loadPromise;
    return;
  }

  loadPromise = (async () => {
    onProgress?.('Loading face engine');
    const faceapi = await getFaceApi();
    onProgress?.('Loading face detection model');
    await faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_PATH);
    onProgress?.('Loading facial landmark model');
    await faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_PATH);
    onProgress?.('Loading recognition descriptor model');
    await faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_PATH);
    loaded = true;
    return faceapi;
  })();

  try {
    await loadPromise;
  } catch (err) {
    loadPromise = null;
    throw err;
  }
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number(value.toFixed(4))));
}

function createFaceCropDataUrl(
  source: HTMLImageElement | HTMLCanvasElement,
  box: { x: number; y: number; width: number; height: number },
  sourceWidth: number,
  sourceHeight: number,
): string {
  const pad = Math.max(box.width, box.height) * 0.28;
  const sx = Math.max(0, box.x - pad);
  const sy = Math.max(0, box.y - pad);
  const sw = Math.min(sourceWidth - sx, box.width + pad * 2);
  const sh = Math.min(sourceHeight - sy, box.height + pad * 2);

  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, 160, 160);
  return canvas.toDataURL('image/jpeg', 0.88);
}

export async function detectFacesWithEmbeddings(
  input: HTMLImageElement | HTMLCanvasElement,
  options: {
    minConfidence?: number;
    includeCrops?: boolean;
  } = {},
): Promise<{ faces: FaceDetectionResult[]; width: number; height: number }> {
  await loadFaceModels();
  const faceapi = await getFaceApi();

  const width =
    input instanceof HTMLImageElement ? input.naturalWidth || input.width : input.width;
  const height =
    input instanceof HTMLImageElement ? input.naturalHeight || input.height : input.height;

  if (!width || !height) {
    return { faces: [], width: 0, height: 0 };
  }

  const detectorOptions = new faceapi.SsdMobilenetv1Options({
    minConfidence: options.minConfidence ?? 0.5,
  });

  const detections = await faceapi
    .detectAllFaces(input, detectorOptions)
    .withFaceLandmarks()
    .withFaceDescriptors();

  const faces: FaceDetectionResult[] = detections
    .map((det) => {
      const box = det.detection.box;
      const score = det.detection.score;
      const descriptor = Array.from(det.descriptor).map((n) => Number(n.toFixed(6)));
      const result: FaceDetectionResult = {
        embedding: descriptor,
        box_x: clamp01(box.x / width),
        box_y: clamp01(box.y / height),
        box_w: clamp01(box.width / width),
        box_h: clamp01(box.height / height),
        detection_score: clamp01(score),
      };
      if (options.includeCrops) {
        result.cropDataUrl = createFaceCropDataUrl(input, box, width, height);
      }
      return result;
    })
    .sort((a, b) => b.box_w * b.box_h - a.box_w * a.box_h);

  return { faces, width, height };
}

export function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Failed to decode image.'));
    };
    img.src = objectUrl;
  });
}

export function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return loadImageFromBlob(file);
}

export function captureVideoFrameCanvas(video: HTMLVideoElement, maxDim = 960): HTMLCanvasElement {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) {
    throw new Error('Camera feed is not ready yet.');
  }
  const scale = Math.min(1, maxDim / Math.max(vw, vh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vw * scale);
  canvas.height = Math.round(vh * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to read camera frame.');
  }
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas;
}

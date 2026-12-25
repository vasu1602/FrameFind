import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Loader2, RefreshCw, SwitchCamera, Upload } from 'lucide-react';
import {
  captureVideoFrameCanvas,
  detectFacesWithEmbeddings,
  loadFaceModels,
  loadImageFromFile,
} from '../lib/faceEngine';
import {
  SENSITIVITY_THRESHOLDS,
  type FaceDetectionResult,
  type SensitivityPreset,
} from '../types';

interface SelfieCaptureProps {
  busy: boolean;
  defaultThreshold: number;
  onSubmitEmbedding: (embedding: number[], threshold: number) => void;
}

function thresholdToPreset(value: number): SensitivityPreset {
  if (value <= 0.48) return 'strict';
  if (value >= 0.56) return 'broad';
  return 'balanced';
}

export function SelfieCapture({
  busy,
  defaultThreshold,
  onSubmitEmbedding,
}: SelfieCaptureProps) {
  const [mode, setMode] = useState<'camera' | 'upload'>('camera');
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [modelStatus, setModelStatus] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detectedFaces, setDetectedFaces] = useState<FaceDetectionResult[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [preset, setPreset] = useState<SensitivityPreset>(() =>
    thresholdToPreset(defaultThreshold),
  );

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraReady(false);
  }, []);

  useEffect(() => {
    if (mode !== 'camera' || detectedFaces.length > 1) {
      stopStream();
      return;
    }

    let cancelled = false;
    setCameraError(null);
    setCameraReady(false);

    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Camera access is not available in this browser. Switch to Upload.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode,
            width: { ideal: 1280 },
            height: { ideal: 960 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setCameraReady(true);
        }
      } catch {
        if (!cancelled) {
          setCameraError('Camera permission denied. Allow access or upload a photo instead.');
        }
      }
    }

    startCamera();
    return () => {
      cancelled = true;
      stopStream();
    };
  }, [detectedFaces.length, facingMode, mode, stopStream]);

  const processInput = async (input: HTMLImageElement | HTMLCanvasElement) => {
    setAnalyzing(true);
    setError(null);
    setDetectedFaces([]);

    try {
      await loadFaceModels((status) => setModelStatus(status));
      setModelStatus('Analyzing face');
      const { faces } = await detectFacesWithEmbeddings(input, {
        minConfidence: 0.5,
        includeCrops: true,
      });

      if (faces.length === 0) {
        setError('No clear face detected. Ensure good lighting and face the camera directly.');
        return;
      }

      if (faces.length === 1) {
        stopStream();
        onSubmitEmbedding(faces[0].embedding, SENSITIVITY_THRESHOLDS[preset]);
        return;
      }

      stopStream();
      setDetectedFaces(faces);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process image.');
    } finally {
      setAnalyzing(false);
      setModelStatus(null);
    }
  };

  const handleCapture = async () => {
    if (!videoRef.current || !cameraReady) return;
    try {
      const canvas = captureVideoFrameCanvas(videoRef.current, 960);
      await processInput(canvas);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to capture photo.');
    }
  };

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Select a JPEG, PNG, or WebP image.');
      return;
    }
    try {
      const img = await loadImageFromFile(file);
      await processInput(img);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read image file.');
    }
  };

  const isWorking = busy || analyzing;

  return (
    <div className="mx-auto w-full max-w-lg">
      {/* Mode switch */}
      <div className="mb-5 flex items-center justify-between gap-4">
        <div className="inline-flex rounded-md border border-hairline bg-surface p-0.5">
          <button
            type="button"
            disabled={isWorking}
            onClick={() => {
              setDetectedFaces([]);
              setError(null);
              setMode('camera');
            }}
            className={`inline-flex h-8 items-center gap-1.5 rounded-[5px] px-3 text-[13px] font-medium transition-colors ${
              mode === 'camera'
                ? 'bg-ink text-white'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            <Camera className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>Camera</span>
          </button>
          <button
            type="button"
            disabled={isWorking}
            onClick={() => {
              setDetectedFaces([]);
              setError(null);
              setMode('upload');
            }}
            className={`inline-flex h-8 items-center gap-1.5 rounded-[5px] px-3 text-[13px] font-medium transition-colors ${
              mode === 'upload'
                ? 'bg-ink text-white'
                : 'text-ink-muted hover:text-ink'
            }`}
          >
            <Upload className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>Upload</span>
          </button>
        </div>

        {/* Sensitivity preset */}
        <div className="inline-flex rounded-md border border-hairline bg-surface p-0.5">
          {(['strict', 'balanced', 'broad'] as SensitivityPreset[]).map((level) => (
            <button
              key={level}
              type="button"
              disabled={isWorking}
              onClick={() => setPreset(level)}
              className={`h-8 rounded-[5px] px-2.5 text-[12px] font-medium capitalize transition-colors ${
                preset === level
                  ? 'bg-canvas text-ink shadow-[inset_0_0_0_1px_#d4d4d4]'
                  : 'text-ink-subtle hover:text-ink'
              }`}
            >
              {level}
            </button>
          ))}
        </div>
      </div>

      {/* Multi-face picker */}
      {detectedFaces.length > 1 ? (
        <div className="rounded-lg border border-hairline bg-surface p-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-[15px] font-semibold text-ink">Select your face</h2>
              <p className="mt-0.5 text-[13px] text-ink-muted">
                {detectedFaces.length} faces detected in this image.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setDetectedFaces([])}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-hairline px-2.5 text-[12px] font-medium text-ink-muted hover:border-hairline-strong hover:text-ink"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Retry</span>
            </button>
          </div>
          <div className="mt-5 grid grid-cols-3 gap-3 sm:grid-cols-4">
            {detectedFaces.map((face, idx) => (
              <button
                key={`${face.box_x}-${face.box_y}-${idx}`}
                type="button"
                disabled={isWorking}
                onClick={() =>
                  onSubmitEmbedding(face.embedding, SENSITIVITY_THRESHOLDS[preset])
                }
                className="group overflow-hidden rounded-md border border-hairline bg-canvas transition-all hover:border-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
              >
                {face.cropDataUrl ? (
                  <img
                    src={face.cropDataUrl}
                    alt={`Detected face ${idx + 1}`}
                    className="aspect-square w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                  />
                ) : (
                  <div className="flex aspect-square items-center justify-center text-[12px] text-ink-muted">
                    Face {idx + 1}
                  </div>
                )}
              </button>
            ))}
          </div>
        </div>
      ) : mode === 'camera' ? (
        <div className="overflow-hidden rounded-lg border border-hairline bg-surface">
          <div className="relative aspect-[4/3] w-full bg-[#121212]">
            {cameraError ? (
              <div className="flex h-full flex-col items-center justify-center px-6 text-center">
                <p className="text-[14px] text-white/85">{cameraError}</p>
                <button
                  type="button"
                  onClick={() => setMode('upload')}
                  className="mt-4 inline-flex h-9 items-center gap-2 rounded-md bg-white px-4 text-[13px] font-medium text-ink"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>Upload a photo</span>
                </button>
              </div>
            ) : (
              <>
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className={`h-full w-full object-cover ${
                    facingMode === 'user' ? '-scale-x-100' : ''
                  }`}
                />
                {/* Subtle oval framing guide */}
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="h-[66%] w-[44%] rounded-full border border-white/55 shadow-[0_0_0_9999px_rgba(0,0,0,0.28)]" />
                </div>
                {!cameraReady && (
                  <div className="absolute inset-0 flex items-center justify-center bg-[#121212]">
                    <Loader2 className="h-5 w-5 animate-spin text-white/70" />
                  </div>
                )}
                {isWorking && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-black/60 text-white">
                    <Loader2 className="h-5 w-5 animate-spin" />
                    <span className="text-[13px] font-medium">
                      {modelStatus ?? 'Matching photos'}
                    </span>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="flex items-center justify-between border-t border-hairline px-5 py-4">
            <button
              type="button"
              disabled={isWorking || Boolean(cameraError)}
              onClick={() =>
                setFacingMode((prev) => (prev === 'user' ? 'environment' : 'user'))
              }
              aria-label="Switch camera"
              className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-hairline text-ink-muted transition-colors hover:border-hairline-strong hover:text-ink disabled:opacity-40"
            >
              <SwitchCamera className="h-4 w-4" strokeWidth={1.75} />
            </button>

            <button
              type="button"
              disabled={!cameraReady || isWorking}
              onClick={handleCapture}
              className="inline-flex h-10 items-center gap-2 rounded-md bg-ink px-6 text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              {isWorking ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Camera className="h-4 w-4" strokeWidth={1.75} />
              )}
              <span>{isWorking ? 'Scanning' : 'Capture selfie'}</span>
            </button>

            <div className="w-10" aria-hidden="true" />
          </div>
        </div>
      ) : (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            handleFileSelected(e.dataTransfer.files[0]);
          }}
          className={`relative flex aspect-[4/3] w-full flex-col items-center justify-center rounded-lg border border-dashed bg-surface px-6 text-center transition-colors ${
            dragActive ? 'border-ink bg-canvas' : 'border-hairline-strong'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => {
              handleFileSelected(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          {isWorking ? (
            <div className="flex flex-col items-center gap-2.5 text-ink">
              <Loader2 className="h-5 w-5 animate-spin" />
              <span className="text-[13px] font-medium">
                {modelStatus ?? 'Matching photos'}
              </span>
            </div>
          ) : (
            <>
              <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-md border border-hairline bg-canvas text-ink">
                <Upload className="h-4 w-4" strokeWidth={1.75} />
              </div>
              <p className="text-[14px] font-medium text-ink">Upload a clear front-facing photo</p>
              <p className="mt-1 text-[13px] text-ink-subtle">JPEG, PNG, or WebP</p>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="mt-5 inline-flex h-9 items-center rounded-md bg-ink px-4 text-[13px] font-medium text-white transition-opacity hover:opacity-90"
              >
                Choose file
              </button>
            </>
          )}
        </div>
      )}

      {error && (
        <div className="mt-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-status-err">
          {error}
        </div>
      )}

      <p className="mt-4 text-center text-[12px] text-ink-subtle">
        Processed locally in your browser. Your selfie is never uploaded or stored.
      </p>
    </div>
  );
}

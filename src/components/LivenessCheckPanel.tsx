import { Camera } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

interface LivenessCheckPanelProps {
  livenessSessionId: string;
  challengePrompt: string;
  label: string;
  onComplete: (livenessSessionId: string, imageBase64: string) => Promise<void> | void;
  onCancel: () => void;
  onError: (message: string) => void;
}

const CAMERA_CONSTRAINTS: MediaStreamConstraints[] = [
  { video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false },
  { video: { facingMode: 'user' }, audio: false },
  { video: true, audio: false },
];

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function LivenessCheckPanel({
  livenessSessionId,
  challengePrompt,
  label,
  onComplete,
  onCancel,
  onError,
}: LivenessCheckPanelProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [capturing, setCapturing] = useState(false);

  useEffect(() => {
    let active = true;

    async function acquireCameraWithFallback(): Promise<MediaStream> {
      let lastError: unknown = null;
      // Wait briefly so any prior QR scanner stream finishes releasing the camera device.
      await delay(250);
      for (const constraints of CAMERA_CONSTRAINTS) {
        if (!active) break;
        try {
          return await navigator.mediaDevices.getUserMedia(constraints);
        } catch (err) {
          lastError = err;
          await delay(250);
        }
      }
      throw lastError ?? new Error('Unable to start camera.');
    }

    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        onError('Camera access (getUserMedia) is not supported in this browser.');
        return;
      }
      try {
        const stream = await acquireCameraWithFallback();
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraReady(true);
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : 'Unable to open camera.';
        const hint = rawMsg.toLowerCase().includes('video source')
          ? ' Close any other tab or app using your webcam (e.g. QR scanner or another browser window) and retry.'
          : '';
        onError(`Camera error: ${rawMsg}.${hint}`);
      }
    }

    void startCamera();

    return () => {
      active = false;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [onError]);

  async function handleCapture() {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      onError('Camera frame is not ready yet. Wait a moment and retry.');
      return;
    }

    setCapturing(true);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Could not initialize canvas for frame capture.');
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
      const base64 = dataUrl.split(',')[1] ?? '';

      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }

      await onComplete(livenessSessionId, base64);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to capture live camera frame.');
    } finally {
      setCapturing(false);
    }
  }

  return (
    <div className="liveness-wrapper">
      <div className="liveness-header">
        <strong>{label}</strong>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          Cancel
        </button>
      </div>

      <div className="banner banner-info">
        <strong>Live Challenge:</strong> {challengePrompt}
      </div>

      <div className="camera-stage">
        <video
          ref={videoRef}
          className="selfie-video"
          playsInline
          muted
          autoPlay
        />
      </div>

      <p className="muted small">
        Processed transiently in Amazon Rekognition; no photo is stored.
      </p>

      <button
        type="button"
        className="btn btn-primary btn-lg"
        disabled={!cameraReady || capturing}
        onClick={handleCapture}
      >
        <Camera size={18} />
        {capturing ? 'Verifying with Rekognition...' : 'Capture Live Photo & Verify'}
      </button>
    </div>
  );
}

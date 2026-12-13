import { Html5Qrcode } from 'html5-qrcode';
import { Camera, CameraOff, QrCode } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { parseQrPayload } from '../utils/qrParse';

interface QrScannerPanelProps {
  onScanned: (sessionId: string, token: string) => void;
  disabled?: boolean;
}

export function QrScannerPanel({ onScanned, disabled }: QrScannerPanelProps) {
  const regionId = useId().replace(/:/g, '_');
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const [scanning, setScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualInput, setManualInput] = useState('');

  useEffect(() => {
    if (disabled && scannerRef.current) {
      const instance = scannerRef.current;
      scannerRef.current = null;
      setScanning(false);
      instance.stop().then(() => instance.clear()).catch(() => {});
    }
  }, [disabled]);

  useEffect(() => {
    return () => {
      const instance = scannerRef.current;
      if (instance) {
        instance.stop().catch(() => {});
        scannerRef.current = null;
      }
    };
  }, []);

  async function startCamera() {
    setCameraError(null);
    try {
      const scanner = new Html5Qrcode(regionId);
      scannerRef.current = scanner;
      setScanning(true);
      await scanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 230, height: 230 } },
        (decodedText) => {
          const parsed = parseQrPayload(decodedText);
          if (parsed) {
            onScanned(parsed.sessionId, parsed.token);
            void stopCamera();
          } else {
            setCameraError('QR code scanned, but it is not a valid GatePass session QR.');
          }
        },
        () => {}
      );
    } catch (err) {
      setScanning(false);
      setCameraError(
        err instanceof Error ? err.message : 'Unable to start camera. You can paste the QR payload below.'
      );
    }
  }

  async function stopCamera() {
    const instance = scannerRef.current;
    scannerRef.current = null;
    setScanning(false);
    if (instance) {
      try {
        await instance.stop();
        instance.clear();
      } catch {
        // Ignore stop errors if already stopped
      }
    }
  }

  function handleApplyManual() {
    const parsed = parseQrPayload(manualInput);
    if (!parsed) {
      setCameraError('Paste the JSON QR payload {"sessionId":"...","token":"..."} from the teacher screen.');
      return;
    }
    setCameraError(null);
    onScanned(parsed.sessionId, parsed.token);
  }

  return (
    <div className="qr-scanner-panel">
      <div className="scanner-actions">
        {!scanning ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={disabled}
            onClick={startCamera}
          >
            <Camera size={18} />
            Scan Session QR
          </button>
        ) : (
          <button type="button" className="btn btn-secondary" onClick={stopCamera}>
            <CameraOff size={18} />
            Stop Camera
          </button>
        )}
      </div>

      <div id={regionId} className={scanning ? 'qr-video-box active' : 'qr-video-box'} />

      {cameraError && <p className="inline-error">{cameraError}</p>}

      <div className="manual-qr-fallback">
        <label className="field-label" htmlFor={`${regionId}-manual`}>
          <QrCode size={14} /> Or paste QR payload (helpful for desktop demo)
        </label>
        <div className="row-gap">
          <input
            id={`${regionId}-manual`}
            type="text"
            className="input"
            disabled={disabled}
            placeholder='{"sessionId":"...","token":"..."}'
            value={manualInput}
            onChange={(e) => setManualInput(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-secondary"
            disabled={disabled}
            onClick={handleApplyManual}
          >
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}

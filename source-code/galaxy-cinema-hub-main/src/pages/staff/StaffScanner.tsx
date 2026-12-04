import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  CameraOff,
  AlertTriangle,
  QrCode,
  CheckCircle,
  RefreshCw,
  Upload,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import TicketChecker from "@/components/staff/TicketChecker";
import { useAuth } from "@/contexts/AppContext";
import StaffAccessDenied from "@/components/staff/StaffAccessDenied";
import {
  BarcodeDetectorInstance,
  WindowWithBarcodeDetector,
  decodeQrFromImageSource,
  decodeQrFromVideoFrame,
} from "@/lib/qr-decoder";

const StaffScanner: React.FC = () => {
  const { user } = useAuth();

  const hasScannerPermission = useMemo(() => {
    if (!user) return true;
    if (user.role === "admin" || user.base_role === "admin") return true;

    if (user.permissions && Array.isArray(user.permissions)) {
      return (
        user.permissions.includes("tickets.scan") ||
        user.permissions.includes("tickets.approve_entry")
      );
    }
    return false;
  }, [user]);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanIntervalRef = useRef<number | null>(null);
  const detectorRef = useRef<BarcodeDetectorInstance | null>(null);
  const checkingFrameRef = useRef(false);
  const scanTickRef = useRef(0);
  const mountedRef = useRef(true);
  const lastScannedAtRef = useRef<number>(0);
  const lastScannedCodeRef = useRef<string>("");

  const [cameraStarted, setCameraStarted] = useState(false);
  const [cameraError, setCameraError] = useState<string>("");
  const [scannerStatus, setScannerStatus] = useState<string>("");
  const [justDetected, setJustDetected] = useState(false);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const selectedDeviceIdRef = useRef<string>("");
  const [scannedCode, setScannedCode] = useState("");
  const [autoCheckSignal, setAutoCheckSignal] = useState(0);
  const [scannedHistory, setScannedHistory] = useState<string[]>([]);

  const hasBarcodeDetector = useMemo(() => {
    const win = window as WindowWithBarcodeDetector;
    return typeof win.BarcodeDetector === "function";
  }, []);

  const stopScannerLoop = useCallback(() => {
    if (scanIntervalRef.current !== null) {
      window.clearInterval(scanIntervalRef.current);
      scanIntervalRef.current = null;
    }
  }, []);

  const stopCamera = useCallback(() => {
    stopScannerLoop();
    checkingFrameRef.current = false;

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }

    setCameraStarted(false);
    setScannerStatus("");
  }, [stopScannerLoop]);

  const onQrDetected = useCallback((code: string, engine?: string) => {
    const now = Date.now();

    if (now - lastScannedAtRef.current < 1500 && code === lastScannedCodeRef.current) {
      return;
    }

    lastScannedAtRef.current = now;
    lastScannedCodeRef.current = code;

    setCameraError("");
    setScannedCode(code);
    setAutoCheckSignal((prev) => prev + 1);
    setJustDetected(true);
    window.setTimeout(() => {
      if (mountedRef.current) setJustDetected(false);
    }, 900);

    if (engine) {
      setScannerStatus(`Đã nhận diện mã QR bằng ${engine}`);
    }

    setScannedHistory((prev) => {
      const next = [code, ...prev.filter((item) => item !== code)];
      return next.slice(0, 5);
    });
  }, []);

  const startScannerLoop = useCallback(() => {
    stopScannerLoop();
    scanTickRef.current = 0;

    scanIntervalRef.current = window.setInterval(async () => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas) return;
      if (video.readyState < HTMLMediaElement.HAVE_ENOUGH_DATA) return;
      if (video.videoWidth === 0 || video.videoHeight === 0) return;
      if (checkingFrameRef.current) return;

      checkingFrameRef.current = true;
      const currentTick = scanTickRef.current++;

      try {
        const result = await decodeQrFromVideoFrame(
          video,
          canvas,
          detectorRef.current,
          currentTick,
        );
        if (result?.code) {
          onQrDetected(result.code, result.engine);
        }
      } catch {
        // Ignore per-frame decode errors and keep scanning.
      } finally {
        checkingFrameRef.current = false;
      }
    }, 200);
  }, [onQrDetected, stopScannerLoop]);

  const refreshCameraList = useCallback(async () => {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter((d) => d.kind === "videoinput");
      if (mountedRef.current) {
        setCameras(videoInputs);
      }
    } catch {
      // Ignore enumerateDevices errors
    }
  }, []);

  const startCamera = useCallback(
    async (deviceIdOverride?: string) => {
      stopCamera();
      setCameraError("");

      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          "Trình duyệt không hỗ trợ truy cập camera (cần HTTPS hoặc localhost). Hãy dùng nút Quét từ ảnh QR.",
        );
        return;
      }

      const targetDeviceId = deviceIdOverride ?? selectedDeviceIdRef.current;

      try {
        const videoConstraints: MediaTrackConstraints = targetDeviceId
          ? {
              deviceId: { exact: targetDeviceId },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            }
          : {
              facingMode: { ideal: "environment" },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            };

        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: videoConstraints,
            audio: false,
          });
        } catch {
          // Fallback to minimal constraints if ideal resolution / facingMode fails
          stream = await navigator.mediaDevices.getUserMedia({
            video: targetDeviceId ? { deviceId: { exact: targetDeviceId } } : true,
            audio: false,
          });
        }

        if (!mountedRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        // Try enabling continuous autofocus on supported webcams/mobile cameras
        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack && typeof videoTrack.applyConstraints === "function") {
          try {
            const caps =
              typeof videoTrack.getCapabilities === "function"
                ? (videoTrack.getCapabilities() as Record<string, unknown>)
                : {};
            if (Array.isArray(caps.focusMode) && caps.focusMode.includes("continuous")) {
              await videoTrack.applyConstraints({
                advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet],
              });
            }
          } catch {
            // Autofocus constraint not supported on this camera — safe to ignore
          }
        }

        streamRef.current = stream;

        const video = videoRef.current;
        if (!video) return;

        video.srcObject = stream;
        video.setAttribute("playsinline", "true");
        await video.play();

        if (!mountedRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        setCameraStarted(true);
        void refreshCameraList();

        if (hasBarcodeDetector) {
          const win = window as WindowWithBarcodeDetector;
          detectorRef.current = new win.BarcodeDetector!({ formats: ["qr_code"] });
          setScannerStatus("Đang quét tự động (BarcodeDetector + ZXing + jsQR)");
        } else {
          detectorRef.current = null;
          setScannerStatus(
            "Đang quét tự động (ZXing + jsQR đa vùng). Đưa mã QR vào khung cam và giảm nhẹ độ sáng điện thoại nếu bị lóa.",
          );
        }

        startScannerLoop();
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Không thể truy cập camera. Hãy cấp quyền camera và thử lại.";
        setCameraError(message);
        stopCamera();
      }
    },
    [hasBarcodeDetector, refreshCameraList, startScannerLoop, stopCamera],
  );

  const handleSwitchCamera = useCallback(() => {
    if (cameras.length < 2) return;
    const currentIdx = cameras.findIndex((c) => c.deviceId === selectedDeviceIdRef.current);
    const nextCamera = cameras[(currentIdx + 1) % cameras.length];
    if (nextCamera) {
      selectedDeviceIdRef.current = nextCamera.deviceId;
      void startCamera(nextCamera.deviceId);
    }
  }, [cameras, startCamera]);

  const decodeQrFromFile = useCallback(
    async (file: File) => {
      setCameraError("");
      try {
        const bitmap = await createImageBitmap(file);
        const canvas = canvasRef.current;
        if (!canvas) {
          bitmap.close();
          return;
        }

        const result = await decodeQrFromImageSource(bitmap, canvas, detectorRef.current);
        bitmap.close();

        if (result?.code) {
          onQrDetected(result.code, `${result.engine} (ảnh)`);
          return;
        }

        setCameraError(
          "Không đọc được QR từ ảnh. Hãy dùng ảnh rõ nét hơn hoặc cắt sát vùng mã QR.",
        );
      } catch (error) {
        console.error("decodeQrFromFile error:", error);
        setCameraError("Không thể xử lý ảnh QR đã tải lên.");
      }
    },
    [onQrDetected],
  );

  useEffect(() => {
    mountedRef.current = true;
    if (!hasScannerPermission) return;
    void startCamera();

    return () => {
      mountedRef.current = false;
      stopCamera();
    };
  }, [hasScannerPermission, startCamera, stopCamera]);

  if (!hasScannerPermission) {
    return (
      <StaffAccessDenied
        title="Bạn không có quyền Quét Vé"
        requiredPermission="tickets.scan"
        returnPath="/staff/pos"
        returnLabel="Chuyển sang Bán Vé"
      />
    );
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6 px-2 sm:px-0">
      <Card className="overflow-hidden">
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2">
            <QrCode className="w-5 h-5" />
            Quét Vé Bằng Camera
          </CardTitle>
          <div className="flex items-center gap-2">
            {cameras.length > 1 && cameraStarted && (
              <Button variant="outline" size="sm" onClick={handleSwitchCamera}>
                <RefreshCw className="w-4 h-4 mr-1.5" />
                Đổi camera
              </Button>
            )}
            {cameraStarted ? (
              <Button variant="outline" onClick={stopCamera}>
                <CameraOff className="w-4 h-4 mr-2" />
                Tắt camera
              </Button>
            ) : (
              <Button onClick={() => void startCamera()}>
                <Camera className="w-4 h-4 mr-2" />
                Mở camera
              </Button>
            )}
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                void decodeQrFromFile(file);
              }
              e.currentTarget.value = "";
            }}
          />
          <canvas ref={canvasRef} className="hidden" />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="w-4 h-4 mr-2" />
              Quét từ ảnh QR
            </Button>
          </div>

          <div className="relative rounded-xl overflow-hidden border border-border bg-slate-950 aspect-[4/3] flex items-center justify-center">
            <video
              ref={videoRef}
              className={`w-full h-full object-cover ${cameraStarted ? "opacity-100" : "opacity-0"}`}
              muted
              autoPlay
              playsInline
            />

            {!cameraStarted && (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-muted-foreground">
                <Camera className="w-12 h-12 mb-2 opacity-70" />
                <p>Camera chưa hoạt động</p>
              </div>
            )}

            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div
                className={`w-[72%] h-[72%] rounded-xl border-2 transition-colors duration-200 ${
                  justDetected
                    ? "border-green-400 shadow-[0_0_24px_rgba(74,222,128,0.65)]"
                    : "border-primary/80"
                }`}
              />
            </div>
          </div>

          {scannerStatus && !cameraError && (
            <div className="rounded-md border border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300 px-3 py-2 text-sm flex items-start gap-2">
              <QrCode className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{scannerStatus}</span>
            </div>
          )}

          {cameraError && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 text-destructive px-3 py-2 text-sm flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{cameraError}</span>
            </div>
          )}

          {scannedCode && (
            <div className="rounded-md border border-green-600/40 bg-green-500/10 text-green-700 dark:text-green-300 px-3 py-2 text-sm flex items-center gap-2">
              <CheckCircle className="w-4 h-4 shrink-0" />
              <span>Mã vừa quét: {scannedCode}</span>
            </div>
          )}

          {scannedHistory.length > 0 && (
            <div className="rounded-lg border border-border p-3">
              <p className="text-sm font-semibold mb-2">Lịch sử quét gần đây</p>
              <div className="space-y-1 text-sm text-muted-foreground">
                {scannedHistory.map((code) => (
                  <p key={code} className="font-mono">
                    {code}
                  </p>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <TicketChecker
        scannedCode={scannedCode}
        autoCheckSignal={autoCheckSignal}
      />
    </div>
  );
};

export default StaffScanner;

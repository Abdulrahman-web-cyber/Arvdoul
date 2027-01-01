import { logger as __log } from '../../utils/Logger.js';
import { logIgnored } from '../../utils/logIgnored.js';
/**
 * High-performance, robust QR Code scanner that allows a user to scan another
 * user's unique Arvdoul QR code and navigate directly to their real profile.
 * 
 * Features:
 * - Real-time camera viewfinder with laser scan sweep and optical target frame
 * - Hardware acceleration using BarcodeDetector API when available
 * - File upload scanning (upload screenshot or photo of QR code)
 * - Manual Arvdoul Global ID / Username input (works without a camera)
 * - Instant parsing & direct profile navigation
 * 
 * @component
 */

import { memo, useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from 'react-router-dom';
import jsQR from 'jsqr';
import { parseQRPayload, describeQRRejection } from '../../utils/qrPayload.js';
import { X, Camera, Upload, Search, CheckCircle2, AlertCircle, Loader2, ScanLine, RefreshCw, UserCheck } from "lucide-react";
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useAuth } from '../../context/AuthContext';
import { getUserService } from '../../services/userService';
import { getProfileHandle } from '../../utils/shareUtils';
import { pickDisplayName, pickHandle } from '../../services/profileReadModel.js';
import { getSafeAvatarUrl } from '../../utils/avatarUtils';
import { LazyImage } from '../Shared/LazyImage';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';

const ProfileQRScannerModal = memo(({
  isOpen,
  onClose,
  theme = 'light',
}) => {
  const navigate = useNavigate();
  const { user: currentUser } = useAuth();
  const viewerId = currentUser?.uid || null;
  const isDark = theme === 'dark' || theme === 'midnight';

  const [scanHint, setScanHint] = useState('');
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const animFrameRef = useRef(null);
  const fileInputRef = useRef(null);
  const cameraRequestRef = useRef(0);
  const scanGenerationRef = useRef(0);
  const processingRef = useRef(false);
  const closeTimerRef = useRef(null);

  const [activeMode, setActiveMode] = useState('camera'); // 'camera', 'upload', 'manual'
  const [cameraAllowed, setCameraAllowed] = useState(null);
  const [cameraError, setCameraError] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [manualInput, setManualInput] = useState('');
  const [scannedResult, setScannedResult] = useState(null);
  const [lookupError, setLookupError] = useState(null);

  // Stop camera helper
  const stopCamera = useCallback(() => {
    // Invalidate an in-flight getUserMedia / BarcodeDetector await. Without
    // this, a scan frame that resolves after close reschedules itself forever,
    // and a permission prompt that resolves late leaves the camera on.
    cameraRequestRef.current += 1;
    scanGenerationRef.current += 1;
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  const { dialogRef, handleKeyDown } = useDialogA11y({
    open: isOpen,
    onClose: () => { stopCamera(); onClose?.(); },
  });

  // Parse QR string into target user identifier

  // Handle successful detection
  const handleDetected = useCallback(async (targetIdOrUsername) => {
    if (processingRef.current || !targetIdOrUsername) return;
    processingRef.current = true;
    setIsProcessing(true);
    setScanHint('');
    setLookupError(null);
    setScannedResult(null);
    stopCamera();

    const loadingToastId = toast.loading('Looking up Arvdoul citizen...');

    try {
      const userService = getUserService();
      let targetProfile = null;

      // Resolve the address server-side first: a QR payload is not proof that
      // the profile is visible, and a client-side lookup must not be the only
      // block/privacy check.
      const resolved = await userService.resolveQrIdentity(targetIdOrUsername);
      if (!resolved?.available) {
        const reason = String(resolved?.reason || 'unavailable');
        const messages = {
          private: 'This profile is private. Follow the citizen to view their profile.',
          blocked: 'This profile is unavailable.',
          unavailable: 'This profile is unavailable.',
          invalid: 'That QR code does not contain a valid Arvdoul identity.',
        };
        const message = messages[reason] || 'This profile is unavailable.';
        toast.error(message, { id: loadingToastId });
        setLookupError(message);
        return;
      }
      targetProfile = await userService.getUserProfile(resolved.id, viewerId).catch(() => null);
      if (!targetProfile) {
        targetProfile = await userService.getUserByUsername(resolved.username || targetIdOrUsername, viewerId).catch(() => null);
      }

      if (!targetProfile) {
        toast.error('No profile found for that QR code or handle', { id: loadingToastId });
        setLookupError(`No citizen found matching "${targetIdOrUsername}". Check the handle or code and try again.`);
        return;
      }

      if (targetProfile.isBlocked || targetProfile.isBlockedBy || targetProfile.isBlocking) {
        toast.error('This profile is unavailable', { id: loadingToastId });
        setLookupError('This profile cannot be opened due to privacy or block settings.');
        return;
      }

      const finalId = targetProfile.id || targetProfile.uid || targetIdOrUsername;
      const resolvedUsername = pickHandle([targetProfile.username, targetProfile.handle]) || '';
      const resolvedName = pickDisplayName([targetProfile.displayName, targetProfile.name], { fallback: resolvedUsername || 'A member' });
      const avatar = getSafeAvatarUrl(targetProfile.photoURL, resolvedName, finalId);
      const navHandle = getProfileHandle(targetProfile) || finalId;

      toast.success(`Found ${resolvedName}`, { id: loadingToastId });
      setScannedResult({
        id: finalId,
        username: resolvedUsername,
        displayName: resolvedName,
        photoURL: avatar,
      });

      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        onClose();
        navigate(`/profile/${encodeURIComponent(navHandle)}`);
      }, 750);
    } catch (e) {
      toast.error('Could not verify profile right now. Please try again.', { id: loadingToastId });
      setLookupError('Unable to reach Arvdoul directory. Check your connection and try again.');
    } finally {
      processingRef.current = false;
      setIsProcessing(false);
    }
  }, [viewerId, navigate, onClose, stopCamera]);

  // Real-time camera scanner loop
  const startScanningLoop = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    const generation = ++scanGenerationRef.current;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let hasBarcodeDetector = typeof window !== 'undefined' && 'BarcodeDetector' in window;
    let detector = null;

    if (hasBarcodeDetector) {
      try {
        detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch (e) {
        detector = null;
      }
    }

    const scanFrame = async () => {
      if (generation !== scanGenerationRef.current) return;
      if (!video || video.readyState < 2 || processingRef.current) {
        animFrameRef.current = requestAnimationFrame(scanFrame);
        return;
      }

      try {
        const vw = video.videoWidth || 300;
        const vh = video.videoHeight || 300;
        const maxDim = 640;
        const scale = Math.min(1, maxDim / Math.max(vw, vh));
        canvas.width = Math.max(1, Math.round(vw * scale));
        canvas.height = Math.max(1, Math.round(vh * scale));
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        if (detector) {
          const barcodes = await detector.detect(canvas);
          if (generation !== scanGenerationRef.current) return;
          if (barcodes && barcodes.length > 0) {
            const result = parseQRPayload(barcodes[0].rawValue);
            if (result.ok) {
              handleDetected(result.target);
              return;
            }
            setScanHint(describeQRRejection(result.reason));
          }
        }

        // Universal cross-browser fallback via jsQR (Safari, Firefox, WebViews)
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const qrResult = jsQR(imageData.data, imageData.width, imageData.height, {
          inversionAttempts: 'dontInvert',
        });
        if (qrResult?.data) {
          const result = parseQRPayload(qrResult.data);
          if (result.ok) {
            handleDetected(result.target);
            return;
          }
          // A code we cannot use is not a reason to stop looking: keep the loop
          // alive and tell the viewer why nothing happened.
          setScanHint(describeQRRejection(result.reason));
        }
      } catch (error) { logIgnored('src/components/profile/ProfileQRScannerModal.jsx:190')(error);
        // Frame scan drop
      }

      if (generation === scanGenerationRef.current) {
        animFrameRef.current = requestAnimationFrame(scanFrame);
      }
    };

    animFrameRef.current = requestAnimationFrame(scanFrame);
  }, [handleDetected]);

  // Start camera stream
  const startCamera = useCallback(async () => {
    stopCamera();
    const requestId = cameraRequestRef.current;
    setCameraError(null);
    setCameraAllowed(null);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Camera access is not supported on this device');
      setCameraAllowed(false);
      setActiveMode('manual');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'environment',
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      });

      if (requestId !== cameraRequestRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play().catch(logIgnored('src/components/profile/ProfileQRScannerModal.jsx:242'));
      }
      setCameraAllowed(true);
      startScanningLoop();
    } catch (err) {
      if (requestId !== cameraRequestRef.current) return;
      __log.warn('Camera request failed:', err);
      setCameraAllowed(false);
      setCameraError(
        err.name === 'NotAllowedError'
          ? 'Camera permission was denied. You can upload a QR image or enter a username below.'
          : 'Unable to start camera. Please upload an image or type the username.'
      );
    }
  }, [startScanningLoop, stopCamera]);

  useEffect(() => () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (isOpen && activeMode === 'camera') {
      startCamera();
    } else {
      stopCamera();
    }

    return () => {
      stopCamera();
    };
  }, [isOpen, activeMode, startCamera, stopCamera]);

  // File Upload scan handler
  const handleFileUpload = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setIsProcessing(true);
    const toastId = toast.loading('Reading QR code from image...');

    try {
      const img = new Image();
      const objectUrl = URL.createObjectURL(file);
      let canvas;
      try {
        img.src = objectUrl;
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = reject;
        });

        const natW = img.naturalWidth || img.width;
        const natH = img.naturalHeight || img.height;
        const maxDim = 1024;
        const scale = Math.min(1, maxDim / Math.max(natW, natH));
        canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(natW * scale));
        canvas.height = Math.max(1, Math.round(natH * scale));
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
        try {
          const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
          const barcodes = await detector.detect(canvas);
          if (barcodes && barcodes.length > 0) {
            const result = parseQRPayload(barcodes[0].rawValue);
            if (result.ok) {
              toast.dismiss(toastId);
              handleDetected(result.target);
              return;
            }
            toast.error(describeQRRejection(result.reason), { id: toastId });
          }
        } catch (e) {
          __log.warn('QR payload parse failed', e?.message);
        }
      }

      // Cross-browser jsQR decoding for uploaded images/screenshots
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const qrResult = jsQR(imageData.data, imageData.width, imageData.height, {
        inversionAttempts: 'attemptBoth',
      });
      if (qrResult?.data) {
        const result = parseQRPayload(qrResult.data);
        if (result.ok) {
          toast.dismiss(toastId);
          handleDetected(result.target);
          return;
        }
        toast.error(describeQRRejection(result.reason), { id: toastId });
        return;
      }

      // If no QR code could be decoded, prompt manual entry
      toast.dismiss(toastId);
      toast.info('Could not automatically parse QR code. Please enter the username or ID below.');
      setActiveMode('manual');
    } catch {
      toast.error('Failed to process image file', { id: toastId });
    } finally {
      setIsProcessing(false);
      if (event.target) event.target.value = '';
    }
  };

  // Manual lookup handler
  const handleManualSubmit = (e) => {
    e?.preventDefault();
    if (!manualInput.trim()) {
      toast.error('Please enter a username or Arvdoul ID');
      return;
    }
    const result = parseQRPayload(manualInput.trim());
    if (result.ok) {
      handleDetected(result.target);
    } else {
      toast.error(describeQRRejection(result.reason));
    }
  };

  if (!isOpen) return null;

  const modal = (
    <div
      className="fixed inset-0 z-[1200] flex items-center justify-center p-4 pt-16 pb-20 sm:py-8 arv-media-overlay animate-fade-in"
      onClick={() => {
        stopCamera();
        onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="qr-scanner-title"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        onClick={(e) => e.stopPropagation()}
        className={cn(
          "relative w-full max-w-sm rounded-3xl p-5 sm:p-6 border shadow-2xl transition-all max-h-[calc(100dvh-11.5rem)] sm:max-h-[85dvh] overflow-y-auto",
          isDark
            ? "bg-arv-surface-inset border-white/[0.14] text-onmedia shadow-[0_20px_50px_rgba(3,7,27,0.75)]"
            : "bg-white border-arv-line text-arv-ink shadow-[0_16px_50px_rgba(0,0,0,0.12)]"
        )}
      >
        {/* Close Button */}
        <button
          type="button"
          onClick={() => {
            stopCamera();
            onClose();
          }}
          className="absolute top-3 right-3 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 transition-colors text-arv-ink-muted hover:text-arv-ink-secondary dark:hover:text-onmedia z-10 cursor-pointer"
          aria-label="Close"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Modal Header */}
        <div className="text-center mb-4">
          <div className="w-12 h-12 mx-auto mb-2 rounded-2xl bg-arvdoul-gradient flex items-center justify-center text-onmedia shadow-sm">
            <ScanLine className="w-6 h-6" />
          </div>
          <h3 id="qr-scanner-title" className="text-lg font-bold">Scan Profile QR Code</h3>
          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-0.5">
            Scan another user's Arvdoul code to instantly open their profile
          </p>
        </div>

        {/* Mode Selector Switch */}
        <div className="flex p-1 rounded-2xl bg-arv-surface-inset dark:bg-white/5 border border-arv-line dark:border-white/10 mb-4">
          <button
            type="button"
            onClick={() => setActiveMode('camera')}
            className={cn(
              "flex-1 min-h-[40px] py-1.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer",
              activeMode === 'camera'
                ? "bg-white dark:bg-arv-surface-raised text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] shadow-sm"
                : "text-arv-ink-secondary hover:text-arv-ink dark:hover:text-onmedia"
            )}
          >
            <Camera className="w-3.5 h-3.5" />
            <span>Camera</span>
          </button>

          <button
            type="button"
            onClick={() => {
              stopCamera();
              setActiveMode('upload');
              fileInputRef.current?.click();
            }}
            className={cn(
              "flex-1 py-1.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all",
              activeMode === 'upload'
                ? "bg-white dark:bg-arv-surface-raised text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] shadow-sm"
                : "text-arv-ink-secondary hover:text-arv-ink dark:hover:text-onmedia"
            )}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>Upload</span>
          </button>

          <button
            type="button"
            onClick={() => {
              stopCamera();
              setActiveMode('manual');
            }}
            className={cn(
              "flex-1 py-1.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all",
              activeMode === 'manual'
                ? "bg-white dark:bg-arv-surface-raised text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] shadow-sm"
                : "text-arv-ink-secondary hover:text-arv-ink dark:hover:text-onmedia"
            )}
          >
            <Search className="w-3.5 h-3.5" />
            <span>Username</span>
          </button>
        </div>

        {/* Hidden File Input for Image Upload */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleFileUpload}
        />

        {/* Hidden processing Canvas */}
        <canvas ref={canvasRef} className="hidden" />

        {/* 1. Camera Viewfinder */}
        {activeMode === 'camera' && (
          <div className="relative w-full aspect-square rounded-2xl overflow-hidden bg-black mb-4 border border-[color-mix(in_srgb,var(--arv-brand-violet)_20%,transparent)] shadow-inner flex items-center justify-center">
            {cameraAllowed ? (
              <>
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-cover"
                />

                {/* Optical Reticle Frame */}
                <div className="absolute inset-8 pointer-events-none">
                  {/* Corners */}
                  <div className="absolute top-0 left-0 w-8 h-8 border-t-4 border-l-4 border-[var(--arv-brand-violet)] rounded-tl-xl" />
                  <div className="absolute top-0 right-0 w-8 h-8 border-t-4 border-r-4 border-[var(--arv-brand-violet)] rounded-tr-xl" />
                  <div className="absolute bottom-0 left-0 w-8 h-8 border-b-4 border-l-4 border-[var(--arv-brand-violet)] rounded-bl-xl" />
                  <div className="absolute bottom-0 right-0 w-8 h-8 border-b-4 border-r-4 border-[var(--arv-brand-violet)] rounded-br-xl" />

                  {/* Animated Optical Reticle Sweep */}
                  <div className="absolute inset-x-0 h-0.5 bg-gradient-to-r from-transparent via-[var(--arv-info)] to-transparent animate-[bounce_2.5s_ease-in-out_infinite]" />
                </div>

                <div className="absolute bottom-2 inset-x-0 text-center pointer-events-none">
                  <span className="px-2.5 py-1 rounded-full bg-black/60 backdrop-blur text-[10px] font-medium text-[color-mix(in_srgb,var(--arv-text-on-media)_90%,transparent)]">
                    Align QR code within the frame
                  </span>
                </div>
              </>
            ) : cameraError ? (
              <div className="p-5 text-center space-y-3">
                <AlertCircle className="w-8 h-8 text-[var(--arv-warning)] mx-auto" />
                <p className="text-xs text-arv-ink-muted leading-relaxed">
                  {cameraError}
                </p>
                <div className="flex gap-2 justify-center">
                  <button
                    type="button"
                    onClick={startCamera}
                    className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-[var(--arv-brand-violet)] text-onmedia flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry Camera</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveMode('manual')}
                    className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-white/10 text-onmedia"
                  >
                    Type Username
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2 text-arv-ink-muted">
                <Loader2 className="w-8 h-8 animate-spin text-[var(--arv-brand-violet)]" />
                <span className="text-xs">Requesting camera access...</span>
              </div>
            )}
          </div>
        )}

        {/* 2. Upload Mode View */}
        {activeMode === 'upload' && (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full aspect-square rounded-2xl border-2 border-dashed border-[color-mix(in_srgb,var(--arv-brand-violet)_30%,transparent)] hover:border-[var(--arv-brand-violet)] p-6 flex flex-col items-center justify-center text-center cursor-pointer transition-colors bg-[color-mix(in_srgb,var(--arv-surface-selected)_5%,transparent)] mb-4 group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <div className="w-14 h-14 rounded-2xl bg-[color-mix(in_srgb,var(--arv-brand-violet)_10%,transparent)] text-[var(--arv-brand-violet)] flex items-center justify-center mb-3 group-hover:scale-110 transition-transform">
              <Upload className="w-7 h-7" />
            </div>
            <span className="text-xs font-bold text-arv-ink dark:text-arv-ink">
              Select QR Code Image
            </span>
            <span className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary mt-1 max-w-[200px]">
              Tap to browse photos or screenshots of an Arvdoul QR code
            </span>
          </button>
        )}

        {/* 3. Manual Input Mode */}
        {activeMode === 'manual' && (
          <form onSubmit={handleManualSubmit} className="space-y-4 mb-4">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink-secondary">
                Enter Arvdoul Username or Global ID
              </label>
              <div className="relative">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-arv-ink-muted" />
                <input aria-label="e.g., alex_creator or ARV-123"
                  type="text"
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value)}
                  placeholder="e.g., alex_creator or ARV-123"
                  className={cn(
                    "w-full pl-10 pr-3 py-2.5 rounded-2xl text-xs sm:text-sm font-medium border outline-none",
                    isDark
                      ? "bg-white/5 border-white/10 focus:border-[var(--arv-brand-violet)] text-onmedia placeholder:text-arv-ink-muted"
                      : "bg-arv-canvas-elevated border-arv-line focus:border-[var(--arv-brand-violet)] text-arv-ink placeholder:text-arv-ink-muted"
                  )}
                  autoFocus
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isProcessing || !manualInput.trim()}
              style={{ background: BRAND_GRADIENT }}
              className="w-full py-2.5 rounded-2xl text-xs font-bold text-onmedia shadow-md shadow-arvdoul-purple/25 hover:opacity-95 transition-all flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              <UserCheck className="w-4 h-4" />
              <span>Find & Open Profile</span>
            </button>
          </form>
        )}

        {/* Lookup Error Banner */}
        {scanHint && !scannedResult && !lookupError && (
          <div className="mx-4 mb-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] px-3 py-2 text-xs text-[var(--arv-warning)]" role="status" aria-live="polite">
            {scanHint}
          </div>
        )}
        {lookupError && !scannedResult && (
          <div className="p-3 rounded-2xl bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] flex items-start justify-between gap-2.5 animate-fade-in mb-3">
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 text-[var(--arv-error)] shrink-0 mt-0.5" />
              <p className="text-xs text-[var(--arv-error)] dark:text-[var(--arv-error)] leading-snug">
                {lookupError}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setLookupError(null);
                if (activeMode === 'camera') startCamera();
              }}
              className="shrink-0 px-2.5 py-1 rounded-xl bg-[color-mix(in_srgb,var(--arv-error)_15%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_25%,transparent)] text-[11px] font-bold text-[var(--arv-error)] dark:text-[var(--arv-error)] cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}

        {/* Scanned Result Banner */}
        {scannedResult && (
          <div className="p-3 rounded-2xl bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-success)_30%,transparent)] flex items-center gap-3 animate-fade-in mb-3">
            {scannedResult.photoURL ? (
              <LazyImage src={scannedResult.photoURL} alt="" className="w-9 h-9 rounded-full object-cover shrink-0 ring-2 ring-[color-mix(in_srgb,var(--arv-success)_40%,transparent)]" />
            ) : (
              <CheckCircle2 className="w-5 h-5 text-[var(--arv-success)] shrink-0" />
            )}
            <div className="truncate min-w-0">
              <div className="text-xs font-bold text-[var(--arv-success)] dark:text-[var(--arv-success)] truncate">
                Found {scannedResult.displayName}
              </div>
              <div className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
                {scannedResult.username ? `Opening @${scannedResult.username}...` : 'Opening profile...'}
              </div>
            </div>
          </div>
        )}

        {/* Footer info */}
        <div className="text-center">
          <span className="text-[10px] text-arv-ink-muted">
            Powered by Arvdoul Global Universal Identity Matrix
          </span>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal;
});

ProfileQRScannerModal.displayName = 'ProfileQRScannerModal';

export default ProfileQRScannerModal;

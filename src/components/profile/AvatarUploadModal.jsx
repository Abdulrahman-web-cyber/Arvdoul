/**
 * Features:
 * - react-easy-crop 1:1 circular crop
 * - Interactive zoom slider (1x - 3x)
 * - Canvas compression (512x512 WebP)
 * - Reset to default avatar option
 * - Accessible keyboard & modal dialog UX
 */
import { logger as __log } from '../../utils/Logger.js';

import { memo, useState, useCallback, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import Cropper from 'react-easy-crop';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Upload, ZoomIn, ZoomOut, Check, Trash2, Camera, RefreshCw } from 'lucide-react';
import { cn } from '../../lib/utils';
import { getCroppedImg } from '../../utils/cropImage';
import { toast } from 'sonner';
import { LazyImage } from '../../components/Shared/LazyImage';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { isSupportedImageFile, normalizeImageFile } from '../../utils/imageUploadUtils.js';

const AvatarUploadModal = memo(({
  isOpen,
  onClose,
  onUpload,
  onRemoveAvatar,
  currentAvatarUrl,
  theme = 'light',
}) => {
  const isDark = theme === 'dark';
  const fileInputRef = useRef(null);

  const [imageSrc, setImageSrc] = useState(null);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);

  const onCropComplete = useCallback((croppedArea, croppedAreaPixels) => {
    setCroppedAreaPixels(croppedAreaPixels);
  }, []);

  const handleClose = useCallback(() => {
    setImageSrc(null);
    setZoom(1);
    setCrop({ x: 0, y: 0 });
    setCroppedAreaPixels(null);
    setIsProcessing(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    onClose?.();
  }, [onClose]);

  const [isDragging, setIsDragging] = useState(false);

  const processSelectedFile = useCallback((rawFile) => {
    if (!rawFile) return;

    if (!isSupportedImageFile(rawFile)) {
      toast.error('Please select a supported image file (JPEG, PNG, WebP, GIF, or HEIC)');
      return;
    }

    const file = normalizeImageFile(rawFile);
    if (file.size > 10 * 1024 * 1024) {
      toast.error('Image size must be under 10MB');
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => {
      toast.error('Could not read the selected image file. Please try another photo.');
    };
    reader.onload = () => {
      setImageSrc(reader.result);
      setZoom(1);
      setCrop({ x: 0, y: 0 });
    };
    reader.readAsDataURL(file);
  }, []);

  const handleFileSelect = useCallback((e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    processSelectedFile(file);
    e.target.value = '';
  }, [processSelectedFile]);

  const handleSaveCrop = useCallback(async () => {
    if (!imageSrc || !croppedAreaPixels) return;

    setIsProcessing(true);
    try {
      const croppedFile = await getCroppedImg(imageSrc, croppedAreaPixels, 0, 512);
      await onUpload(croppedFile);
      handleClose();
    } catch (err) {
      __log.error('Error cropping/uploading image:', err);
      if (!err?._toastShown) {
        toast.error(err?.message || 'Failed to upload avatar. Please try again.');
      }
    } finally {
      setIsProcessing(false);
    }
  }, [imageSrc, croppedAreaPixels, onUpload, handleClose]);

  const handleRemove = useCallback(async () => {
    if (!onRemoveAvatar) return;
    setIsProcessing(true);
    try {
      await onRemoveAvatar();
      handleClose();
    } catch (err) {
      if (!err?._toastShown) {
        toast.error(err?.message || 'Failed to remove avatar');
      }
    } finally {
      setIsProcessing(false);
    }
  }, [onRemoveAvatar, handleClose]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !isProcessing) handleClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isProcessing, handleClose]);

  if (!isOpen) return null;

  const modal = (
    <AnimatePresence>
      <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 pt-20 pb-24 sm:p-4">
        {/* Backdrop */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => !isProcessing && handleClose()}
          className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        />

        {/* Modal Window */}
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Profile Photo"
          initial={{ opacity: 0, scale: 0.95, y: 20 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 20 }}
          transition={{ type: 'spring', damping: 25, stiffness: 350 }}
          className={cn(
            'relative w-full max-w-md rounded-3xl p-6 z-10 overflow-hidden backdrop-blur-2xl',
            isDark
              ? 'bg-[#03071B]/88 border border-white/[0.10] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_20px_44px_-18px_rgba(0,0,0,0.62)]'
              : 'bg-white/90 border border-slate-200/80 text-slate-900 shadow-2xl'
          )}
        >
          {/* Header */}
          <div className="flex items-center justify-between pb-4 border-b border-slate-200/60 dark:border-white/10">
            <div>
              <h3 className="text-lg font-bold">Profile Photo</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Crop &amp; position your avatar (1:1 circular)
              </p>
            </div>
            <button
              type="button"
              onClick={handleClose}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-white/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              aria-label="Close modal"
            >
              <X className="w-5 h-5 text-slate-500 dark:text-slate-400" />
            </button>
          </div>

          {/* Body */}
          <div className="py-4 space-y-4">
            {imageSrc ? (
              /* Cropper View */
              <div className="space-y-4">
                <div className="relative w-full h-72 rounded-2xl overflow-hidden bg-black/90 shadow-inner">
                  <Cropper
                    image={imageSrc}
                    crop={crop}
                    zoom={zoom}
                    aspect={1}
                    cropShape="round"
                    showGrid={false}
                    onCropChange={setCrop}
                    onCropComplete={onCropComplete}
                    onZoomChange={setZoom}
                  />
                </div>

                {/* Zoom Controls */}
                <div className="flex items-center gap-3 px-2">
                  <ZoomOut className="w-4 h-4 text-slate-400 shrink-0" />
                  <input
                    type="range"
                    min={1}
                    max={3}
                    step={0.05}
                    value={zoom}
                    onChange={(e) => setZoom(Number(e.target.value))}
                    className="w-full accent-purple-600 h-1.5 bg-slate-200 dark:bg-white/10 rounded-lg cursor-pointer"
                    aria-label="Zoom avatar"
                  />
                  <ZoomIn className="w-4 h-4 text-slate-400 shrink-0" />
                </div>

                {/* Actions */}
                <div className="flex items-center justify-between gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-4 py-2.5 min-h-[44px] rounded-full text-xs font-semibold bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/20 transition-colors flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Choose Different</span>
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleClose}
                      className="px-4 py-2.5 min-h-[44px] rounded-full text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveCrop}
                      disabled={isProcessing}
                      style={{ background: BRAND_GRADIENT }}
                      className="px-5 py-2.5 min-h-[44px] rounded-full text-xs font-semibold text-white hover:opacity-90 shadow-md transition-opacity flex items-center gap-1.5 disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      {isProcessing ? (
                        <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5" />
                      )}
                      <span>Apply Photo</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              /* Initial Selection View */
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  const dropped = e.dataTransfer?.files?.[0];
                  if (dropped) processSelectedFile(dropped);
                }}
                className={cn(
                  'space-y-4 text-center py-3 px-3 rounded-2xl border-2 border-dashed transition-colors',
                  isDragging
                    ? 'border-arvdoul-purple bg-arvdoul-purple/10'
                    : 'border-transparent'
                )}
              >
                <div className="relative w-32 h-32 mx-auto rounded-full overflow-hidden p-1 shadow-xl" style={{ background: BRAND_GRADIENT }}>
                  <div className="w-full h-full rounded-full overflow-hidden bg-slate-100 dark:bg-slate-800 flex items-center justify-center">
                    {currentAvatarUrl ? (
                      <LazyImage
                        src={currentAvatarUrl}
                        alt="Current Avatar"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Camera className="w-10 h-10 text-slate-400" />
                    )}
                  </div>
                </div>

                <div className="space-y-1">
                  <p className="text-sm font-semibold">Upload or drop a high-resolution photo</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Supports JPG, PNG, WebP, HEIC up to 10MB
                  </p>
                </div>

                <div className="flex flex-col gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    style={{ background: BRAND_GRADIENT }}
                    className="w-full py-3 min-h-[44px] px-4 rounded-2xl font-semibold text-sm text-white hover:opacity-95 shadow-lg shadow-arvdoul-purple/25 transition-all flex items-center justify-center gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  >
                    <Upload className="w-4 h-4" />
                    <span>Select from Device</span>
                  </button>

                  {currentAvatarUrl && onRemoveAvatar && (
                    <button
                      type="button"
                      onClick={handleRemove}
                      disabled={isProcessing}
                      className="w-full py-2.5 min-h-[44px] px-4 rounded-2xl text-xs font-semibold text-rose-500 hover:bg-rose-500/10 transition-colors flex items-center justify-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Revert to Default Avatar</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleFileSelect}
              className="hidden"
            />
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );

  return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal;
});

AvatarUploadModal.displayName = 'AvatarUploadModal';
export default AvatarUploadModal;

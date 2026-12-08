/**
 * Generates an actual, scannable unique high-resolution QR code for the user's
 * Arvdoul profile using `qrcode`. Supports instant PNG download, copy link,
 * and native device sharing.
 * 
 * @component
 */
import { logger as __log } from '../../utils/Logger.js';

import { memo, useState, useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { X, Copy, Check, Share2, Download, QrCode, Sparkles, Loader2, ScanLine, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { getSafeAvatarUrl } from '../../utils/avatarUtils';
import { generateQrDataUrl } from '../../utils/qrCodeGenerator';
import { getProfileUrl, getGlobalIdentityCode, shareProfile, copyToClipboard } from '../../utils/shareUtils';
import { pickDisplayName, pickHandle } from '../../services/profileReadModel.js';
import ProfileQRScannerModal from './ProfileQRScannerModal';
import { LazyImage } from '../../components/Shared/LazyImage';

const ProfileQRCodeModal = memo(({
  isOpen,
  onClose,
  profile,
  theme = 'light',
}) => {
  const [copied, setCopied] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrLoading, setQrLoading] = useState(true);
  const [showScanner, setShowScanner] = useState(false);

  const isDark = theme === 'dark';
  const username = pickHandle([profile?.username, profile?.handle]) || '';
  const displayName = pickDisplayName([profile?.displayName, profile?.name], { fallback: '—' });
  const avatarUrl = getSafeAvatarUrl(profile?.photoURL, displayName, profile?.id || profile?.uid);

  // Deterministic global identity code from canonical helper
  const globalUniqueCode = useMemo(() => {
    return getGlobalIdentityCode(profile) || `ARV-${String(profile?.id || profile?.uid || 'USER')}`;
  }, [profile]);

  // Canonical globally-unique URL format via shareUtils
  const profileUrl = useMemo(() => {
    return getProfileUrl(profile);
  }, [profile]);

  // Generate unique scannable QR code
  useEffect(() => {
    let isMounted = true;
    if (!isOpen || !profileUrl) return;

    setQrLoading(true);
    generateQrDataUrl(profileUrl, {
      width: 440,
      margin: 4,
      errorCorrectionLevel: 'H',
      color: {
        dark: '#070b14',
        light: '#ffffff'
      }
    })
      .then((url) => {
        if (isMounted) {
          setQrDataUrl(url);
          setQrLoading(false);
        }
      })
      .catch((err) => {
        __log.error('QR generation error:', err);
        if (isMounted) setQrLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [isOpen, profileUrl]);

  useEffect(() => {
    if (!isOpen || showScanner) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, showScanner, onClose]);

  if (!isOpen) return null;

  const handleCopy = async () => {
    try {
      await copyToClipboard(profileUrl);
      setCopied(true);
      toast.success('Profile URL copied to clipboard!');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Failed to copy URL');
    }
  };

  const handleCopyIdentityCode = async () => {
    try {
      await copyToClipboard(globalUniqueCode);
      setCopiedId(true);
      toast.success('Global ID copied to clipboard!');
      setTimeout(() => setCopiedId(false), 2000);
    } catch {
      toast.error('Failed to copy Global ID');
    }
  };

  const handleDownload = () => {
    if (!qrDataUrl) {
      toast.error('Generating QR code, please wait...');
      return;
    }
    const safeLabel = (username || globalUniqueCode || 'arvdoul-profile').replace(/[^a-zA-Z0-9_-]/g, '_');
    const link = document.createElement('a');
    link.download = `${safeLabel}-arvdoul-qrcode.png`;
    link.href = qrDataUrl;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    toast.success('QR code saved to your device!');
  };

  const handleShare = async () => {
    try {
      const res = await shareProfile(profile, {
        title: `${displayName} on Arvdoul`,
        text: `Connect with ${displayName} on Arvdoul! (${globalUniqueCode})`,
      });
      if (res.copied) {
        setCopied(true);
        toast.success('Profile URL copied to clipboard!');
        setTimeout(() => setCopied(false), 2000);
      }
    } catch (err) {
      handleCopy();
    }
  };

  const modalOverlay = (
    <div
      className="fixed inset-0 z-[1200] flex items-center justify-center p-4 pt-16 pb-20 sm:py-8 bg-black/75 backdrop-blur-md animate-fade-in"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Universal Profile QR"
        onClick={(e) => e.stopPropagation()}
        className={cn(
          "relative w-full max-w-sm rounded-3xl p-5 sm:p-6 border shadow-2xl transition-all max-h-[calc(100dvh-11.5rem)] sm:max-h-[85dvh] overflow-y-auto",
          isDark
            ? "bg-[#0B1230] border-white/[0.14] text-white shadow-[0_20px_50px_rgba(3,7,27,0.75)]"
            : "bg-white border-slate-200 text-slate-900 shadow-[0_16px_50px_rgba(0,0,0,0.12)]"
        )}
      >
        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          className="absolute top-3 right-3 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-white/10 transition-colors text-slate-400 hover:text-slate-600 dark:hover:text-white z-10 cursor-pointer"
          aria-label="Close"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Modal Title */}
        <div className="text-center mb-4">
          <div className="w-12 h-12 mx-auto mb-2.5 rounded-2xl bg-arvdoul-gradient flex items-center justify-center text-white shadow-lg shadow-purple-500/25">
            <QrCode className="w-6 h-6" />
          </div>
          <h3 className="text-lg font-bold">Universal Profile QR</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Scannable link to your profile
          </p>
        </div>

        {/* High-Resolution QR Card */}
        <div className="p-4 sm:p-5 rounded-2xl bg-white text-slate-900 shadow-lg flex flex-col items-center justify-center border border-slate-200 mb-4 relative overflow-hidden group">
          {/* Subtle Top Gradient Accent */}
          <div className="absolute top-0 inset-x-0 h-1.5"
            style={{ background: BRAND_GRADIENT }} />

          {/* User Identity Header */}
          <div className="flex items-center gap-2.5 mb-3 pt-1">
            <div className="w-10 h-10 rounded-full overflow-hidden ring-2 ring-purple-500/30 shrink-0 bg-slate-100">
              <LazyImage src={avatarUrl} alt="" className="w-full h-full object-cover" />
            </div>
            <div className="text-left">
              <div className="text-xs font-bold text-slate-900 flex items-center gap-1">
                <span>{displayName}</span>
                {profile?.isVerified && (
                  <Sparkles className="w-3 h-3 text-purple-600 fill-purple-600" />
                )}
              </div>
              <div className="text-[11px] font-medium text-slate-500">
                {username ? `@${username}` : globalUniqueCode}
              </div>
            </div>
          </div>

          {/* Actual Scannable QR Matrix */}
          <div className="relative w-44 h-44 sm:w-48 sm:h-48 rounded-xl p-1 bg-white flex items-center justify-center shadow-inner">
            {qrLoading ? (
              <div className="flex flex-col items-center justify-center gap-2 text-slate-400">
                <Loader2 className="w-8 h-8 animate-spin text-purple-600" />
                <span className="text-[11px] font-medium">Generating QR...</span>
              </div>
            ) : qrDataUrl ? (
              <div className="relative w-full h-full flex items-center justify-center">
                <LazyImage
                  src={qrDataUrl}
                  alt={`QR Code for ${displayName}`}
                  className="w-full h-full object-contain rounded-lg"
                />
                {/* Embedded Center Logo Badge (~16% width, well inside 30% Level-H recovery) */}
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="w-8 h-8 rounded-full bg-white p-0.5 shadow-md flex items-center justify-center">
                    <div className="w-full h-full rounded-full overflow-hidden p-[1.5px]" style={{ background: BRAND_GRADIENT }}>
                      <LazyImage src={avatarUrl} alt="" className="w-full h-full object-cover rounded-full bg-slate-900" />
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-xs text-rose-500">Failed to render QR</div>
            )}
          </div>

          {/* Global Identity Stamp (tap to copy) */}
          <button
            type="button"
            onClick={handleCopyIdentityCode}
            title="Copy Global Identity Code"
            className="mt-2.5 px-3 py-1 rounded-full bg-slate-100 hover:bg-slate-200/80 border border-slate-200 text-[10px] font-semibold text-slate-700 flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <ShieldCheck className="w-3 h-3 text-emerald-600 shrink-0" />
            <span className="font-mono tracking-wider truncate max-w-[200px]">{globalUniqueCode}</span>
            {copiedId ? <Check className="w-3 h-3 text-emerald-600 shrink-0" /> : <Copy className="w-3 h-3 text-slate-400 shrink-0" />}
          </button>

          {/* Branding footer */}
          <div className="text-[9px] font-bold tracking-wider text-purple-600 uppercase mt-2">
            ARVDOUL • GLOBAL IDENTITY
          </div>
        </div>

        {/* Action Buttons: Copy, Download, Share */}
        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className={cn(
              "min-h-[44px] flex flex-col items-center justify-center gap-1.5 py-2.5 px-2 rounded-2xl font-bold text-xs border transition-all hover:scale-[1.02] active:scale-[0.98] cursor-pointer",
              copied
                ? "bg-emerald-500 text-white border-emerald-500"
                : (isDark ? "bg-white/5 hover:bg-white/10 border-white/10 text-white" : "bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-800")
            )}
            title="Copy Profile URL"
          >
            {copied ? <Check className="w-4 h-4 text-white" /> : <Copy className="w-4 h-4 text-purple-400" />}
            <span className="text-[11px]">{copied ? 'Copied' : 'Copy'}</span>
          </button>

          <button
            type="button"
            onClick={handleDownload}
            className={cn(
              "min-h-[44px] flex flex-col items-center justify-center gap-1.5 py-2.5 px-2 rounded-2xl font-bold text-xs border transition-all hover:scale-[1.02] active:scale-[0.98] cursor-pointer",
              isDark ? "bg-white/5 hover:bg-white/10 border-white/10 text-white" : "bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-800"
            )}
            title="Save QR Code Image"
          >
            <Download className="w-4 h-4 text-blue-400" />
            <span className="text-[11px]">Save</span>
          </button>

          <button
            type="button"
            onClick={handleShare}
            className="min-h-[44px] flex flex-col items-center justify-center gap-1.5 py-2.5 px-2 rounded-2xl font-bold text-xs bg-arvdoul-gradient hover:opacity-95 text-white shadow-md shadow-purple-500/25 transition-all hover:scale-[1.02] active:scale-[0.98] cursor-pointer"
            title="Share Profile"
          >
            <Share2 className="w-4 h-4" />
            <span className="text-[11px]">Share</span>
          </button>
        </div>

        {/* Scanner Button for another user to scan */}
        <div className="mt-4 pt-3 border-t border-slate-200 dark:border-white/10">
          <button
            type="button"
            onClick={() => setShowScanner(true)}
            className="w-full min-h-[44px] py-3 px-4 rounded-2xl font-bold text-xs bg-arvdoul-gradient hover:opacity-95 text-white shadow-lg shadow-purple-500/25 transition-all hover:scale-[1.01] active:scale-[0.99] flex items-center justify-center gap-2 cursor-pointer"
          >
            <ScanLine className="w-4 h-4" />
            <span>Scan Another User's QR Code</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {typeof document !== 'undefined' && document.body
        ? createPortal(modalOverlay, document.body)
        : modalOverlay}

      {/* QR Scanner Modal */}
      {showScanner && (
        <ProfileQRScannerModal
          isOpen={showScanner}
          onClose={() => setShowScanner(false)}
          theme={theme}
        />
      )}
    </>
  );
});

ProfileQRCodeModal.displayName = 'ProfileQRCodeModal';

export default ProfileQRCodeModal;


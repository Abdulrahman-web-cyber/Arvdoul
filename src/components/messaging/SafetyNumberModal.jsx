// src/components/messaging/SafetyNumberModal.jsx

import { useState, useEffect } from 'react';
import { toast } from 'sonner';
import { ShieldCheck, Lock, Copy, Loader2, CheckCircle2 } from 'lucide-react';
import Dialog from '../UI/Dialog.jsx';
import { getMessagingService } from '../../services/messagesService.js';
import {
  formatSafetyNumberBlocks,
  getSafetyVerifiedFingerprint,
  setSafetyVerifiedFingerprint,
} from '../../utils/chatThemes.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useTheme } from '../../context/ThemeContext.jsx';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { cn } from '../../lib/utils.js';

export default function SafetyNumberModal({
  isOpen,
  onClose,
  conversationId,
  currentUserId,
  peerUserId,
  peerName = 'Contact',
  onVerifiedChange,
}) {
  const { isDark } = useTheme();
  const { tier } = useAdaptiveMaterial();

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [safetyNumber, setSafetyNumber] = useState('');
  const [blocks, setBlocks] = useState([]);
  const [isVerified, setIsVerified] = useState(false);

  useEffect(() => {
    if (!isOpen || !currentUserId || !peerUserId) return undefined;
    let cancelled = false;
    setLoading(true);
    setError(null);

    getMessagingService()
      .getSafetyNumber(currentUserId, peerUserId)
      .then((res) => {
        if (cancelled) return;
        if (res?.success && res.safetyNumber) {
          const code = String(res.safetyNumber);
          setSafetyNumber(code);
          setBlocks(formatSafetyNumberBlocks(code));
          const stored = getSafetyVerifiedFingerprint(currentUserId, conversationId);
          setIsVerified(Boolean(stored && stored === code));
        } else {
          setError(res?.message || 'Safety keys are not available for this account yet.');
          setSafetyNumber('');
          setBlocks([]);
          setIsVerified(false);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err?.message || 'Could not compute safety number.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, conversationId, currentUserId, peerUserId]);

  const handleCopy = async () => {
    if (!blocks.length && !safetyNumber) return;
    const formatted = blocks.length ? blocks.join(' ') : safetyNumber;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(formatted);
        toast.success('Safety code copied to clipboard');
      }
    } catch {
      toast.error('Could not copy safety code');
    }
  };

  const handleToggleVerified = () => {
    if (!safetyNumber) return;
    if (isVerified) {
      setSafetyVerifiedFingerprint(currentUserId, conversationId, null);
      setIsVerified(false);
      onVerifiedChange?.(false);
      toast.info('Safety code verification cleared');
    } else {
      setSafetyVerifiedFingerprint(currentUserId, conversationId, safetyNumber);
      setIsVerified(true);
      onVerifiedChange?.(true);
      toast.success(`Safety code verified for ${peerName}`);
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Encryption Safety Code"
      size="sm"
      className={cn(
        isDark ? '!bg-[#090F2D] !border-white/10 !text-white' : '!bg-white !border-slate-200 !text-slate-900'
      )}
    >
      <div className="space-y-4" data-material-tier={tier}>
        <div className="flex items-start gap-3">
          <div
            className="w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 text-white shadow-sm"
            style={{ background: BRAND_GRADIENT }}
          >
            {isVerified ? (
              <ShieldCheck className="w-5 h-5" aria-hidden="true" />
            ) : (
              <Lock className="w-5 h-5" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0">
            <p className="text-sm font-bold leading-snug">
              Verify end-to-end encryption with {peerName}
            </p>
            <p className={cn('text-xs mt-1 leading-relaxed', isDark ? 'text-slate-400' : 'text-slate-600')}>
              Compare these digits with {peerName} in person or on a call. If they match, your conversation keys are verified.
            </p>
          </div>
        </div>

        {loading ? (
          <div className="py-8 flex flex-col items-center gap-2 text-xs opacity-70">
            <Loader2 className="w-5 h-5 animate-spin text-purple-500" aria-hidden="true" />
            <span>Deriving cryptographic fingerprint...</span>
          </div>
        ) : error ? (
          <div
            className={cn(
              'p-3.5 rounded-2xl border text-xs leading-relaxed',
              isDark ? 'bg-amber-500/10 border-amber-500/30 text-amber-200' : 'bg-amber-50 border-amber-200 text-amber-800'
            )}
          >
            {error}
          </div>
        ) : (
          <>
            <div
              className={cn(
                'grid grid-cols-4 gap-2 p-4 rounded-2xl border font-mono text-sm font-bold text-center tabular-nums tracking-wider',
                isDark ? 'bg-white/[0.04] border-white/10 text-purple-200' : 'bg-slate-50 border-slate-200 text-slate-800'
              )}
            >
              {blocks.map((block, idx) => (
                <span key={`${block}-${idx}`} className="py-1 rounded-lg">
                  {block}
                </span>
              ))}
            </div>

            {isVerified && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-500 text-xs font-semibold">
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Verified on this device</span>
              </div>
            )}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleCopy}
                className={cn(
                  'min-h-[44px] px-4 rounded-xl text-xs font-semibold border inline-flex items-center justify-center gap-1.5 transition-colors',
                  isDark ? 'border-white/15 hover:bg-white/10 text-slate-200' : 'border-slate-200 hover:bg-slate-100 text-slate-800'
                )}
              >
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Copy</span>
              </button>
              <button
                type="button"
                onClick={handleToggleVerified}
                style={!isVerified ? { background: BRAND_GRADIENT } : undefined}
                className={cn(
                  'flex-1 min-h-[44px] px-4 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-all',
                  isVerified
                    ? isDark
                      ? 'bg-white/10 hover:bg-white/15 text-slate-200'
                      : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                    : 'text-white shadow-sm hover:brightness-105'
                )}
              >
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                <span>{isVerified ? 'Clear Verification' : 'Mark as Verified'}</span>
              </button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

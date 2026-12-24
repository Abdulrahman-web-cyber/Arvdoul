// src/components/Videos/VideoGiftModal.jsx
//
// Send coin gifts to creators — double-entry coin transfer via the monetization ledger

import { logIgnored } from '../../utils/logIgnored.js';
import { logger as __log } from '../../utils/Logger.js';
import { newIdempotencyKey } from '../../utils/IdempotencyKey.js';
import { useState, memo, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Sparkles, Zap, Coins, Loader2, HeartHandshake, Gift } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { useAppStore } from '../../store/appStore';
import { VIRTUAL_GIFTS } from '../../data/videoData';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { toast } from 'sonner';
import PropTypes from 'prop-types';

const TIP_PRESETS = [10, 25, 100, 250];

const VideoGiftModal = memo(({
  isOpen = false,
  onClose,
  creator = {},
  video = null,
  onGiftSent,
}) => {
  const navigate = useNavigate();
  const { isDark } = useTheme();
  const { user } = useAuth();
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();
  const { currentUser, updateUserProfile } = useAppStore();
  const [mode, setMode] = useState('gift'); // 'gift' | 'tip'
  const [selectedGift, setSelectedGift] = useState(VIRTUAL_GIFTS[0]);
  const [tipAmount, setTipAmount] = useState('25');
  const [tipNote, setTipNote] = useState('');
  const [sending, setSending] = useState(false);
  const [sentAnimation, setSentAnimation] = useState(null);
  const [balance, setBalance] = useState(null);
  const [balanceError, setBalanceError] = useState(false);

  const giftsDisabled = video?.enableGifts === false || video?.engagementControls?.gifts === false;

  useEffect(() => {
    if (!isOpen || !user?.uid) return;
    let cancelled = false;
    (async () => {
      try {
        const { getMonetizationService } = await import('../../services/monetizationService.js');
        const b = await getMonetizationService().getBalance(user.uid);
        if (!cancelled) {
          setBalance(typeof b === 'number' ? b : null);
          setBalanceError(false);
        }
      } catch (err) {
        __log.warn('VideoGiftModal: failed to load balance', err);
        if (!cancelled) {
          setBalance(null);
          setBalanceError(true);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [isOpen, user?.uid]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !sending) {
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, sending, onClose]);

  const recipientId = creator?.id || creator?.uid || video?.authorId || video?.userId || null;
  const parsedTipAmount = Number(tipAmount);
  const validTipAmount = Number.isFinite(parsedTipAmount) && parsedTipAmount >= 1 && parsedTipAmount <= 500;
  const activeCost = mode === 'tip' ? (validTipAmount ? Math.round(parsedTipAmount * 100) / 100 : 0) : (selectedGift?.coins || 0);

  const refreshBalance = async () => {
    if (!user?.uid) return;
    try {
      const { getMonetizationService } = await import('../../services/monetizationService.js');
      const b = await getMonetizationService().getBalance(user.uid, { forceRefresh: true });
      if (typeof b === 'number') {
        setBalance(b);
        if (updateUserProfile && currentUser) {
          updateUserProfile({ coins: b });
        }
        window.dispatchEvent(new CustomEvent('arvdoul:balance_updated', { detail: { balance: b } }));
      }
    } catch (error) { logIgnored('src/components/Videos/VideoGiftModal.jsx:95')(error);
      /* best-effort balance refresh */
    }
  };

  const handleSend = async () => {
    if (sending || giftsDisabled) return;
    if (!user?.uid) {
      toast.error('Sign in to support creators');
      return;
    }
    if (!recipientId) {
      toast.error('Recipient unknown');
      return;
    }
    if (recipientId === user.uid) {
      toast.error('You cannot send coins to yourself');
      return;
    }

    if (mode === 'tip') {
      if (!validTipAmount) {
        toast.error('Enter a tip between 1 and 500 coins');
        return;
      }
      if (balance != null && balance < parsedTipAmount) {
        toast.error(`Not enough coins! You need ${parsedTipAmount} coins, you have ${balance}.`);
        return;
      }

      setSending(true);
      try {
        const { getVideoService } = await import('../../services/videoService.js');
        const targetId = video?.canonicalPostId || video?.id;
        if (!targetId) throw new Error('Spark unavailable for tipping');
        const res = await getVideoService().sendTip(targetId, parsedTipAmount, tipNote.trim());
        if (!res?.success) {
          throw new Error(res?.message || 'Tip could not be sent');
        }
        await refreshBalance();
        const tipPayload = {
          name: `${parsedTipAmount} Coin Tip`,
          coins: parsedTipAmount,
          isTip: true,
        };
        setSentAnimation(tipPayload);
        onGiftSent?.(tipPayload);
        toast.success(`Sent ${parsedTipAmount} coin tip to @${creator?.username || creator?.name || 'creator'}!`);
        setTimeout(() => {
          setSentAnimation(null);
          setSending(false);
          setTipNote('');
          onClose();
        }, 1200);
      } catch (err) {
        toast.error(err?.message || 'Failed to send tip');
        setSending(false);
        setSentAnimation(null);
      }
      return;
    }

    if (!selectedGift) return;
    if (balance != null && balance < selectedGift.coins) {
      toast.error(`Not enough coins! You need ${selectedGift.coins} coins, you have ${balance}.`);
      return;
    }

    setSending(true);
    try {
      const { getMonetizationService } = await import('../../services/monetizationService.js');
      const creatorEarnings = (await import('../../services/creatorEarningsService.js')).default;
      const svc = getMonetizationService();
      const canonicalPostId =
        video?.canonicalPostId || (video?._sourceCollection === 'posts' ? video?.id : null);
      const res = canonicalPostId
        ? await svc.sendGift(user.uid, canonicalPostId, selectedGift.type || selectedGift.id)
        : await creatorEarnings.sendTip({
            recipientUid: recipientId,
            amount: selectedGift.coins,
            contextType: 'video',
            contextId: video?.id || null,
            message: selectedGift.name || '',
            idempotencyKey: newIdempotencyKey(),
          });
      if (!res?.success) {
        throw new Error(res?.message || 'Gift could not be sent');
      }

      await refreshBalance();
      setSentAnimation(selectedGift);
      onGiftSent?.(selectedGift);
      toast.success(`Sent ${selectedGift.name} to @${creator?.username || creator?.name || 'creator'}!`);
      setTimeout(() => {
        setSentAnimation(null);
        setSending(false);
        onClose();
      }, 1200);
    } catch (err) {
      toast.error(err?.message || 'Failed to send gift');
      setSending(false);
      setSentAnimation(null);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={motionEnabled ? { opacity: 0 } : false}
          animate={{ opacity: 1 }}
          exit={motionEnabled ? { opacity: 0 } : undefined}
          className={`fixed inset-0 z-[120] flex items-end sm:items-center justify-center bg-black/75 ${blurEnabled ? 'backdrop-blur-sm' : ''}`}
          onClick={sending ? undefined : onClose}
        >
          <motion.div
            initial={motionEnabled ? { y: 60, opacity: 0 } : false}
            animate={{ y: 0, opacity: 1 }}
            exit={motionEnabled ? { y: 60, opacity: 0 } : undefined}
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-md rounded-t-3xl sm:rounded-3xl p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl relative overflow-hidden border ${
              isDark ? 'bg-[color-mix(in_srgb,var(--arv-surface-raised)_95%,transparent)] border-white/12' : 'bg-white border-arv-line'
            }`}
          >
            {/* Header */}
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-arvdoul-purple" />
                <h3 className={`font-bold text-lg ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
                  Support Creator
                </h3>
              </div>
              <button
                type="button"
                onClick={onClose}
                disabled={sending}
                aria-label="Close"
                className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full focus:outline-none focus:ring-2 focus:ring-arvdoul-purple ${
                  isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_60%,transparent)] hover:text-onmedia hover:bg-white/10' : 'text-arv-ink-secondary hover:text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                }`}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Recipient + Balance */}
            <div className={`flex items-center justify-between rounded-2xl px-4 py-3 mb-4 ${
              isDark ? 'bg-black/35 border border-white/10' : 'bg-arv-surface-inset border border-arv-line'
            }`}>
              <div className="min-w-0">
                <p className={`text-[11px] font-medium ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_55%,transparent)]' : 'text-arv-ink-secondary'}`}>Sending to</p>
                <p className={`text-sm font-bold truncate ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>
                  @{creator?.username || creator?.name || 'creator'}
                </p>
              </div>
              <div className="text-right shrink-0">
                <p className={`text-[11px] font-medium ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_55%,transparent)]' : 'text-arv-ink-secondary'}`}>Balance</p>
                <span className={`text-sm font-bold flex items-center justify-end gap-1 tabular-nums ${balanceError ? 'text-[var(--arv-error)]' : 'text-[var(--arv-warning)]'}`}>
                  <Coins className="w-4 h-4" />
                  {balanceError ? 'Unavailable' : balance == null ? '—' : balance.toLocaleString()}
                </span>
              </div>
            </div>

            {giftsDisabled ? (
              <div className={`rounded-2xl border p-5 text-center mb-4 ${
                isDark ? 'bg-white/5 border-white/10 text-[color-mix(in_srgb,var(--arv-text-on-media)_75%,transparent)]' : 'bg-arv-canvas-elevated border-arv-line text-arv-ink-secondary'
              }`}>
                <p className="text-sm font-semibold">Gifts and tips are turned off for this Spark by the creator.</p>
              </div>
            ) : (
              <>
                {/* Mode Toggle */}
                <div className={`grid grid-cols-2 gap-1.5 p-1 rounded-2xl border mb-4 ${
                  isDark ? 'bg-white/5 border-white/10' : 'bg-arv-surface-inset border-arv-line'
                }`}>
                  {[
                    { id: 'gift', label: 'Virtual Gifts' },
                    { id: 'tip', label: 'Custom Tip' },
                  ].map((tab) => {
                    const active = mode === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setMode(tab.id)}
                        className={`min-h-[44px] rounded-xl text-xs font-bold transition-all focus:outline-none focus:ring-2 focus:ring-arvdoul-purple ${
                          active
                            ? 'text-onmedia shadow-sm'
                            : isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_65%,transparent)] hover:text-onmedia' : 'text-arv-ink-secondary hover:text-arv-ink'
                        }`}
                        style={active ? { background: BRAND_GRADIENT } : undefined}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                {mode === 'gift' ? (
                  <div className="grid grid-cols-3 gap-3 mb-5">
                    {VIRTUAL_GIFTS.map((gift) => {
                      const isSelected = selectedGift?.type === gift.type;
                      return (
                        <motion.button
                          key={gift.type}
                          type="button"
                          whileTap={motionEnabled ? { scale: 0.95 } : undefined}
                          onClick={() => setSelectedGift(gift)}
                          className={`p-3 rounded-2xl border text-center transition-colors focus:outline-none focus:ring-2 focus:ring-arvdoul-purple ${
                            isSelected
                              ? 'border-arvdoul-purple bg-arvdoul-purple/15'
                              : isDark
                                ? 'border-white/10 bg-white/5 hover:border-arvdoul-purple/50'
                                : 'border-arv-line bg-arv-canvas-elevated hover:border-arvdoul-purple/60'
                          }`}
                        >
                          <div className="text-2xl mb-1">{gift.emoji}</div>
                          <div className={`text-[11px] font-semibold truncate ${isDark ? 'text-onmedia' : 'text-arv-ink'}`}>{gift.name}</div>
                          <div className="text-[11px] font-bold text-[var(--arv-warning)] flex items-center justify-center gap-0.5 mt-0.5 tabular-nums">
                            <Coins className="w-3 h-3" /> {gift.coins}
                          </div>
                        </motion.button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="space-y-3 mb-5">
                    <div className="grid grid-cols-4 gap-2">
                      {TIP_PRESETS.map((preset) => {
                        const selected = Number(tipAmount) === preset;
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setTipAmount(String(preset))}
                            className={`min-h-[44px] flex items-center justify-center gap-1 rounded-xl text-xs font-bold border transition-colors tabular-nums focus:outline-none focus:ring-2 focus:ring-arvdoul-purple ${
                              selected
                                ? 'border-arvdoul-purple bg-arvdoul-purple/15 text-[var(--arv-warning)]'
                                : isDark
                                  ? 'border-white/10 bg-white/5 text-[color-mix(in_srgb,var(--arv-text-on-media)_85%,transparent)] hover:bg-white/10'
                                  : 'border-arv-line bg-arv-canvas-elevated text-arv-ink hover:bg-[var(--arv-surface-hover)]'
                            }`}
                          >
                            <span>{preset}</span>
                            <Coins className="w-3.5 h-3.5 text-[var(--arv-warning)] shrink-0" />
                          </button>
                        );
                      })}
                    </div>

                    <div>
                      <label className={`block text-[11px] font-semibold mb-1 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_65%,transparent)]' : 'text-arv-ink-secondary'}`}>
                        Custom Amount (1–500 coins)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        step={1}
                        value={tipAmount}
                        onChange={(e) => setTipAmount(e.target.value)}
                        aria-label="Tip coin amount"
                        className={`w-full min-h-[44px] rounded-xl px-3.5 text-sm font-semibold border focus:outline-none focus:ring-2 focus:ring-arvdoul-purple ${
                          isDark ? 'bg-white/5 border-white/15 text-onmedia' : 'bg-arv-canvas-elevated border-arv-line text-arv-ink'
                        }`}
                      />
                    </div>

                    <div>
                      <label className={`block text-[11px] font-semibold mb-1 ${isDark ? 'text-[color-mix(in_srgb,var(--arv-text-on-media)_65%,transparent)]' : 'text-arv-ink-secondary'}`}>
                        Note for creator (optional)
                      </label>
                      <input
                        type="text"
                        maxLength={300}
                        value={tipNote}
                        onChange={(e) => setTipNote(e.target.value)}
                        placeholder="Loved this Spark!"
                        aria-label="Supporter tip message"
                        className={`w-full min-h-[44px] rounded-xl px-3.5 text-sm border focus:outline-none focus:ring-2 focus:ring-arvdoul-purple ${
                          isDark ? 'bg-white/5 border-white/15 text-onmedia placeholder-white/35' : 'bg-arv-canvas-elevated border-arv-line text-arv-ink placeholder:text-arv-ink-muted'
                        }`}
                      />
                    </div>
                  </div>
                )}

                {/* Send or Top-Up */}
                {balance != null && activeCost > 0 && balance < activeCost ? (
                  <div className="space-y-2.5">
                    <p className={`text-xs text-center ${isDark ? 'text-[var(--arv-warning)]' : 'text-[var(--arv-warning)]'}`}>
                      You need {(activeCost - balance).toLocaleString()} more coins to send this.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        navigate('/coins');
                      }}
                      className="w-full py-4 min-h-[48px] rounded-2xl font-bold text-onmedia shadow-xl hover:opacity-95 flex items-center justify-center gap-2 cursor-pointer"
                      style={{ background: BRAND_GRADIENT }}
                    >
                      <Coins className="w-4 h-4" /> Get More Coins
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleSend}
                    disabled={sending || !recipientId || recipientId === user?.uid || (mode === 'tip' && !validTipAmount)}
                    className="w-full py-4 min-h-[48px] rounded-2xl font-bold text-onmedia shadow-xl hover:opacity-95 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    {sending ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" /> Sending...
                      </>
                    ) : mode === 'tip' ? (
                      <>
                        <HeartHandshake className="w-4 h-4" /> Send {validTipAmount ? parsedTipAmount : ''} Coin Tip
                      </>
                    ) : (
                      <>
                        <Zap className="w-4 h-4" /> Send {selectedGift.name}
                      </>
                    )}
                  </button>
                )}
              </>
            )}

            {/* Sent animation */}
            {sentAnimation && (
              <motion.div
                initial={motionEnabled ? { scale: 0.5, opacity: 0 } : false}
                animate={motionEnabled ? { scale: 1.15, opacity: 1 } : { scale: 1, opacity: 1 }}
                className={`absolute inset-0 flex items-center justify-center bg-black/80 ${blurEnabled ? 'backdrop-blur-sm' : ''}`}
              >
                <div className="text-center px-6">
                  {sentAnimation.isTip ? (
                    <Coins className="w-14 h-14 text-[var(--arv-warning)] mx-auto mb-2" />
                  ) : (
                    <Gift className="w-14 h-14 text-[var(--arv-warning)] mx-auto mb-2" />
                  )}
                  <p className="text-onmedia font-bold">{sentAnimation.isTip ? 'Tip sent!' : 'Gift sent!'}</p>
                </div>
              </motion.div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
});

VideoGiftModal.displayName = 'VideoGiftModal';

VideoGiftModal.propTypes = {
  isOpen: PropTypes.bool,
  onClose: PropTypes.func.isRequired,
  creator: PropTypes.object,
  video: PropTypes.object,
  onGiftSent: PropTypes.func,
};

export default VideoGiftModal;

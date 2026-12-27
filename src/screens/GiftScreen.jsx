// src/screens/GiftScreen.jsx
//
// Sends a coin tip to a creator through the server-verified sendCreatorTip
// callable (purchased-coin debit + creator cash earnings). Route: /gift/:userId

import { newIdempotencyKey } from '../utils/IdempotencyKey.js';
import { useState, useEffect } from "react";
import { useParams, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { toast } from 'sonner';
import { useTheme } from '@context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { cn } from '../lib/utils';
import { pickDisplayName } from '../services/profileReadModel.js';
import { BRAND_GRADIENT } from '../design-system/tokens.js';
import { useAdaptiveMaterial } from '../hooks/useAdaptiveMaterial.js';
import { Coins, Loader2, Send, Heart, Crown, Gem, Rocket, Sparkles, Gift } from 'lucide-react';

import { VIRTUAL_GIFTS as GIFTS } from '../data/videoData';
import { LazyImage } from '../components/Shared/LazyImage';
import ScreenHeader from '../components/Shared/ScreenHeader.jsx';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';

const GIFT_ICON_MAP = {
  heart: Heart,
  crown: Crown,
  diamond: Gem,
  rocket: Rocket,
  galaxy: Sparkles,
};

function renderGiftIcon(gift, className = 'w-6 h-6') {
  const key = String(gift?.type || gift?.id || '').toLowerCase();
  const Icon = GIFT_ICON_MAP[key] || Gift;
  return <Icon className={className} aria-hidden="true" />;
}

export default function GiftScreen() {
  const { userId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  const isSelfGift = Boolean(user?.uid && userId === user.uid);
  const { blurEnabled, motionEnabled, tier } = useAdaptiveMaterial();
  const { hasTopAppBar } = useLayoutChrome();

  const [recipient, setRecipient] = useState(null);
  const [balance, setBalance] = useState(null);
  const [balanceLoading, setBalanceLoading] = useState(Boolean(user?.uid));
  const [balanceError, setBalanceError] = useState(false);
  const [selected, setSelected] = useState(GIFTS[0]);
  const [sending, setSending] = useState(false);

  const colors = {
    bg: isDark ? 'bg-arv-canvas text-arv-ink-muted' : 'bg-arv-canvas text-arv-ink',
    card: isDark
      ? cn('bg-white/[0.03] border-white/[0.08]', blurEnabled ? 'backdrop-blur' : '')
      : cn('bg-white/95 border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] shadow-sm', blurEnabled ? 'backdrop-blur' : ''),
    text: isDark ? 'text-onmedia' : 'text-arv-ink',
    secondary: isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary',
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { getUserService } = await import('../services/userService.js');
        const profile = await getUserService().getUserProfile(userId);
        if (!cancelled && profile) {
          setRecipient({
            id: userId,
            name: profile.displayName || profile.username || `user ${String(userId).slice(0, 6)}`,
            avatar: profile.photoURL,
          });
        }
      } catch (err) {
        if (!cancelled) toast.error('Could not load recipient.');
      }
      if (user?.uid) {
        setBalanceLoading(true);
        try {
          const { getMonetizationService } = await import('../services/monetizationService.js');
          const bal = await getMonetizationService().getBalance(user.uid);
          if (!cancelled) {
            setBalance(typeof bal === 'number' ? bal : null);
            setBalanceError(typeof bal !== 'number');
          }
        } catch (err) {
          if (!cancelled) {
            setBalance(null);
            setBalanceError(true);
          }
        } finally {
          if (!cancelled) setBalanceLoading(false);
        }
      } else if (!cancelled) {
        setBalanceLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [userId, user?.uid]);

  const handleSend = async () => {
    if (!user?.uid || sending) return;
    if (isSelfGift) {
      toast.info('You cannot send a gift to yourself.');
      return;
    }
    if (!recipient) { toast.error('Recipient not found.'); return; }
    if (balance === null) {
      toast.error('Could not verify your coin balance. Please refresh.');
      return;
    }
    if (balance < selected.coins) {
      toast.error('Not enough coins. Open the Coin Vault to top up your balance.');
      navigate('/coins');
      return;
    }
    setSending(true);
    try {
      const creatorEarnings = (await import('../services/creatorEarningsService.js')).default;
      const res = await creatorEarnings.sendTip({
        recipientUid: userId,
        amount: selected.coins,
        contextType: 'gift',
        contextId: selected.type || selected.id,
        message: selected.name,
        idempotencyKey: newIdempotencyKey(),
      });
      if (res?.success) {
        toast.success(`${selected.name} sent to ${recipient.name}!`);
        setBalance((b) => (b == null ? null : Math.max(0, b - selected.coins)));
        window.dispatchEvent(new CustomEvent('arvdoul:balance_updated', { detail: { userId: user.uid } }));
      } else {
        toast.error(res?.message || 'Gift could not be sent.');
      }
    } catch (err) {
      toast.error(err?.message || 'Gift could not be sent.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div data-material-tier={tier} className={cn('min-h-[100dvh] pb-16 transition-colors', colors.bg)}>
      <ScreenHeader
        title="Send Gift"
        onBack={hasTopAppBar ? undefined : () => navigate(-1)}
        actions={
          <div className={cn('min-h-[44px] flex items-center gap-1.5 text-sm font-semibold tabular-nums px-3 py-1.5 rounded-xl border', colors.card, colors.text)}>
            <Coins className="w-4 h-4 text-[var(--arv-warning)]" aria-hidden="true" />
            <span>
              {balanceLoading
                ? '…'
                : balanceError || typeof balance !== 'number'
                  ? '—'
                  : balance.toLocaleString()}
            </span>
          </div>
        }
      />

      <main className="max-w-lg mx-auto px-4 py-6">
        {/* Recipient */}
        <div className={cn('rounded-3xl p-5 border flex items-center gap-4 mb-6', colors.card)}>
          {recipient?.avatar ? (
            <LazyImage src={recipient.avatar} alt={recipient?.name} className="w-14 h-14 rounded-full object-cover border border-white/10" />
          ) : (
            <div
              style={{ background: BRAND_GRADIENT }}
              className="w-14 h-14 rounded-full flex items-center justify-center text-onmedia font-bold text-xl shadow-md shrink-0"
            >
              {(pickDisplayName([recipient?.name], { fallback: '?' })).charAt(0).toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <p className={cn('font-semibold truncate', colors.text)}>{pickDisplayName([recipient?.name], { fallback: '—' })}</p>
            <p className={cn('text-sm', colors.secondary)}>
              {isSelfGift ? 'You cannot send a gift to your own account' : 'Sending a gift of coins'}
            </p>
          </div>
        </div>

        {/* Gift picker */}
        <div className="grid grid-cols-3 gap-3 mb-6">
          {GIFTS.map((g) => {
            const isSelected = selected.id === g.id || selected.type === g.type;
            return (
              <motion.button
                key={g.id || g.type}
                type="button"
                whileTap={motionEnabled ? { scale: 0.95 } : undefined}
                onClick={() => setSelected(g)}
                className={cn(
                  'min-h-[108px] rounded-2xl p-4 border transition-all cursor-pointer flex flex-col items-center justify-center gap-1.5',
                  isSelected
                    ? 'border-[var(--arv-brand-violet)] bg-[color-mix(in_srgb,var(--arv-surface-selected)_15%,transparent)] shadow-lg'
                    : colors.card
                )}
              >
                <div className={cn(
                  'w-10 h-10 rounded-xl flex items-center justify-center',
                  isSelected ? 'text-[var(--arv-brand-violet)] bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)]' : 'text-[var(--arv-warning)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)]'
                )}>
                  {renderGiftIcon(g, 'w-5 h-5')}
                </div>
                <p className={cn('text-sm font-semibold', colors.text)}>{g.name}</p>
                <p className="text-xs text-[var(--arv-warning)] font-semibold tabular-nums">{g.coins} coins</p>
              </motion.button>
            );
          })}
        </div>

        {/* Send */}
        <button
          type="button"
          onClick={handleSend}
          disabled={sending || !recipient || isSelfGift}
          style={{ background: BRAND_GRADIENT }}
          className="min-h-[48px] w-full py-3.5 rounded-2xl font-bold text-onmedia shadow-lg flex items-center justify-center gap-2 transition hover:brightness-110 disabled:opacity-50 cursor-pointer"
        >
          {sending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Send className="w-5 h-5" />}
          <span>{sending ? 'Sending…' : `Send ${selected.name} (${selected.coins} coins)`}</span>
        </button>
      </main>
    </div>
  );
}


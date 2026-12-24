import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Gift, Coins, Sparkles, X, ArrowUpRight, Loader2 } from 'lucide-react';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { formatCount } from '../../lib/searchUtils.jsx';
import { CREATOR_SHARE_RATE, formatCoinsAsUsd } from '../../shared/levelConfig.cjs';

export default function LiveMonetizationSheet({
  open,
  onClose,
  stream,
  userBalance,
  loadingBalance,
  giftTypes = [],
  tipSteps = [5, 10, 20, 50, 100, 200, 500, 1000],
  tipMin = 1,
  tipMax = 1000,
  onSendGift,
  onSendTip,
  onTopUp,
}) {
  const giftsEnabled = stream?.monetization?.giftsEnabled !== false;
  const tipsEnabled = stream?.monetization?.tipsEnabled !== false;

  const [tab, setTab] = useState(giftsEnabled ? 'gifts' : 'tips');
  const [sendingGiftId, setSendingGiftId] = useState(null);
  const [tipAmount, setTipAmount] = useState('20');
  const [tipNote, setTipNote] = useState('');
  const [sendingTip, setSendingTip] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (tab === 'gifts' && !giftsEnabled && tipsEnabled) setTab('tips');
    if (tab === 'tips' && !tipsEnabled && giftsEnabled) setTab('gifts');
  }, [open, tab, giftsEnabled, tipsEnabled]);

  const numericTip = Math.round(Number(tipAmount) || 0);
  const tipInRange = numericTip >= tipMin && numericTip <= tipMax;
  const tipAffordable = typeof userBalance !== 'number' || userBalance >= numericTip;

  const handleGiftClick = async (gift) => {
    if (sendingGiftId) return;
    setSendingGiftId(gift.id);
    try {
      await onSendGift?.(gift);
    } finally {
      setSendingGiftId(null);
    }
  };

  const handleTipSubmit = async (e) => {
    e?.preventDefault?.();
    if (sendingTip || !tipInRange) return;
    setSendingTip(true);
    try {
      const ok = await onSendTip?.(numericTip, tipNote.trim().slice(0, 140));
      if (ok) {
        setTipNote('');
      }
    } finally {
      setSendingTip(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ y: 80, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 80, opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_95%,transparent)] backdrop-blur border-t border-white/15 px-4 pt-3.5 pb-5 text-onmedia shadow-2xl"
        >
          {/* Header Row: Wallet Balance + Close */}
          <div className="flex items-center justify-between gap-3 mb-3">
            <div className="flex items-center gap-2 min-w-0">
              <div className="px-3 py-1.5 rounded-xl bg-white/[0.07] border border-white/10 flex items-center gap-2 text-xs tabular-nums">
                <Coins className="w-4 h-4 text-[var(--arv-warning)] shrink-0" aria-hidden="true" />
                <span className="text-arv-ink-muted">Balance:</span>
                <span className="font-semibold text-onmedia">
                  {loadingBalance && userBalance == null ? '…' : (userBalance == null ? '—' : formatCount(userBalance))}
                </span>
              </div>
              <button
                type="button"
                onClick={onTopUp}
                className="min-h-[36px] px-3 py-1.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] border border-white/10 text-xs font-semibold text-[var(--arv-warning)] flex items-center gap-1 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <span>Get Coins</span>
                <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close support drawer"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full hover:bg-white/10 text-arv-ink-muted hover:text-onmedia transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Segmented Tabs */}
          {giftsEnabled && tipsEnabled && (
            <div className="flex gap-2 mb-3.5 p-1 rounded-xl bg-white/[0.05] border border-white/[0.08]">
              <button
                type="button"
                onClick={() => setTab('gifts')}
                className={`flex-1 min-h-[40px] rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                  tab === 'gifts' ? 'bg-white/15 text-onmedia shadow-sm' : 'text-arv-ink-muted hover:text-onmedia'
                }`}
              >
                <Gift className="w-4 h-4 text-[var(--arv-warning)]" aria-hidden="true" />
                Virtual Gifts
              </button>
              <button
                type="button"
                onClick={() => setTab('tips')}
                className={`flex-1 min-h-[40px] rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                  tab === 'tips' ? 'bg-white/15 text-onmedia shadow-sm' : 'text-arv-ink-muted hover:text-onmedia'
                }`}
              >
                <Sparkles className="w-4 h-4 text-[var(--arv-success)]" aria-hidden="true" />
                Tip & Super Chat
              </button>
            </div>
          )}

          {/* Tab 1: Virtual Gifts */}
          {tab === 'gifts' && giftsEnabled && (
            <div>
              <div className="grid grid-cols-4 sm:grid-cols-7 gap-2">
                {giftTypes.map((g) => {
                  const cannotAfford = typeof userBalance === 'number' && userBalance < g.coinValue;
                  const isSending = sendingGiftId === g.id;
                  return (
                    <button
                      type="button"
                      key={g.id}
                      disabled={Boolean(sendingGiftId)}
                      onClick={() => handleGiftClick(g)}
                      className={`min-h-[72px] flex flex-col items-center justify-center gap-1 p-2 rounded-xl border transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                        cannotAfford
                          ? 'bg-white/[0.03] border-white/[0.06] opacity-55 hover:opacity-80'
                          : 'bg-white/[0.07] hover:bg-white/[0.15] border-white/10'
                      }`}
                    >
                      {isSending ? (
                        <Loader2 className="w-6 h-6 animate-spin text-[var(--arv-warning)]" />
                      ) : (
                        <span className="text-2xl leading-none" aria-hidden="true">{g.emoji}</span>
                      )}
                      <span className="text-[11px] font-medium text-onmedia truncate max-w-full">{g.name}</span>
                      <span className="text-[11px] text-[color-mix(in_srgb,var(--arv-warning)_90%,transparent)] font-semibold tabular-nums">
                        {formatCount(g.coinValue)}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-arv-ink-muted mt-2.5 text-center">
                Gifts credit the creator immediately via server-verified wallet settlement.
              </p>
            </div>
          )}

          {/* Tab 2: Custom Tips & Super Chat */}
          {tab === 'tips' && tipsEnabled && (
            <form onSubmit={handleTipSubmit} className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {tipSteps.map((step) => {
                  const active = numericTip === step;
                  return (
                    <button
                      type="button"
                      key={step}
                      onClick={() => setTipAmount(String(step))}
                      className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-semibold tabular-nums border transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                        active
                          ? 'bg-[color-mix(in_srgb,var(--arv-success)_20%,transparent)] border-[color-mix(in_srgb,var(--arv-success)_60%,transparent)] text-[var(--arv-success)]'
                          : 'bg-white/[0.06] hover:bg-white/[0.12] border-white/10 text-arv-ink-muted'
                      }`}
                    >
                      {step}
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="relative">
                  <input
                    type="number"
                    min={tipMin}
                    max={tipMax}
                    step={1}
                    aria-label="Custom tip amount in coins"
                    value={tipAmount}
                    onChange={(e) => setTipAmount(e.target.value)}
                    className="w-full min-h-[44px] pl-3.5 pr-16 py-2 rounded-xl bg-white/[0.08] border border-white/15 text-sm text-onmedia tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                    placeholder="Amount"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-arv-ink-muted pointer-events-none">
                    coins
                  </span>
                </div>
                <input
                  type="text"
                  maxLength={140}
                  aria-label="Optional super chat highlight message"
                  value={tipNote}
                  onChange={(e) => setTipNote(e.target.value)}
                  placeholder="Optional Super Chat note…"
                  className="sm:col-span-2 w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-white/[0.08] border border-white/15 text-sm text-onmedia placeholder:text-arv-ink-muted outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                />
              </div>

              <div className="flex items-center justify-between gap-3 pt-0.5">
                <p className="text-[11px] text-arv-ink-muted tabular-nums">
                  {tipInRange
                    ? `Creator receives ${Math.round(CREATOR_SHARE_RATE * 100)}% (${formatCoinsAsUsd(numericTip)} value)`
                    : `Enter ${tipMin}–${tipMax.toLocaleString()} coins`}
                </p>
                <button
                  type="submit"
                  disabled={sendingTip || !tipInRange || !tipAffordable}
                  style={{ background: BRAND_GRADIENT }}
                  className="min-h-[44px] px-5 py-2.5 rounded-xl text-onmedia text-xs font-semibold flex items-center gap-2 disabled:opacity-45 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  {sendingTip ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                  <span>
                    {!tipAffordable
                      ? 'Insufficient Coins'
                      : sendingTip
                        ? 'Sending…'
                        : `Send ${tipInRange ? formatCount(numericTip) : ''} Tip`}
                  </span>
                </button>
              </div>
            </form>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

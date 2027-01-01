// src/components/Shared/PaymentModal.jsx
//
// Real card collection via Stripe Elements → PaymentMethod → server-verified
// purchase. No free-coin paths, no mocks.

import { useState, useEffect, useMemo, useRef } from "react";
import { loadStripe } from '@stripe/stripe-js/pure';
import { Elements, CardElement, PaymentRequestButtonElement, useStripe, useElements } from '@stripe/react-stripe-js';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import { Loader2, X, CreditCard, Lock, Coins } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { logIgnored } from '../../utils/logIgnored.js';
import { cn } from '../../lib/utils';

const PUBLISHABLE_KEY = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY || null;
let stripePromise = null;
if (PUBLISHABLE_KEY) {
  stripePromise = loadStripe(PUBLISHABLE_KEY);
}

function parseAmountCents(label) {
  const match = String(label || '').replace(/,/g, '').match(/\d+(?:\.\d{1,2})?/);
  if (!match) return 0;
  return Math.round(Number(match[0]) * 100);
}

function CheckoutForm({ amountLabel, amountCents, currency = 'usd', onSubmit, onCancel, isDark }) {
  const stripe = useStripe();
  const elements = useElements();
  const [processing, setProcessing] = useState(false);
  const [paymentRequest, setPaymentRequest] = useState(null);
  // Parents pass inline handlers; keeping one in the effect deps would rebuild
  // the wallet sheet on every parent render.
  const onSubmitRef = useRef(onSubmit);
  useEffect(() => { onSubmitRef.current = onSubmit; }, [onSubmit]);

  const resolvedAmountCents = useMemo(
    () => (Number.isFinite(amountCents) && amountCents > 0 ? amountCents : parseAmountCents(amountLabel)),
    [amountCents, amountLabel]
  );

  // Apple Pay / Google Pay through the same server-verified Stripe PaymentIntent
  // path as the card form. The wallet only appears when the browser reports a
  // usable payment method; otherwise the card form remains the checkout.
  useEffect(() => {
    if (!stripe || resolvedAmountCents <= 0) return undefined;
    let active = true;
    let request = null;
    try {
      request = stripe.paymentRequest({
        country: 'US',
        currency: String(currency || 'usd').toLowerCase(),
        total: { label: amountLabel || 'Arvdoul purchase', amount: resolvedAmountCents },
        requestPayerName: true,
        requestPayerEmail: true,
      });
    } catch {
      return undefined;
    }
    const onPaymentMethod = async (event) => {
      setProcessing(true);
      try {
        await onSubmitRef.current(event.paymentMethod.id, {
          confirmCardPayment: (clientSecret) =>
            stripe.confirmCardPayment(clientSecret, { payment_method: event.paymentMethod.id }),
        });
        event.complete('success');
      } catch (err) {
        event.complete('fail');
        toast.error(err?.message || 'Payment failed. Please try again.');
      } finally {
        if (active) setProcessing(false);
      }
    };
    request.on('paymentmethod', onPaymentMethod);
    request.canMakePayment()
      .then((available) => {
        if (active && available) setPaymentRequest(request);
      })
      .catch(logIgnored('src/components/Shared/PaymentModal.jsx:canMakePayment'));
    return () => {
      active = false;
      try {
        request.off('paymentmethod', onPaymentMethod);
      } catch (err) {
        logIgnored('src/components/Shared/PaymentModal.jsx:offPaymentMethod')(err);
      }
    };
  }, [stripe, resolvedAmountCents, currency, amountLabel]);

  const cardOptions = {
    style: {
      base: {
        fontSize: '16px',
        color: isDark ? '#F8FAFC' : '#0F172A',
        '::placeholder': { color: isDark ? '#94A3B8' : '#64748B' },
      },
      invalid: { color: '#F87171' },
    },
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!stripe || !elements) return;
    setProcessing(true);
    try {
      // Real card → Stripe PaymentMethod (no raw card data touches our servers).
      const { error, paymentMethod } = await stripe.createPaymentMethod({
        type: 'card',
        card: elements.getElement(CardElement),
      });
      if (error) throw new Error(error.message);
      await onSubmit(paymentMethod.id, {
        confirmCardPayment: (clientSecret) => stripe.confirmCardPayment(clientSecret),
      });
    } catch (err) {
      toast.error(err?.message || 'Payment failed. Please try again.');
    } finally {
      setProcessing(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {paymentRequest && (
        <div className="space-y-3">
          <PaymentRequestButtonElement
            options={{ paymentRequest }}
            className="w-full"
          />
          <div className="flex items-center gap-3 text-[11px] uppercase tracking-wide text-arv-ink-muted">
            <span className="h-px flex-1 bg-arv-surface-secondary dark:bg-white/10" />
            <span>or pay with card</span>
            <span className="h-px flex-1 bg-arv-surface-secondary dark:bg-white/10" />
          </div>
        </div>
      )}
      <div className={cn(
        "rounded-xl border p-4",
        isDark ? "bg-white/[0.04] border-white/[0.12]" : "bg-arv-canvas-elevated border-arv-line"
      )}>
        <CardElement options={cardOptions} />
      </div>
      <div className={cn("flex items-center gap-2 text-xs", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
        <Lock className="w-3.5 h-3.5 shrink-0" />
        <span>Secured checkout — card details never touch Arvdoul servers.</span>
      </div>
      <div className="flex gap-3 pt-1">
        <button
          type="button"
          onClick={onCancel}
          disabled={processing}
          className={cn(
            "flex-1 min-h-[44px] py-3 rounded-xl font-semibold text-sm disabled:opacity-50 cursor-pointer",
            isDark ? "bg-white/10 text-onmedia hover:bg-white/15" : "bg-arv-surface-inset text-arv-ink hover:bg-[var(--arv-surface-pressed)]"
          )}
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={processing || !stripe}
          className="flex-1 min-h-[44px] py-3 rounded-xl text-onmedia font-bold text-sm disabled:opacity-50 flex items-center justify-center gap-2 shadow-lg cursor-pointer"
          style={{ background: BRAND_GRADIENT }}
        >
          {processing ? <Loader2 className="w-5 h-5 animate-spin" /> : <CreditCard className="w-5 h-5" />}
          {processing ? 'Processing…' : `Pay ${amountLabel}`}
        </button>
      </div>
    </form>
  );
}

export default function PaymentModal({ open, title, amountLabel, amountCents, currency = 'usd', onConfirm, onClose, onPaystack = null }) {
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  const { blurEnabled, motionEnabled } = useAdaptiveMaterial();

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose?.();
    if (open) window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={motionEnabled ? { opacity: 0 } : false}
          animate={{ opacity: 1 }}
          exit={motionEnabled ? { opacity: 0 } : { opacity: 1 }}
          transition={motionEnabled ? undefined : { duration: 0 }}
          className={cn(
            "fixed inset-0 z-[70] flex items-center justify-center p-4",
            blurEnabled ? "bg-black/75 backdrop-blur-sm" : "bg-black/80"
          )}
          onClick={onClose}
        >
          <motion.div
            initial={motionEnabled ? { scale: 0.94, y: 20 } : false}
            animate={{ scale: 1, y: 0 }}
            exit={motionEnabled ? { scale: 0.94, y: 20 } : { opacity: 1 }}
            transition={motionEnabled ? undefined : { duration: 0 }}
            className={cn(
              "w-full max-w-md rounded-2xl border p-6 shadow-2xl",
              isDark ? "bg-arv-surface-raised border-white/[0.14] text-onmedia" : "bg-white border-arv-line text-arv-ink"
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-5 gap-3">
              <h2 className="text-lg font-bold truncate">{title}</h2>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className={cn(
                  "min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full cursor-pointer",
                  isDark ? "hover:bg-white/10 text-arv-ink-muted hover:text-onmedia" : "hover:bg-[var(--arv-surface-hover)] text-arv-ink-secondary hover:text-arv-ink"
                )}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {!PUBLISHABLE_KEY ? (
              <div className="text-center py-4 space-y-4">
                <div className="w-12 h-12 mx-auto rounded-2xl bg-[color-mix(in_srgb,var(--arv-warning)_15%,transparent)] text-[var(--arv-warning)] flex items-center justify-center">
                  <Coins className="w-6 h-6" />
                </div>
                <div className="space-y-1.5">
                  <p className="text-[var(--arv-warning)] font-bold text-base">Card checkout unavailable right now</p>
                  <p className={cn("text-sm leading-relaxed", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
                    Coins are purchased credits used for gifts, tips and post boosts. Advertising placements never mint coins or XP.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full min-h-[44px] py-2.5 rounded-xl text-sm font-bold text-onmedia cursor-pointer"
                  style={{ background: BRAND_GRADIENT }}
                >
                  Got it
                </button>
              </div>
            ) : (
              <Elements stripe={stripePromise}>
                <CheckoutForm
                  amountLabel={amountLabel}
                  amountCents={amountCents}
                  currency={currency}
                  onSubmit={onConfirm}
                  onCancel={onClose}
                  isDark={isDark}
                />
              </Elements>
            )}

            {onPaystack && (
              <div className="mt-4 pt-4 border-t border-arv-line/60">
                <button
                  type="button"
                  onClick={() => onPaystack()}
                  className="w-full min-h-[44px] py-2.5 rounded-xl text-sm font-bold text-onmedia cursor-pointer hover:opacity-95 transition-opacity"
                  style={{ background: BRAND_GRADIENT }}
                >
                  Pay with Paystack (NGN)
                </button>
                <p className={cn("mt-2 text-[11px] text-center", isDark ? "text-arv-ink-muted" : "text-arv-ink-secondary")}>
                  Nigerian cards, bank transfer and USSD. Coins are credited only after server verification.
                </p>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

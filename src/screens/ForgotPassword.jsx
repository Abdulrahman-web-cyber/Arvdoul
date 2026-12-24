// src/screens/ForgotPassword.jsx

import { logger as __log } from '../utils/Logger.js';
import React, { useState, useEffect, useCallback } from "react";
import { Link } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { toast } from "sonner";
import { useAuth } from "../context/AuthContext.jsx";

const EmailInput = React.memo(({ value, onChange, error, disabled = false, onValidationChange = () => {} }) => {
  const [isFocused, setIsFocused] = useState(false);

  const validateEmail = useCallback((email) => {
    if (!email) return false;
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }, []);

  useEffect(() => {
    onValidationChange(validateEmail(value));
  }, [value, validateEmail, onValidationChange]);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className={`text-xs font-medium ${
          error ? 'text-[var(--arv-error)]'
          : isFocused || value ? 'text-[var(--arv-brand-violet)]'
          : 'text-arv-ink-secondary'
        }`}>
          Email Address <span className="text-[var(--arv-error)]">*</span>
        </label>
      </div>
      <div className="relative">
        <div className="absolute left-3 top-1/2 -translate-y-1/2 text-arv-ink-muted">
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 4.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
          </svg>
        </div>
        <input
          aria-label="Email Address"
          aria-invalid={error ? 'true' : undefined}
          autoComplete="email"
          inputMode="email"
          name="email"
          spellCheck={false}
          type="email"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setIsFocused(true)}
          onBlur={() => setIsFocused(false)}
          disabled={disabled}
          placeholder="you@example.com"
          className={`w-full pl-10 pr-10 py-3.5 rounded-xl border transition-all duration-200 text-sm ${
            error
              ? 'border-[var(--arv-error)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]'
              : isFocused
              ? 'border-[var(--arv-brand-violet)] ring-2 ring-[var(--arv-focus-ring)]'
              : 'border-arv-line bg-[var(--arv-surface-input)] hover:border-arv-line-strong'
          } text-arv-ink placeholder:text-arv-ink-muted ${
            disabled ? 'opacity-50 cursor-not-allowed' : ''
          }`}
          autoFocus
        />
        {value && !error && (
          <div className="absolute right-3 top-1/2 -translate-y-1/2">
            <motion.div
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              className="w-5 h-5 rounded-full bg-[var(--arv-success)] flex items-center justify-center"
            >
              <svg className="w-3 h-3 text-onmedia" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
              </svg>
            </motion.div>
          </div>
        )}
      </div>
      <AnimatePresence>
        {error && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
            <div role="alert" className="flex items-center gap-2 p-2 rounded-lg bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)]">
              <svg className="w-4 h-4 text-[var(--arv-error)]" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
              </svg>
              <span className="text-xs text-[var(--arv-error)] font-medium">{error}</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

const SuccessCard = React.memo(({ email, onBack }) => {
  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -20 }}
      className="text-center"
      role="status"
      aria-live="polite"
    >
      <motion.div
        initial={{ scale: 0 }}
        animate={{ scale: 1 }}
        transition={{ type: "spring", delay: 0.1 }}
        className="w-24 h-24 mx-auto mb-6 rounded-3xl bg-[var(--arv-success)] flex items-center justify-center shadow-2xl"
      >
        <svg className="w-12 h-12 text-onmedia" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 4.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
        </svg>
      </motion.div>
      <h2 className={`text-2xl font-bold mb-3 text-arv-ink`}>
        Check your inbox
      </h2>
      <p className={`text-sm mb-2 text-arv-ink-secondary`}>
        We've sent a password reset link to
      </p>
      <p className={`text-base font-semibold mb-6 text-arv-ink`}>
        {email}
      </p>
      <p className={`text-xs mb-8 text-arv-ink-muted`}>
        Didn't receive the email? Check your spam folder or <button type="button" onClick={onBack} className="text-[var(--arv-brand-violet)] hover:underline">try again</button>.
      </p>
      <button type="button"
        onClick={onBack}
        className="w-full py-3 rounded-xl font-medium text-sm transition-all bg-[var(--arv-surface-hover)] text-arv-ink-secondary hover:bg-[var(--arv-surface-selected)]"
      >
        Use a different email
      </button>
      <Link
        to="/login"
        className="block w-full py-3 mt-2 rounded-xl font-medium text-sm text-center text-[var(--arv-brand-violet)] hover:underline"
      >
        Back to Login
      </Link>
    </motion.div>
  );
});

export default function ForgotPasswordScreen() {
  const { sendPasswordResetEmail } = useAuth();
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [isEmailValid, setIsEmailValid] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [shakeCard, setShakeCard] = useState(false);

  const triggerShake = () => {
    setShakeCard(true);
    setTimeout(() => setShakeCard(false), 600);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (loading || !isEmailValid) return;

    setLoading(true);
    setError("");
    try {
      // Real Firebase password reset email
      const result = await sendPasswordResetEmail(email);
      if (result.success) {
        setIsSubmitted(true);
        toast.success("Password reset email sent! Check your inbox.");
      } else {
        throw new Error(result.error || "Failed to send reset email");
      }
    } catch (err) {
      __log.error("Forgot password error:", err);
      let errorMsg = err.message || "Failed to send reset email";
      if (err.code === 'auth/user-not-found') {
        errorMsg = "No account found with this email address.";
      } else if (err.code === 'auth/too-many-requests') {
        errorMsg = "Too many requests. Please try again later.";
      } else if (err.code === 'auth/invalid-email') {
        errorMsg = "Invalid email address.";
      }
      setError(errorMsg);
      toast.error(errorMsg);
      triggerShake();
    } finally {
      setLoading(false);
    }
  };

  const handleBack = () => {
    setIsSubmitted(false);
    setEmail("");
    setError("");
  };

  if (isSubmitted) {
    return (
      <div className={`h-[100dvh] flex flex-col bg-arv-canvas`}>
        <div className="flex-1 flex items-center justify-center p-4 overflow-hidden">
          <div className="w-full max-w-md mx-auto">
            <motion.div
              animate={shakeCard ? { x: [0, -10, 10, -10, 10, 0] } : {}}
              transition={{ duration: 0.5 }}
              className="rounded-3xl arv-glass-c p-8"
            >
              <SuccessCard email={email} onBack={handleBack} />
            </motion.div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`h-[100dvh] flex flex-col bg-arv-canvas`}>
      <div className="flex-1 flex items-center justify-center p-4 overflow-hidden">
        <div className="w-full max-w-md mx-auto">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
            className="w-full"
          >
            <motion.div
              animate={shakeCard ? { x: [0, -10, 10, -10, 10, 0] } : {}}
              transition={{ duration: 0.5 }}
              className="rounded-3xl arv-glass-c p-8"
            >
              <div className="text-center mb-8">
                <motion.div
                  initial={{ scale: 0, rotate: -180 }}
                  animate={{ scale: 1, rotate: 0 }}
                  transition={{ type: "spring", delay: 0.1 }}
                  className="w-20 h-20 mx-auto mb-4 rounded-2xl bg-arvdoul-gradient flex items-center justify-center shadow-lg"
                >
                  <svg className="w-10 h-10 text-onmedia" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                  </svg>
                </motion.div>
                <h1 className={`text-2xl font-bold mb-2 text-arv-ink`}>
                  Reset Password
                </h1>
                <p className={`text-sm text-arv-ink-secondary`}>
                  Enter your email address and we'll send you a link to reset your password.
                </p>
              </div>

              <form onSubmit={handleSubmit} className="space-y-6">
                <EmailInput
                  value={email}
                  onChange={setEmail}
                  error={error}
                  disabled={loading}
                  onValidationChange={setIsEmailValid}
                />

                <motion.button
                  type="submit"
                  disabled={loading || !isEmailValid}
                  whileHover={!loading && isEmailValid ? { scale: 1.02 } : {}}
                  whileTap={!loading && isEmailValid ? { scale: 0.98 } : {}}
                  className={`w-full py-3.5 rounded-xl font-bold text-sm transition-all ${
                    !loading && isEmailValid
                      ? 'bg-arvdoul-gradient text-onmedia shadow-lg hover:shadow-xl'
                      : 'bg-[var(--arv-surface-hover)] text-arv-ink-muted cursor-not-allowed'
                  }`}
                >
                  {loading ? (
                    <span className="flex items-center justify-center gap-2">
                      <span className="animate-spin w-4 h-4 border-2 border-white border-t-transparent rounded-full" />
                      Sending reset link...
                    </span>
                  ) : (
                    "Send Reset Link"
                  )}
                </motion.button>
              </form>

              <div className={`mt-6 pt-6 border-t border-arv-line`}>
                <Link
                  to="/login"
                  className="w-full flex items-center justify-center gap-2 text-sm font-medium text-[var(--arv-brand-violet)] hover:underline"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                  </svg>
                  Back to Login
                </Link>
              </div>
            </motion.div>

            <div className="mt-6 flex items-center justify-center gap-2 text-xs text-arv-ink-muted">
              <span>Encrypted in transit (TLS)</span>
              <span>•</span>
              <span>Protected by Firebase Auth</span>
            </div>
          </motion.div>
        </div>
      </div>
    </div>
  );
}
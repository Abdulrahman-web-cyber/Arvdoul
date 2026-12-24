// src/screens/ResetPassword.jsx

import { logger as __log } from '../utils/Logger.js';
import React, { useState, useEffect } from "react";
import { useNavigate, useSearchParams, Link } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { toast } from "sonner";
import { useAuth } from "../context/AuthContext.jsx";

const PasswordInput = React.memo(({ value, onChange, error, disabled = false, label, onValidChange, showStrength = true }) => {
  const [showPassword, setShowPassword] = useState(false);
  const [passwordStrength, setPasswordStrength] = useState(0);

  useEffect(() => {
    if (!value) {
      setPasswordStrength(0);
      if (onValidChange) onValidChange(false);
      return;
    }
    let strength = 0;
    if (value.length >= 8) strength += 25;
    if (/[a-z]/.test(value)) strength += 25;
    if (/[A-Z]/.test(value)) strength += 25;
    if (/[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(value)) strength += 25;
    setPasswordStrength(strength);
    if (onValidChange) onValidChange(strength === 100);
  }, [value, onValidChange]);

  const getBarColor = () => {
    if (passwordStrength === 100) return 'bg-[var(--arv-success)]';
    if (passwordStrength >= 75) return 'bg-[var(--arv-success)]';
    if (passwordStrength >= 50) return 'bg-[var(--arv-warning)]';
    if (passwordStrength >= 25) return 'bg-[var(--arv-warning)]';
    return 'bg-[var(--arv-error)]';
  };

  const checklistItems = [
    { label: "At least 8 characters", met: value?.length >= 8 },
    { label: "Lowercase letter", met: /[a-z]/.test(value) },
    { label: "Uppercase letter", met: /[A-Z]/.test(value) },
    { label: "Number or symbol", met: /[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(value) },
  ];

  const borderClass = error
    ? 'border-[var(--arv-error)] ring-1 ring-[color-mix(in_srgb,var(--arv-error)_50%,transparent)]'
    : 'border-arv-line focus:border-[var(--arv-brand-violet)] focus:ring-2 focus:ring-[var(--arv-focus-ring)]';

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className={`text-xs font-medium ${error ? 'text-[var(--arv-error)]' : 'text-arv-ink-secondary'}`}>
          {label} <span className="text-[var(--arv-error)]">*</span>
        </label>
      </div>
      <div className="relative">
        <div className="absolute left-3 top-1/2 -translate-y-1/2 text-arv-ink-muted">
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
          </svg>
        </div>
        <input
          aria-label={label}
          aria-invalid={error ? 'true' : undefined}
          autoComplete="new-password"
          name={label.toLowerCase().replace(/\s+/g, '-')}
          spellCheck={false}
          type={showPassword ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          className={`w-full pl-10 pr-10 py-3.5 rounded-xl border transition-all duration-200 text-sm bg-[var(--arv-surface-input)] text-arv-ink placeholder:text-arv-ink-muted ${borderClass} ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
        />
        <button
          type="button"
          onClick={() => setShowPassword(!showPassword)}
          disabled={disabled}
          aria-label={showPassword ? 'Hide password' : 'Show password'}
          aria-pressed={showPassword}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-arv-ink-muted hover:text-arv-ink-secondary dark:hover:text-arv-ink"
        >
          {showPassword ? (
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.878 9.878L6.59 6.59m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
            </svg>
          ) : (
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
            </svg>
          )}
        </button>
      </div>

      {value && showStrength && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs text-arv-ink-secondary">Password strength</span>
            <span role="status" aria-live="polite" className={`text-xs font-medium ${
              passwordStrength === 100 ? 'text-[var(--arv-success)]' :
              passwordStrength >= 75 ? 'text-[var(--arv-success)]' :
              passwordStrength >= 50 ? 'text-[var(--arv-warning)]' :
              passwordStrength >= 25 ? 'text-[var(--arv-warning)]' : 'text-[var(--arv-error)]'
            }`}>
              {passwordStrength === 100 ? 'Strong' : passwordStrength >= 75 ? 'Medium' : passwordStrength >= 50 ? 'Weak' : 'Very weak'}
            </span>
          </div>
          <div className="h-2 bg-[var(--arv-surface-hover)] rounded-full overflow-hidden">
            <motion.div
              className={`h-full ${getBarColor()} rounded-full`}
              initial={{ width: 0 }}
              animate={{ width: `${passwordStrength}%` }}
              transition={{ duration: 0.5 }}
            />
          </div>
          <div className="grid grid-cols-2 gap-1">
            {checklistItems.map((item) => (
              <div key={item.label} className="flex items-center gap-1 text-[10px]">
                <span className={`w-3 h-3 rounded-full flex items-center justify-center ${
                  item.met ? 'bg-[color-mix(in_srgb,var(--arv-success)_15%,transparent)] text-[var(--arv-success)]' : 'bg-arv-surface-inset text-arv-ink-muted dark:bg-arv-surface-inset dark:text-arv-ink-secondary'
                }`}>
                  {item.met ? '✓' : '·'}
                </span>
                <span className={item.met ? 'text-arv-ink-secondary' : 'text-arv-ink-muted'}>
                  {item.label}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <AnimatePresence>
        {error && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
            <div role="alert" className="flex items-center gap-2 p-2 rounded-lg bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)]">
              <svg className="w-4 h-4 text-[var(--arv-error)]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              <span className="text-xs text-[var(--arv-error)] font-medium">{error}</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

export default function ResetPasswordScreen() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { confirmPasswordReset } = useAuth();

  const [actionCode, setActionCode] = useState(null);
  const [verifying, setVerifying] = useState(true);
  const [verificationError, setVerificationError] = useState(null);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [isPasswordValid, setIsPasswordValid] = useState(false);
  const [error, setError] = useState("");
  const [shakeCard, setShakeCard] = useState(false);
  const [resetSuccess, setResetSuccess] = useState(false);

  useEffect(() => {
    const code = searchParams.get('oobCode');
    if (!code) {
      setVerificationError("Invalid or missing reset link. Please request a new password reset.");
      setVerifying(false);
      return;
    }
    setActionCode(code);
    setVerifying(false);
  }, [searchParams]);

  const triggerShake = () => {
    setShakeCard(true);
    setTimeout(() => setShakeCard(false), 600);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (loading || !actionCode) return;

    if (newPassword !== confirmPassword) {
      setError("Passwords do not match");
      toast.error("Passwords do not match");
      triggerShake();
      return;
    }
    if (!isPasswordValid) {
      setError("Password is too weak. Please meet all requirements.");
      toast.error("Password is too weak. Please meet all requirements.");
      triggerShake();
      return;
    }

    setLoading(true);
    setError("");
    try {
      const result = await confirmPasswordReset(actionCode, newPassword);
      if (result.success) {
        setResetSuccess(true);
        toast.success("Password reset successful! Redirecting to login...");
        setTimeout(() => {
          navigate("/login", { replace: true, state: { passwordResetSuccess: true } });
        }, 2000);
      } else {
        throw new Error(result.error || "Failed to reset password");
      }
    } catch (err) {
      __log.error("Reset password error:", err);
      let errorMsg = err.message || "Failed to reset password";
      if (err.code === 'auth/expired-action-code') {
        errorMsg = "Reset link has expired. Please request a new one.";
      } else if (err.code === 'auth/invalid-action-code') {
        errorMsg = "Invalid reset link. Please request a new one.";
      } else if (err.code === 'auth/weak-password') {
        errorMsg = "Password is too weak. Please choose a stronger password.";
      } else if (err.code === 'auth/user-disabled') {
        errorMsg = "This account has been disabled.";
      }
      setError(errorMsg);
      toast.error(errorMsg);
      triggerShake();
    } finally {
      setLoading(false);
    }
  };

  if (verifying) {
    return (
      <div className={`min-h-[100dvh] flex items-center justify-center p-4 bg-arv-canvas`}>
        <div className="text-center">
          <div className="w-16 h-16 border-4 border-[var(--arv-brand-violet)] border-t-transparent rounded-full animate-spin mx-auto mb-4" />
          <p className="text-arv-ink-secondary">Verifying reset link...</p>
        </div>
      </div>
    );
  }

  if (verificationError) {
    return (
      <div className={`min-h-[100dvh] flex items-center justify-center p-4 bg-arv-canvas`}>
        <div className={`max-w-md w-full rounded-3xl border backdrop-blur shadow-2xl p-8 bg-arv-surface-raised border-arv-line`}>
          <div className="text-center">
            <div className="w-20 h-20 mx-auto mb-6 rounded-2xl bg-[color-mix(in_srgb,var(--arv-error)_20%,transparent)] flex items-center justify-center">
              <svg className="w-10 h-10 text-[var(--arv-error)]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <h2 className={`text-xl font-bold mb-3 text-arv-ink`}>
              Invalid Reset Link
            </h2>
            <p className={`text-sm mb-6 text-arv-ink-secondary`}>
              {verificationError}
            </p>
            <Link
              to="/forgot-password"
              className="inline-block w-full py-3 rounded-xl bg-arvdoul-gradient text-onmedia font-medium text-center"
            >
              Request New Reset Link
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (resetSuccess) {
    return (
      <div className={`min-h-[100dvh] flex items-center justify-center p-4 bg-arv-canvas`}>
        <div className="text-center">
          <motion.div
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            className="w-20 h-20 mx-auto mb-6 rounded-full bg-[var(--arv-success)] flex items-center justify-center shadow-2xl"
          >
            <svg className="w-10 h-10 text-onmedia" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
          </motion.div>
          <h2 className={`text-2xl font-bold mb-2 text-arv-ink`}>
            Password Reset Successful!
          </h2>
          <p className={`text-sm text-arv-ink-secondary`}>
            Redirecting you to login...
          </p>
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
              className={`rounded-3xl border backdrop-blur shadow-2xl p-8 bg-arv-surface-raised border-arv-line`}
            >
              <div className="text-center mb-6">
                <motion.div
                  initial={{ scale: 0, rotate: -180 }}
                  animate={{ scale: 1, rotate: 0 }}
                  transition={{ type: "spring", delay: 0.1 }}
                  className="w-20 h-20 mx-auto mb-4 rounded-2xl bg-[var(--arv-success)] flex items-center justify-center shadow-lg"
                >
                  <svg className="w-10 h-10 text-onmedia" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
                  </svg>
                </motion.div>
                <h1 className={`text-2xl font-bold mb-2 text-arv-ink`}>
                  Create New Password
                </h1>
                <p className={`text-sm text-arv-ink-secondary`}>
                  Choose a strong password for your account.
                </p>
              </div>

              <form onSubmit={handleSubmit} className="space-y-5">
                <PasswordInput
                  label="New Password"
                  value={newPassword}
                  onChange={(value) => {
                    setNewPassword(value);
                    if (error) setError("");
                  }}
                  error={error && error !== "Passwords do not match" ? error : ""}
                  disabled={loading}
                  onValidChange={setIsPasswordValid}
                />

                <PasswordInput
                  label="Confirm Password"
                  value={confirmPassword}
                  onChange={(value) => {
                    setConfirmPassword(value);
                    if (error) setError("");
                  }}
                  error={newPassword !== confirmPassword && confirmPassword ? "Passwords do not match" : ""}
                  disabled={loading}
                  showStrength={false}
                />

                <motion.button
                  type="submit"
                  disabled={loading || !isPasswordValid || !newPassword || newPassword !== confirmPassword}
                  whileHover={!loading && isPasswordValid && newPassword === confirmPassword ? { scale: 1.02 } : {}}
                  whileTap={!loading && isPasswordValid && newPassword === confirmPassword ? { scale: 0.98 } : {}}
                  className={`w-full py-3.5 rounded-xl font-bold text-sm transition-all ${
                    !loading && isPasswordValid && newPassword === confirmPassword
                      ? 'bg-arvdoul-gradient text-onmedia shadow-lg hover:shadow-xl'
                      : 'bg-[var(--arv-surface-hover)] text-arv-ink-muted cursor-not-allowed'
                  }`}
                >
                  {loading ? (
                    <span className="flex items-center justify-center gap-2">
                      <span className="animate-spin w-4 h-4 border-2 border-white border-t-transparent rounded-full" />
                      Resetting password...
                    </span>
                  ) : (
                    "Reset Password"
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
              <span>🔒</span>
              <span>Encrypted in transit (TLS)</span>
              <span>•</span>
              <span>🛡️</span>
              <span>Protected by Firebase Auth</span>
            </div>
          </motion.div>
        </div>
      </div>
    </div>
  );
}
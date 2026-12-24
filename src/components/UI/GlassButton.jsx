// src/components/UI/GlassButton.jsx

import { memo, useMemo } from "react";
import { motion } from 'framer-motion';
import { useTheme } from '../../context/ThemeContext';
import LoadingSpinner from '../Shared/LoadingSpinner';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';

/**
 * @param {Object} props
 * @param {string} props.variant - Button style: 'gradient' | 'glass' | 'outline' | 'solid'
 * @param {string} props.size - Button size: 'sm' | 'md' | 'lg'
 * @param {boolean} props.loading - Show loading spinner
 * @param {boolean} props.disabled - Disable button
 * @param {string} props.color - Gradient color direction
 */
const GlassButton = memo(({
  children,
  variant = 'gradient',
  size = 'md',
  loading = false,
  disabled = false,
  icon: Icon,
  iconPosition = 'left',
  className = '',
  onClick,
  type = 'button',
  ...props
}) => {
  const { glass, spring } = useTheme();
  const { motionEnabled, blurEnabled, tier } = useAdaptiveMaterial();

  // Size configurations
  const sizeConfig = useMemo(() => {
    const sizes = {
      sm: {
        padding: 'px-3.5',
        minHeight: 'min-h-[var(--arv-size-button-sm)]',
        text: 'text-[13px]',
        icon: 'w-4 h-4',
        gap: 'gap-1.5',
      },
      md: {
        padding: 'px-5',
        minHeight: 'min-h-[var(--arv-size-button-md)]',
        text: 'text-sm',
        icon: 'w-5 h-5',
        gap: 'gap-2',
      },
      lg: {
        padding: 'px-7',
        minHeight: 'min-h-[var(--arv-size-button-lg)]',
        text: 'text-base',
        icon: 'w-6 h-6',
        gap: 'gap-2.5',
      },
    };
    return sizes[size] || sizes.md;
  }, [size]);

  // Variant styles
  const variantStyles = useMemo(() => {
    const variants = {
      gradient: {
        base: 'bg-arvdoul-gradient text-onmedia font-semibold border border-white/15',
        hover: 'hover:brightness-105',
        active: 'active:scale-[0.98]',
      },
      glass: {
        base: blurEnabled && tier === 'liquid'
          ? `${glass.medium} font-medium text-arv-ink`
          : 'bg-[var(--arv-surface-input)] border border-arv-line text-arv-ink font-medium',
        hover: 'hover:bg-[var(--arv-surface-hover)]',
        active: 'active:scale-[0.98]',
      },
      outline: {
        base: 'border border-[color-mix(in_srgb,var(--arv-brand-violet)_60%,transparent)] text-[var(--arv-brand-violet)] bg-[var(--arv-surface-selected)] font-medium',
        hover: 'hover:border-[var(--arv-brand-violet)] hover:bg-[var(--arv-surface-hover)]',
        active: 'active:scale-[0.98]',
      },
      solid: {
        base: 'bg-[var(--arv-text-primary)] text-[var(--arv-canvas)] font-semibold',
        hover: 'hover:opacity-90',
        active: 'active:scale-[0.98]',
      },
    };
    return variants[variant] || variants.gradient;
  }, [variant, glass, blurEnabled, tier]);

  // Combine all styles
  const buttonClass = useMemo(() => [
    'relative',
    'inline-flex',
    'items-center',
    'justify-center',
    'rounded-xl',
    'transition-[transform,background-color,border-color,filter]',
    'duration-150',
    'focus-visible:outline-none',
    'focus-visible:ring-2',
    'focus-visible:ring-[var(--arv-focus-ring)]',
    'focus-visible:ring-offset-2',
    'focus-visible:ring-offset-[var(--arv-canvas)]',
    sizeConfig.padding,
    sizeConfig.minHeight,
    sizeConfig.text,
    sizeConfig.gap,
    variantStyles.base,
    variantStyles.hover,
    variantStyles.active,
    disabled || loading ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer',
    className,
  ].filter(Boolean).join(' '), [
    sizeConfig,
    variantStyles,
    disabled,
    loading,
    className,
  ]);

  // Animation config
  const animationProps = useMemo(() => ({
    whileHover: disabled || loading || !motionEnabled ? {} : { scale: 1.01 },
    whileTap: disabled || loading || !motionEnabled ? {} : { scale: 0.98 },
    transition: motionEnabled ? spring.button : { duration: 0 },
  }), [disabled, loading, motionEnabled, spring.button]);

  return (
    <motion.button
      {...animationProps}
      data-material-tier={tier}
      type={type}
      className={buttonClass}
      onClick={disabled || loading ? undefined : onClick}
      disabled={disabled || loading}
      aria-busy={loading}
      aria-disabled={disabled || loading}
      {...props}
    >
      {/* Loading spinner */}
      {loading && (
        <LoadingSpinner 
          size={size === 'lg' ? 24 : size === 'md' ? 20 : 16} 
          color="light"
        />
      )}

      {/* Icon (left) */}
      {!loading && Icon && iconPosition === 'left' && (
        <Icon className={sizeConfig.icon} />
      )}

      {/* Content */}
      {!loading && children}

      {/* Icon (right) */}
      {!loading && Icon && iconPosition === 'right' && (
        <Icon className={sizeConfig.icon} />
      )}
    </motion.button>
  );
});

GlassButton.displayName = 'GlassButton';

export default GlassButton;

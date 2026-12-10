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
  const { isDark, glass, spring } = useTheme();
  const { motionEnabled, blurEnabled, tier } = useAdaptiveMaterial();

  // Size configurations
  const sizeConfig = useMemo(() => {
    const sizes = {
      sm: {
        padding: 'px-3 py-1.5',
        text: 'text-xs',
        icon: 'w-4 h-4',
        gap: 'gap-1.5',
      },
      md: {
        padding: 'px-5 py-2.5',
        text: 'text-sm',
        icon: 'w-5 h-5',
        gap: 'gap-2',
      },
      lg: {
        padding: 'px-7 py-3.5',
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
        base: `bg-arvdoul-gradient text-white font-semibold ${isDark ? 'shadow-md shadow-black/35' : 'shadow-sm shadow-black/15'}`,
        hover: 'hover:brightness-110 hover:shadow-xl',
        active: 'active:scale-95',
      },
      glass: {
        base: blurEnabled && tier === 'liquid'
          ? `${glass.medium} font-medium ${isDark ? 'text-white' : 'text-slate-900'}`
          : `${isDark ? 'bg-[#0E173F] border border-white/15 text-white' : 'bg-white border border-slate-200 shadow-sm text-slate-900'} font-medium`,
        hover: isDark ? 'hover:bg-white/15' : 'hover:bg-black/5',
        active: 'active:scale-95',
      },
      outline: {
        base: `border-2 font-medium ${isDark ? 'border-purple-500/50 text-purple-300 bg-purple-500/10' : 'border-arvdoul-purple/50 text-arvdoul-purple bg-purple-50'}`,
        hover: isDark ? 'hover:bg-purple-500/20 hover:border-purple-400' : 'hover:bg-purple-100/80 hover:border-arvdoul-purple',
        active: 'active:scale-95',
      },
      solid: {
        base: `${isDark ? 'bg-white/10 text-white' : 'bg-gray-900 text-white'} font-semibold`,
        hover: `${isDark ? 'hover:bg-white/20' : 'hover:bg-gray-800'}`,
        active: 'active:scale-95',
      },
    };
    return variants[variant] || variants.gradient;
  }, [variant, isDark, glass, blurEnabled, tier]);

  // Combine all styles
  const buttonClass = useMemo(() => [
    'relative',
    'inline-flex',
    'items-center',
    'justify-center',
    'rounded-2xl',
    'transition-all',
    'duration-200',
    'focus:outline-none',
    'focus:ring-2',
    'focus:ring-arvdoul-purple',
    'focus:ring-offset-2',
    sizeConfig.padding,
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
    whileHover: disabled || loading || !motionEnabled ? {} : { scale: 1.02 },
    whileTap: disabled || loading || !motionEnabled ? {} : { scale: 0.95 },
    transition: motionEnabled ? spring.button : { duration: 0 },
  }), [disabled, loading, motionEnabled, spring.button]);

  return (
    <motion.button
      {...animationProps}
      data-material-tier={tier}
      type={type}
      className={buttonClass}
      style={
        variant === 'gradient' && !disabled && !loading
          ? {
              boxShadow: isDark
                ? '0 10px 26px rgba(2, 4, 18, 0.38), inset 0 1px 0 rgba(255, 255, 255, 0.24)'
                : '0 8px 22px rgba(17, 24, 39, 0.16), inset 0 1px 0 rgba(255, 255, 255, 0.34)',
            }
          : undefined
      }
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

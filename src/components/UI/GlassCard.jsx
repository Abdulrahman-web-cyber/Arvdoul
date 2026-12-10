// src/components/UI/GlassCard.jsx

import { memo, useMemo } from "react";
import { motion } from 'framer-motion';
import { useTheme } from '../../context/ThemeContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';

/**
 * @param {Object} props
 * @param {string} props.size - Glass size: 'sm' | 'md' | 'lg' | 'xl'
 * @param {boolean} props.glow - Enable gradient glow
 * @param {boolean} props.hoverable - Enable hover effect
 * @param {string} props.className - Additional classes
 */
const GlassCard = memo(({
  children,
  size = 'md',
  glow = false,
  hoverable = true,
  className = '',
  onClick,
  disabled = false,
  ...props
}) => {
  const { isDark, glass, spring, colors } = useTheme();
  const { motionEnabled, blurEnabled, tier } = useAdaptiveMaterial();

  // Generate glass classes (crisp elevated opaque cards on low-end / Lite Mode)
  const glassClass = useMemo(() => {
    if (!blurEnabled || tier !== 'liquid') {
      return isDark
        ? 'bg-[#080F2E] border border-white/12 text-white'
        : 'bg-white border border-slate-200/90 text-slate-900';
    }
    const sizeMap = {
      sm: glass.small,
      md: glass.medium,
      lg: glass.large,
      xl: glass.ultra,
    };
    return sizeMap[size] || glass.medium;
  }, [size, glass, blurEnabled, tier, isDark]);

  // Generate shadow classes (avoid massive spread shadows on software rasterizers)
  const shadowClass = useMemo(() => {
    if (!blurEnabled || tier !== 'liquid') {
      return isDark ? 'shadow-md shadow-black/40' : 'shadow-sm shadow-slate-900/10';
    }
    if (glow) {
      return isDark
        ? 'shadow-2xl'
        : 'shadow-[0_20px_60px_rgba(0,0,0,0.08)] hover:shadow-[0_28px_80px_rgba(0,0,0,0.12)]';
    }
    return colors.shadow.card;
  }, [glow, colors.shadow.card, isDark, blurEnabled, tier]);

  // Animation variants
  const motionProps = useMemo(() => (motionEnabled ? {
    initial: { opacity: 0, y: 20 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0, y: -10 },
    transition: spring.card,
  } : {
    initial: false,
    animate: { opacity: 1, y: 0 },
    transition: { duration: 0 },
  }), [motionEnabled, spring.card]);

  return (
    <motion.div
      {...motionProps}
      whileHover={hoverable && !disabled && motionEnabled ? { scale: 1.02, y: -4 } : {}}
      whileTap={hoverable && !disabled && motionEnabled ? { scale: 0.98 } : {}}
      data-material-tier={tier}
      className={`
        ${glassClass}
        ${shadowClass}
        rounded-3xl
        ${hoverable ? 'cursor-pointer' : ''}
        ${disabled ? 'opacity-50 cursor-not-allowed' : ''}
        ${className}
      `}
      onClick={disabled ? undefined : onClick}
      onKeyDown={onClick && !disabled ? (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick(e);
        }
      } : undefined}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick && !disabled ? 0 : undefined}
      aria-disabled={disabled}
      style={
        glow && isDark
          ? { boxShadow: '0 24px 64px rgba(2, 4, 18, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.12)' }
          : undefined
      }
      {...props}
    >
      {children}
    </motion.div>
  );
});

GlassCard.displayName = 'GlassCard';

export default GlassCard;

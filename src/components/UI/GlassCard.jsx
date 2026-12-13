// src/components/UI/GlassCard.jsx

import { memo, useMemo } from "react";
import { motion } from 'framer-motion';
import { useTheme } from '../../context/ThemeContext';
import { useAdaptiveMaterial } from '../../hooks/useAdaptiveMaterial.js';

/**
 * @param {Object} props
 * @param {string} props.size - Glass size: 'sm' | 'md' | 'lg' | 'xl'
 * @param {boolean} props.hoverable - Enable hover effect
 * @param {string} props.className - Additional classes
 */
const MATERIAL_CLASS_MAP = {
  a: 'arv-glass-a',
  b: 'arv-glass-b',
  c: 'arv-glass-c',
  d: 'arv-glass-d',
  e: 'arv-glass-e',
  f: 'arv-glass-f',
};

const GlassCard = memo(({
  children,
  size = 'md',
  materialLevel = 'c',
  hoverable = true,
  className = '',
  onClick,
  disabled = false,
  ...props
}) => {
  const { isDark, glass, spring } = useTheme();
  const { motionEnabled, blurEnabled, tier } = useAdaptiveMaterial();

  // Generate glass classes (crisp elevated opaque cards on low-end / Lite Mode)
  const glassClass = useMemo(() => {
    if (!blurEnabled || tier !== 'liquid') {
      return isDark
        ? 'bg-[#080F2E] border border-white/12 text-white'
        : 'bg-white border border-slate-200/90 text-slate-900';
    }
    const levelClass = MATERIAL_CLASS_MAP[String(materialLevel).toLowerCase()];
    if (levelClass) return levelClass;
    const sizeMap = {
      sm: glass.small,
      md: glass.medium,
      lg: glass.large,
      xl: glass.ultra,
    };
    return sizeMap[size] || glass.medium;
  }, [size, materialLevel, glass, blurEnabled, tier, isDark]);

  // Physical liquid glass elevation + optical rim highlight
  const shadowClass = useMemo(() => {
    if (!blurEnabled || tier !== 'liquid') {
      return isDark ? 'shadow-md shadow-black/40' : 'shadow-sm shadow-slate-900/10';
    }
    return isDark
      ? 'shadow-xl shadow-black/40 ring-1 ring-inset ring-white/[0.12]'
      : 'shadow-md shadow-slate-900/12 ring-1 ring-inset ring-white/80';
  }, [isDark, blurEnabled, tier]);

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
      whileHover={hoverable && !disabled && motionEnabled ? { scale: 1.015, y: -2 } : {}}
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
      {...props}
    >
      {children}
    </motion.div>
  );
});

GlassCard.displayName = 'GlassCard';

export default GlassCard;

import React, { useEffect } from "react";
import PropTypes from "prop-types";
import { motion, useAnimation, useReducedMotion } from "framer-motion";
import { useTheme } from "@context/ThemeContext";
import { useInView } from "react-intersection-observer";
import { tokens } from "../../design-system/tokens.js";

const SIZE_PRESETS = {
  xs: 16,
  sm: 22,
  md: 32,
  lg: 44,
  xl: 56,
};

function resolveNumericSize(size) {
  if (typeof size === "number" && Number.isFinite(size) && size > 0) {
    return size;
  }
  if (typeof size === "string") {
    const key = size.trim().toLowerCase();
    if (key in SIZE_PRESETS) return SIZE_PRESETS[key];
    const parsed = Number.parseFloat(key);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 44;
}

const LoadingSpinner = React.memo(
  ({
    size = 60,
    color = "primary",
    dotCount = 16,
    speed = "normal",
    trailEffect = false,
    ariaLabel = "Loading...",
  }) => {
    const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
    const resolvedIsDark = typeof ctxIsDark === 'boolean'
      ? ctxIsDark
      : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
    const resolvedTone = resolvedIsDark ? 'dark' : 'light';
    const controls = useAnimation();
    const prefersReducedMotion = useReducedMotion();
    const [ref, inView] = useInView({ threshold: 0.1 });

    useEffect(() => {
      if (inView) controls.start("animate");
      else controls.start("initial");
    }, [controls, inView]);

    const colorSchemes = {
      primary: { light: tokens.color.brand.violet, dark: tokens.color.brand.violet },
      purple: { light: tokens.color.brand.violet, dark: tokens.color.brand.violet },
      secondary: { light: tokens.color.brand.indigo, dark: tokens.color.brand.indigo },
      blue: { light: tokens.color.brand.blue, dark: tokens.color.brand.blue },
      success: { light: tokens.color.semantic.successLight, dark: tokens.color.semantic.success },
      warning: { light: tokens.color.semantic.warningLight, dark: tokens.color.semantic.warning },
      danger: { light: tokens.color.semantic.errorLight, dark: tokens.color.semantic.error },
      light: { light: "rgba(0,0,0,0.35)", dark: "rgba(255,255,255,0.75)" },
      white: { light: "#FFFFFF", dark: "#FFFFFF" },
      dark: { light: "#111827", dark: "#FFFFFF" },
    };

    const spinnerColor =
      colorSchemes[color]?.[resolvedTone] || color || tokens.color.brand.violet;

    const numericSize = resolveNumericSize(size);
    const safeDotCount = Math.max(6, Math.min(24, Number(dotCount) || 12));
    const dotSize = Math.max(2, numericSize * 0.14);
    const radius = Math.max(4, numericSize / 2 - dotSize / 2);
    const center = numericSize / 2;
    const dots = Array.from({ length: safeDotCount });

    const speedConfig = { slow: 1.2, normal: 0.8, fast: 0.5, ultra: 0.3 };
    const duration = speedConfig[speed] || 0.8;

    const getTrailOpacity = (index) => {
      if (!trailEffect) return 1;
      const step = 1 / safeDotCount;
      return Math.max(0.25, 1 - index * step);
    };

    return (
      <div
        ref={ref}
        className="relative inline-block shrink-0"
        style={{ width: numericSize, height: numericSize }}
        aria-label={ariaLabel}
        role="status"
      >
        {dots.map((_, i) => {
          const angle = (360 / safeDotCount) * i;
          const x = radius * Math.cos((angle * Math.PI) / 180);
          const y = radius * Math.sin((angle * Math.PI) / 180);

          return (
            <motion.div
              key={i}
              className="absolute rounded-full"
              style={{
                width: dotSize,
                height: dotSize,
                backgroundColor: spinnerColor,
                top: center + y - dotSize / 2,
                left: center + x - dotSize / 2,
                opacity: prefersReducedMotion ? Math.max(0.3, (i + 1) / safeDotCount) : getTrailOpacity(i),
              }}
              initial={prefersReducedMotion ? false : { scale: 0.55, opacity: 0.3 }}
              animate={prefersReducedMotion ? { scale: 1 } : { scale: [0.55, 1, 0.55], opacity: [0.3, 1, 0.3] }}
              transition={
                prefersReducedMotion
                  ? { duration: 0 }
                  : {
                      repeat: Infinity,
                      duration,
                      delay: (i * duration) / safeDotCount,
                      ease: "easeInOut",
                    }
              }
            />
          );
        })}
      </div>
    );
  }
);

LoadingSpinner.propTypes = {
  size: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
  color: PropTypes.string,
  dotCount: PropTypes.number,
  speed: PropTypes.oneOf(["slow", "normal", "fast", "ultra"]),
  trailEffect: PropTypes.bool,
  ariaLabel: PropTypes.string,
};

export default LoadingSpinner;
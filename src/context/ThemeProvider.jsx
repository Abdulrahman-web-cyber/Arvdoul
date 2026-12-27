// src/context/ThemeProvider.jsx

import { logIgnored } from '../utils/logIgnored.js';
import { logger as __log } from '../utils/Logger.js';
import { createContext, useContext, useState, useEffect, useCallback, useMemo, memo } from "react";
import { BRAND_GRADIENT, tokens } from "../design-system/tokens.js";
import { LIGHT_THEME, DARK_THEME } from "./themePalettes.js";

/**
 * ARVDOUL DNA Gradient - The signature gradient used throughout the platform
 */
export const ARVDOUL_GRADIENT = BRAND_GRADIENT;
export const ARVDOUL_GRADIENT_CSS = {
  background: BRAND_GRADIENT
};

/**
 * ARVDOUL Brand Colors
 */
export const ARVDOUL_COLORS = {
  primary: {
    purple: tokens.color.brand.violet,
    violet: tokens.color.brand.indigo,
    blue: tokens.color.brand.blue,
    cyan: tokens.color.brand.cyan,
  },
  gradient: [tokens.color.brand.violet, tokens.color.brand.indigo, tokens.color.brand.blue, tokens.color.brand.cyan],
};

/**
 * Spacing Scale - derived from the design-system tokens so a screen cannot
 * receive a second, drifting spacing rhythm through context.
 */
export const SPACING = Object.freeze({
  '2xs': tokens.spacing['2xs'],
  xs: tokens.spacing.xs,
  sm: tokens.spacing.sm,
  12: tokens.spacing['12'],
  md: tokens.spacing.md,
  20: tokens.spacing['20'],
  lg: tokens.spacing.lg,
  xl: tokens.spacing.xl,
  40: tokens.spacing['40'],
  '2xl': tokens.spacing['2xl'],
  '3xl': tokens.spacing['3xl'],
});

/**
 * Border Radius Scale - derived from the same token source.
 */
export const RADIUS = Object.freeze({
  sm: tokens.radius.sm,
  md: tokens.radius.md,
  lg: tokens.radius.lg,
  xl: tokens.radius.xl,
  '2xl': tokens.radius['2xl'],
  modal: tokens.radius.modal,
  sheet: tokens.radius.sheet,
  full: tokens.radius.full,
});




/**
 * Spring Animation Configurations
 */
export const SPRING_CONFIG = {
  // Card animations - subtle bounce
  card: {
    type: 'spring',
    damping: 25,
    stiffness: 300,
    mass: 0.8,
  },
  // Button animations - quick response
  button: {
    type: 'spring',
    damping: 20,
    stiffness: 400,
    mass: 0.5,
  },
  // Bottom sheet animations - smooth glide
  bottomSheet: {
    type: 'spring',
    damping: 30,
    stiffness: 200,
    mass: 1,
  },
  // Like animation - punchy pop
  like: {
    type: 'spring',
    damping: 10,
    stiffness: 500,
    mass: 0.3,
  },
  // General purpose - balanced
  general: {
    type: 'spring',
    damping: 20,
    stiffness: 300,
    mass: 0.8,
  },
};

/**
 * Easing Configurations
 */
export const EASING = {
  easeInOut: [0.4, 0, 0.2, 1],
  easeOut: [0, 0, 0.2, 1],
  easeIn: [0.4, 0, 1, 1],
  spring: [0.175, 0.885, 0.32, 1.275],
};

/**
 * Animation Durations
 */
export const DURATION = Object.freeze({
  instant: 0,
  fast: tokens.motion.duration.fast,
  normal: tokens.motion.duration.base,
  slow: tokens.motion.duration.slow,
  slower: tokens.motion.duration.enter,
});

const ThemeContext = createContext(null);

/**
 * useTheme - theme hook with full ARVDOUL design system
 * 
 * @returns {Object} Theme context with all utilities
 * 
 * @example
 * const { theme, isDark, colors, glass, spacing, spring, gradient } = useTheme();
 */
export const useTheme = () => {
  const context = useContext(ThemeContext);
  
  if (!context) {
    __log.warn("useTheme must be used within ThemeProvider");
    return getDefaultTheme();
  }
  
  return context;
};

/**
 * Get default theme for when outside provider
 */
const getDefaultTheme = () => ({
  theme: 'light',
  systemTheme: 'light',
  resolvedTheme: 'light',
  isDark: false,
  toggleTheme: () => {},
  setTheme: () => {},
  colors: LIGHT_THEME.colors,
  glass: LIGHT_THEME.glass,
  spacing: SPACING,
  radius: RADIUS,
  spring: SPRING_CONFIG,
  easing: EASING,
  duration: DURATION,
  gradient: ARVDOUL_GRADIENT,
  surfaces: tokens.color.surface,
  type: tokens.typography.roles,
  sizing: tokens.sizing,
  border: tokens.border,
  opacity: tokens.opacity,
  layout: tokens.layout,
  tokenVersion: tokens.version,
});

/**
 * Safe localStorage access - sandboxed iframes (previews, embedded webviews)
 * can throw SecurityError on ANY storage access. A crash here would unmount
 * the entire app (ThemeProvider has no error boundary above it), which used
 * to present as a blank screen or the intro glitch. Never throw on storage.
 */
function safeStorageGet(key) {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function safeStorageSet(key, value) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, value);
  } catch (error) { logIgnored('src/context/ThemeProvider.jsx:182')(error);
    /* storage blocked - theme just won't persist */
  }
}

/**
 * ThemeProvider - theme provider with ARVDOUL design system
 */
export const ThemeProvider = memo(({ children }) => {
  const [theme, setThemeState] = useState(() => {
    if (typeof window !== 'undefined') {
      const saved = safeStorageGet('theme');
      if (saved === 'light' || saved === 'dark' || saved === 'midnight' || saved === 'system') {
        return saved;
      }
    }
    return 'light';
  });

  const [systemTheme, setSystemTheme] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'light';
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });
  // Detect system theme changes (guarded: matchMedia may be missing in
  // embedded webviews - the global polyfill covers it, this is belt+braces)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    
    const handleChange = (e) => {
      setSystemTheme(e.matches ? 'dark' : 'light');
    };

    handleChange(mediaQuery);
    
    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    } else {
      mediaQuery.addListener(handleChange);
      return () => mediaQuery.removeListener(handleChange);
    }
  }, []);

  // Calculate resolved theme
  const resolvedTheme = theme === 'system' ? systemTheme : theme;
  const isDark = resolvedTheme === 'dark' || resolvedTheme === 'midnight';

  // Get current theme config
  const currentTheme = isDark ? DARK_THEME : LIGHT_THEME;

  // Apply theme to document
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const root = document.documentElement;
    root.classList.remove('light', 'dark', 'midnight');
    if (resolvedTheme === 'midnight') {
      root.classList.add('dark', 'midnight');
    } else {
      root.classList.add(resolvedTheme);
    }
    safeStorageSet('theme', theme);
    
    // Apply CSS custom properties for easy access
    root.style.setProperty('--arvdoul-primary', ARVDOUL_COLORS.primary.purple);
    root.style.setProperty('--arvdoul-gradient', ARVDOUL_GRADIENT);

    // Keep the browser chrome in step with the canvas. index.html ships the
    // dark token (var(--arv-canvas)); without this the address bar / status bar stayed
    // near-black in light mode. `theme-color` is the documented way to tint it.
    const canvas = resolvedTheme === 'light'
      ? tokens.color.bg.light
      : tokens.color.bg.dark;
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'theme-color');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', canvas);
  }, [theme, resolvedTheme]);

  // Update theme
  const setTheme = useCallback((newTheme) => {
    if (newTheme === 'light' || newTheme === 'dark' || newTheme === 'midnight' || newTheme === 'system') {
      setThemeState(newTheme);
    }
  }, []);

  // Toggle theme
  const toggleTheme = useCallback(() => {
    setThemeState(current => {
      if (current === 'light') return 'dark';
      if (current === 'dark' || current === 'midnight') return 'light';
      return systemTheme === 'light' ? 'dark' : 'light';
    });
  }, [systemTheme]);

  // Memoize the context value for performance
  const contextValue = useMemo(() => ({
    // Basic theme info
    theme,
    systemTheme,
    resolvedTheme,
    isDark,
    
    // Theme controls
    toggleTheme,
    setTheme,
    
    // Full color palette
    colors: currentTheme.colors,
    
    // Glassmorphism utilities
    glass: currentTheme.glass,
    
    // Design tokens
    spacing: SPACING,
    radius: RADIUS,
    surfaces: tokens.color.surface,
    type: tokens.typography.roles,
    sizing: tokens.sizing,
    border: tokens.border,
    opacity: tokens.opacity,
    layout: tokens.layout,
    tokenVersion: tokens.version,
    
    // Animation configs
    spring: SPRING_CONFIG,
    easing: EASING,
    duration: DURATION,
    
    // ARVDOUL gradient
    gradient: ARVDOUL_GRADIENT,
    gradientCss: ARVDOUL_GRADIENT_CSS,
    
    // Utility functions
    getGlassClass: (size = 'medium') => currentTheme.glass[size] || currentTheme.glass.medium,
    getShadowClass: (type = 'ambient') => currentTheme.colors.shadow[type] || currentTheme.colors.shadow.ambient,
    
    // Spacing helper
    space: (size) => SPACING[size] || SPACING.lg,
    
    // Radius helper
    round: (size) => RADIUS[size] || RADIUS.lg,
    
  }), [theme, systemTheme, resolvedTheme, isDark, toggleTheme, setTheme, currentTheme]);

  return (
    <ThemeContext.Provider value={contextValue}>
      {children}
    </ThemeContext.Provider>
  );
});

ThemeProvider.displayName = 'ThemeProvider';

export {
  LIGHT_THEME,
  DARK_THEME,
};

export default ThemeProvider;

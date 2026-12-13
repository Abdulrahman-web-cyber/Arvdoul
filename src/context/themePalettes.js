// src/context/themePalettes.js
//
// Theme palettes for ThemeProvider. Kept in a plain .js module (not the .jsx
// provider) so the design-token drift guard can import the values directly.
// Surfaces derive from the design tokens; the brand violet is `tokens.color.brand.violet`.

import { tokens } from '../design-system/tokens.js';

const { color: TOKEN_COLOR, shadow: TOKEN_SHADOW } = tokens;

export const LIGHT_THEME = {
  name: 'light',
  colors: {
    background: TOKEN_COLOR.bg.light,
    surface: TOKEN_COLOR.bg.lightElevated,
    glass: TOKEN_COLOR.surface.glassLight,
    glassBorder: TOKEN_COLOR.surface.borderLight,
    text: {
      primary: TOKEN_COLOR.text.primaryLight,
      secondary: TOKEN_COLOR.text.secondaryLight,
      tertiary: TOKEN_COLOR.text.mutedLight,
      inverse: TOKEN_COLOR.text.primaryDark,
    },
    border: {
      light: TOKEN_COLOR.surface.borderLight,
      medium: 'rgba(0,0,0,0.12)',
      strong: 'rgba(0,0,0,0.20)',
    },
    shadow: {
      ambient: '0 20px 60px rgba(0,0,0,0.08)',
      glow: '0 6px 20px rgba(15, 23, 42, 0.08)',
      directional: TOKEN_SHADOW.md,
      card: '0 16px 40px rgba(15, 23, 42, 0.07)',
    },
    success: TOKEN_COLOR.semantic.success,
    warning: TOKEN_COLOR.semantic.warning,
    error: TOKEN_COLOR.semantic.error,
    info: TOKEN_COLOR.semantic.info,
  },
  glass: {
    small: 'backdrop-blur-md bg-white/60 border border-slate-900/[0.08]',
    medium: 'backdrop-blur-xl bg-white/75 border border-slate-900/[0.08]',
    large: 'backdrop-blur-2xl bg-white/85 border border-slate-900/[0.09]',
    ultra: 'backdrop-blur-3xl bg-white/95 border border-slate-900/[0.10]',
  },
};

export const DARK_THEME = {
  name: 'dark',
  colors: {
    background: TOKEN_COLOR.bg.dark,
    surface: TOKEN_COLOR.surface.glassDark,
    glass: TOKEN_COLOR.surface.borderDark,
    glassBorder: TOKEN_COLOR.surface.borderDark,
    text: {
      primary: TOKEN_COLOR.text.primaryDark,
      secondary: TOKEN_COLOR.text.secondaryDark,
      tertiary: TOKEN_COLOR.text.mutedDark,
      inverse: TOKEN_COLOR.text.primaryLight,
    },
    border: {
      light: 'rgba(255,255,255,0.06)',
      medium: TOKEN_COLOR.surface.borderDark,
      strong: 'rgba(255,255,255,0.20)',
    },
    shadow: {
      ambient: '0 20px 60px rgba(2, 4, 18, 0.45)',
      glow: '0 8px 24px rgba(2, 4, 18, 0.36)',
      directional: TOKEN_SHADOW.lg,
      card: '0 18px 44px rgba(2, 4, 18, 0.42)',
    },
    success: '#34D399',
    warning: '#FBBF24',
    error: '#F87171',
    info: '#60A5FA',
  },
  glass: {
    small: 'backdrop-blur-md bg-white/5 border border-white/10',
    medium: 'backdrop-blur-xl bg-white/8 border border-white/12',
    large: 'backdrop-blur-2xl bg-white/10 border border-white/15',
    ultra: 'backdrop-blur-3xl bg-white/12 border border-white/20',
  },
};

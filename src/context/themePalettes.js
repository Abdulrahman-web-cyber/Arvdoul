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
      disabled: TOKEN_COLOR.text.disabledLight,
      inverse: TOKEN_COLOR.text.primaryDark,
    },
    border: {
      light: TOKEN_COLOR.surface.borderSubtleLight,
      medium: TOKEN_COLOR.surface.borderLight,
      strong: TOKEN_COLOR.surface.borderStrongLight,
    },
    shadow: {
      ambient: TOKEN_SHADOW.sm,
      glow: TOKEN_SHADOW.md,
      directional: TOKEN_SHADOW.md,
      card: TOKEN_SHADOW.sm,
    },
    success: TOKEN_COLOR.semantic.success,
    warning: TOKEN_COLOR.semantic.warning,
    error: TOKEN_COLOR.semantic.error,
    info: TOKEN_COLOR.semantic.info,
  },
  glass: {
    small: 'arv-glass-c',
    medium: 'arv-glass-d',
    large: 'arv-glass-f',
    ultra: 'arv-glass-f',
  },
};

export const DARK_THEME = {
  name: 'dark',
  colors: {
    background: TOKEN_COLOR.bg.dark,
    surface: TOKEN_COLOR.surface.glassDark,
    glass: TOKEN_COLOR.surface.glassDark,
    glassBorder: TOKEN_COLOR.surface.borderDark,
    text: {
      primary: TOKEN_COLOR.text.primaryDark,
      secondary: TOKEN_COLOR.text.secondaryDark,
      tertiary: TOKEN_COLOR.text.mutedDark,
      disabled: TOKEN_COLOR.text.disabledDark,
      inverse: TOKEN_COLOR.text.primaryLight,
    },
    border: {
      light: TOKEN_COLOR.surface.borderSubtleDark,
      medium: TOKEN_COLOR.surface.borderDark,
      strong: TOKEN_COLOR.surface.borderStrongDark,
    },
    shadow: {
      ambient: TOKEN_SHADOW.md,
      glow: TOKEN_SHADOW.md,
      directional: TOKEN_SHADOW.lg,
      card: TOKEN_SHADOW.md,
    },
    success: TOKEN_COLOR.semantic.success,
    warning: TOKEN_COLOR.semantic.warning,
    error: TOKEN_COLOR.semantic.error,
    info: TOKEN_COLOR.semantic.info,
  },
  glass: {
    small: 'arv-glass-c',
    medium: 'arv-glass-d',
    large: 'arv-glass-f',
    ultra: 'arv-glass-f',
  },
};

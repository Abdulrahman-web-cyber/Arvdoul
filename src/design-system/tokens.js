/**
 * ARVDOUL DESIGN TOKENS — SINGLE SOURCE OF TRUTH
 *
 * Every visual decision in the app must come from these tokens. The values
 * here are mirrored 1:1 into tokens.css (CSS variables) and tokens.json
 * (versioned payload usable by backend email templates / tooling). The
 * `designTokens.test.js` suite enforces:
 *   - required semantic token groups exist
 *   - motion tokens include a reduced-motion policy
 *   - tokens.css declares the prefers-reduced-motion kill-switch
 *   - JS <-> JSON parity
 *
 * Versioning: bump `version` on ANY visual change. A version bump should
 * trigger a visual regression review of the whole app.
 */

export const TOKEN_VERSION = '1.3.0';

export const tokens = {
  version: TOKEN_VERSION,

  /** Brand identity - the #8B1EF3 → #4431F7 → #055BFB signature gradient family. */
  color: {
    brand: {
      violet: '#8B1EF3',
      indigo: '#4431F7',
      blue: '#055BFB',
      cyan: '#0088FF',
      pink: '#C82BFF',
      fuchsia: '#8B1EF3',
      glowPink: '#C82BFF',
      glowBlue: '#0088FF',
      gradient: 'linear-gradient(135deg, #8B1EF3 0%, #4431F7 50%, #055BFB 100%)',
    },
    bg: {
      dark: '#03071B',
      darkElevated: '#080F2E',
      darkDeep: '#020412',
      light: '#F6F8FC',
      lightElevated: '#FFFFFF',
      lightDeep: '#EEF2F8',
    },
    text: {
      primaryDark: '#FFFFFF',
      secondaryDark: 'rgba(255, 255, 255, 0.72)',
      mutedDark: 'rgba(255, 255, 255, 0.48)',
      primaryLight: '#111827',
      secondaryLight: 'rgba(17, 24, 39, 0.68)',
      mutedLight: 'rgba(17, 24, 39, 0.48)',
    },
    semantic: {
      success: '#10B981',
      successLight: '#059669',
      warning: '#F59E0B',
      warningLight: '#D97706',
      error: '#EF4444',
      errorLight: '#DC2626',
      info: '#055BFB',
      verified: '#055BFB',
      online: '#10B981',
      away: '#F59E0B',
      busy: '#EF4444',
    },
    surface: {
      glassDark: 'rgba(255, 255, 255, 0.06)',
      glassLight: 'rgba(255, 255, 255, 0.8)',
      overlay: 'rgba(3, 7, 27, 0.75)',
      borderDark: 'rgba(255, 255, 255, 0.08)',
      borderLight: 'rgba(15, 23, 42, 0.08)',
    },
  },

  /** 4px-based spacing scale. */
  spacing: {
    xs: 4,
    sm: 8,
    md: 16,
    lg: 24,
    xl: 32,
    '2xl': 48,
    '3xl': 64,
  },

  /** Border radius scale. */
  radius: {
    sm: 8,
    md: 12,
    lg: 16,
    xl: 20,
    '2xl': 24,
    modal: 24,
    sheet: 28,
    full: 9999,
  },

  /** Zero-glow elevation + optical glass specular rims. */
  shadow: {
    sm: '0 1px 2px rgba(2, 4, 18, 0.12)',
    md: '0 4px 14px rgba(2, 4, 18, 0.18)',
    lg: '0 12px 32px rgba(2, 4, 18, 0.24)',
    dialog: '0 24px 64px rgba(2, 4, 18, 0.42)',
    glow: '0 6px 20px rgba(2, 4, 18, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.14)',
    glowStrong: '0 10px 28px rgba(2, 4, 18, 0.30), inset 0 1px 0 rgba(255, 255, 255, 0.18)',
  },

  /** Glassmorphism backdrop blur. */
  glass: {
    backdropBlur: '24px',
    backdropBlurHeavy: '40px',
    saturate: '180%',
  },

  /** Six-tier Liquid Glass Material Architecture (Material A–F, zero-glow). */
  materials: {
    A: {
      role: 'Shell & Top Bar',
      blur: '24px',
      dark: { bg: 'rgba(3, 7, 27, 0.78)', border: 'rgba(255, 255, 255, 0.09)' },
      light: { bg: 'rgba(246, 248, 252, 0.84)', border: 'rgba(15, 23, 42, 0.08)' },
    },
    B: {
      role: 'Primary Navigation Dock & Rail',
      blur: '32px',
      dark: { bg: 'rgba(6, 12, 36, 0.80)', border: 'rgba(255, 255, 255, 0.11)' },
      light: { bg: 'rgba(255, 255, 255, 0.86)', border: 'rgba(15, 23, 42, 0.08)' },
    },
    C: {
      role: 'Feature Panels & Feed Cards',
      blur: '16px',
      dark: { bg: 'rgba(11, 20, 53, 0.76)', border: 'rgba(255, 255, 255, 0.09)' },
      light: { bg: 'rgba(255, 255, 255, 0.88)', border: 'rgba(15, 23, 42, 0.08)' },
    },
    D: {
      role: 'Elevated Popovers & Menus',
      blur: '24px',
      dark: { bg: 'rgba(13, 23, 61, 0.90)', border: 'rgba(255, 255, 255, 0.13)' },
      light: { bg: 'rgba(255, 255, 255, 0.95)', border: 'rgba(15, 23, 42, 0.10)' },
    },
    E: {
      role: 'Media Scrims & Video/Story Overlays',
      blur: '14px',
      dark: { bg: 'rgba(3, 7, 27, 0.58)', border: 'rgba(255, 255, 255, 0.14)' },
      light: { bg: 'rgba(3, 7, 27, 0.56)', border: 'rgba(255, 255, 255, 0.18)' },
    },
    F: {
      role: 'Modals, Dialogs & Bottom Sheets',
      blur: '28px',
      dark: { bg: 'rgba(8, 15, 46, 0.94)', border: 'rgba(255, 255, 255, 0.12)' },
      light: { bg: 'rgba(255, 255, 255, 0.96)', border: 'rgba(15, 23, 42, 0.10)' },
    },
  },

  /**
   * Motion tokens. Durations in ms, easings in cubic-bezier form.
   * `reduce: 'kill'` is the mandatory policy: with
   * prefers-reduced-motion: reduce, ALL motion collapses to instant or
   * opacity-only (enforced globally in tokens.css and via
   * <MotionConfig reducedMotion="user">).
   */
  motion: {
    duration: {
      fast: 150,
      base: 240,
      slow: 300,
      enter: 400,
      exit: 200,
    },
    easing: {
      standard: 'cubic-bezier(0.4, 0, 0.2, 1)',
      emphasize: 'cubic-bezier(0.05, 0.7, 0.1, 1.0)',
      spring: 'spring(1, 160, 24)',
    },
    stagger: {
      list: 50,
      modal: 20,
    },
    reduce: 'kill',
  },

  /** Typography scale (rem-based). */
  typography: {
    fontSize: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.125rem',
      xl: '1.25rem',
      '2xl': '1.5rem',
      '3xl': '1.875rem',
      '4xl': '2.25rem',
    },
    fontWeight: {
      normal: 400,
      medium: 500,
      semibold: 600,
      bold: 700,
      black: 900,
    },
    fontFamily: {
      // Both families are self-hosted under /public/fonts and declared in
      // tokens.css. `display` is the characterful Clash Display face used for
      // headings/brand numerals; `sans` is the Inter variable face used for
      // body copy. Do not add a third family without adding an @font-face.
      sans: "'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
      display: "'Clash Display', 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
    },
  },

  /** z-index scale. */
  zIndex: {
    base: 0,
    sticky: 10,
    nav: 40,
    overlay: 50,
    modal: 60,
    sheet: 70,
    toast: 80,
    max: 100,
  },

  /** Layout breakpoints (px). */
  breakpoints: {
    sm: 640,
    md: 768,
    lg: 1024,
    xl: 1280,
    '2xl': 1536,
  },

  /** Accessibility minimums. */
  accessibility: {
    touchTargetMin: 44,
    contrastAA: 4.5,
    contrastAALarge: 3,
    focusRingWidth: 2,
  },
};

export default tokens;

/**
 * Canonical brand gradient as a plain CSS string, for call sites that need a
 * `style={{ background }}` value or an SVG stop. Import this instead of
 * re-declaring the literal — the design system is the single source of truth.
 */
export const BRAND_GRADIENT = tokens.color.brand.gradient;

/**
 * Brand violet as an "R, G, B" triplet. Use `brandRgba(alpha)` to build an
 * alpha variant instead of re-declaring the brand colour in decimal form
 * (`rgba(139, 30, 243, …)`) — a decimal literal would not move if the brand
 * violet token changes.
 */
export const BRAND_VIOLET_RGB = '139, 30, 243';
export const brandRgba = (alpha) => `rgba(${BRAND_VIOLET_RGB}, ${alpha})`;

/**
 * Alpha variant of an arbitrary brand colour token, for canvas/SVG code that
 * needs an `rgba()` string the class-based utilities cannot express. Kept
 * generic (rather than one helper per brand colour) so the brand family stays
 * the single source of truth. `hex` is a `#RRGGBB` token value.
 */
export const brandHexRgba = (hex, alpha) => {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

/**
 * The Arvdoul screen canvas: the base background colour with a soft brand-violet
 * radial glow anchored at the top. Several screens hand-rolled this identical
 * `radial-gradient(circle at 50% 0%, rgba(139,30,243,0.1) 0%, transparent 50%),
 * #03071B` string with the brand violet as a decimal literal; this is the one
 * implementation so the glow tracks the tokens.
 *
 * @param {boolean} isDark
 * @returns {string} a CSS `background` value
 */
export function brandCanvasBackground(isDark) {
  const glow = isDark ? 0.1 : 0.05;
  const base = isDark ? tokens.color.bg.dark : tokens.color.bg.light;
  return `radial-gradient(circle at 50% 0%, ${brandRgba(glow)} 0%, transparent 50%), ${base}`;
}

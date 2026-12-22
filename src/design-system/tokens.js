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

export const TOKEN_VERSION = '1.5.0';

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
    /**
     * Surface clusters supplied with the Arvdoul Chats reference. The image
     * itself is not stored in this repository, so these are the documented
     * reference samples rather than a re-sampled claim. They drive the raised,
     * inset and border roles below; the base canvas keeps the established
     * #03071B / #F6F8FC values for continuity with shipped assets.
     */
    reference: {
      source: 'Arvdoul Chats reference (two-device light/dark surface clusters)',
      darkSurfaces: {
        navy950: '#04041C',
        navy900: '#040C24',
        navy850: '#040C2C',
        navy800: '#040C34',
        indigo900: '#0C0C34',
        indigo850: '#0C0C3C',
        indigo800: '#0C143C',
      },
      lightSurfaces: {
        lavender100: '#E4E4FC',
        lavender200: '#DCDCFC',
        lavender300: '#D4DCFC',
        lavender350: '#D4D4FC',
        lavender400: '#CCD4FC',
        lavender450: '#C4CCFC',
      },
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
      canvasDark: '#03071B',
      canvasLight: '#F6F8FC',
      raisedDark: '#040C2C',
      raisedLight: '#FFFFFF',
      insetDark: '#04041C',
      insetLight: '#E9EDFB',
      overlayDark: 'rgba(4, 4, 28, 0.78)',
      overlayLight: 'rgba(246, 248, 252, 0.86)',
      borderSubtleDark: 'rgba(213, 215, 252, 0.12)',
      borderSubtleLight: 'rgba(15, 23, 42, 0.08)',
      borderStrongDark: 'rgba(213, 215, 252, 0.20)',
      borderStrongLight: 'rgba(15, 23, 42, 0.16)',
      inputDark: 'rgba(255, 255, 255, 0.06)',
      inputLight: 'rgba(255, 255, 255, 0.92)',
      selectionDark: 'rgba(139, 30, 243, 0.32)',
      selectionLight: 'rgba(139, 30, 243, 0.18)',
    },
  },

  /** 4px-based spacing scale. Named steps stay stable; the numeric aliases
   * expose the 12 / 20 / 40px rhythm without redefining an existing role. */
  spacing: {
    '2xs': 2,
    xs: 4,
    sm: 8,
    12: 12,
    md: 16,
    20: 20,
    lg: 24,
    xl: 32,
    40: 40,
    '2xl': 48,
    '3xl': 64,
  },

  /** Semantic component dimensions (CSS px). */
  sizing: {
    controlSm: 32,
    controlMd: 40,
    controlLg: 48,
    controlXl: 56,
    touchTarget: 44,
    input: 44,
    iconButton: 44,
    topBar: 64,
    bottomNav: 68,
    avatarXs: 24,
    avatarSm: 32,
    avatarMd: 40,
    avatarLg: 48,
    avatarXl: 64,
    sidebar: 248,
    discoveryRail: 320,
    readingMax: 720,
    contentMax: 1440,
    dialogMax: 560,
    sheetMax: 640,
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

  /** Border weights and alpha roles. */
  border: {
    hairline: 1,
    thin: 1,
    medium: 2,
    focus: 2,
    subtleAlpha: 0.08,
    strongAlpha: 0.16,
  },

  /** Opacity roles, so disabled/muted/scrim states do not drift. */
  opacity: {
    disabled: 0.5,
    muted: 0.72,
    secondary: 0.82,
    scrim: 0.78,
    overlay: 0.92,
  },

  /** Layout and composition rules. */
  layout: {
    contentMax: 1440,
    readingMax: 720,
    sidebar: 248,
    discoveryRail: 320,
    gutter: { mobile: 16, tablet: 24, desktop: 32 },
    minTouchTarget: 44,
    safeArea: true,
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

  /** Vibes/Stories ring geometry. One identity state, one ring. */
  vibeRing: {
    padding: 3,
    paddingCompact: 2,
    gap: 2,
    stroke: 2,
    unseenGradient: 'brand',
    seenColorDark: 'rgba(255, 255, 255, 0.25)',
    seenColorLight: 'rgba(100, 116, 139, 0.45)',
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
      mono: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
    },
    /** Semantic type roles. Prefer these over one-off text-[Npx] values. */
    roles: {
      display: { size: '2.75rem', lineHeight: '1.04', weight: 700, tracking: '-0.035em' },
      page: { size: '1.875rem', lineHeight: '1.12', weight: 700, tracking: '-0.025em' },
      section: { size: '1.375rem', lineHeight: '1.2', weight: 700, tracking: '-0.015em' },
      component: { size: '1.125rem', lineHeight: '1.3', weight: 600, tracking: '-0.01em' },
      bodyLarge: { size: '1.0625rem', lineHeight: '1.55', weight: 400, tracking: '0' },
      body: { size: '0.9375rem', lineHeight: '1.55', weight: 400, tracking: '0' },
      secondary: { size: '0.875rem', lineHeight: '1.45', weight: 400, tracking: '0' },
      caption: { size: '0.8125rem', lineHeight: '1.35', weight: 500, tracking: '0.005em' },
      metadata: { size: '0.75rem', lineHeight: '1.3', weight: 500, tracking: '0.01em' },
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
    progress: 90,
    max: 100,
  },

  /** Layout breakpoints (px). */
  breakpoints: {
    xs: 360,
    sm: 640,
    md: 768,
    lg: 1024,
    xl: 1280,
    '2xl': 1536,
    '3xl': 1920,
  },

  /** Accessibility minimums. */
  accessibility: {
    touchTargetMin: 44,
    contrastAA: 4.5,
    contrastAALarge: 3,
    focusRingWidth: 2,
    focusRingOffset: 2,
    reducedMotion: 'user',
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

/** Opacity of the restrained top brand wash on the canvas. */
export const CANVAS_GLOW = Object.freeze({ dark: 0.035, light: 0.018 });

/**
 * The Arvdoul screen canvas: the base background colour with a soft brand-violet
 * radial glow anchored at the top. Several screens hand-rolled this identical
 * gradient string with the brand violet as a decimal literal; this is the one
 * implementation so the glow tracks the tokens.
 *
 * @param {boolean} isDark
 * @returns {string} a CSS `background` value
 */
export function brandCanvasBackground(isDark) {
  // A restrained top wash, not a luminous halo: the reference surfaces carry
  // the depth, so the canvas only needs a hint of brand temperature.
  const glow = isDark ? CANVAS_GLOW.dark : CANVAS_GLOW.light;
  const base = isDark ? tokens.color.surface.canvasDark : tokens.color.surface.canvasLight;
  return `radial-gradient(ellipse 120% 55% at 50% 0%, ${brandRgba(glow)} 0%, transparent 62%), ${base}`;
}

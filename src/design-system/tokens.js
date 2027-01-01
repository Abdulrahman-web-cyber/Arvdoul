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

export const TOKEN_VERSION = '2.3.0';

export const tokens = {
  version: TOKEN_VERSION,

  /** Brand identity — the violet → electric-violet → royal-blue signature. */
  color: {
    brand: {
      violet: '#982CE8',
      electric: '#4F19ED',
      royal: '#0833CF',
      deepBlue: '#0F34AB',
      blue: '#2477EE',
      cyan: '#1EA8EB',
      softViolet: '#A081E8',
      green: '#158777',
      gold: '#E0A237',
      // Compatibility aliases. New code should use the semantic names above.
      indigo: '#4F19ED',
      pink: '#A081E8',
      fuchsia: '#982CE8',
      glowPink: '#A081E8',
      glowBlue: '#2477EE',
      gradient: 'linear-gradient(135deg, #982CE8 0%, #4F19ED 50%, #0833CF 100%)',
      // Complete 50-950 ramp for legacy utility classes (`bg-purple-500`).
      // Tailwind's stock purple is a different hue and was the largest source of
      // off-brand colour in the UI; mapping the family here re-themes all of it.
      scale: {
        50: '#F5EFFF',
        100: '#ECE0FF',
        200: '#DCC4FF',
        300: '#C69DFB',
        400: '#AF6FF4',
        500: '#982CE8',
        600: '#7B20C9',
        700: '#5F19A6',
        800: '#451277',
        900: '#2B0B4D',
        950: '#190530',
      },
    },
    /** Documented surface samples from the Arvdoul light/dark reference. */
    reference: {
      source: 'Arvdoul product reference (light/dark surfaces and brand accents)',
      darkSurfaces: {
        navy950: '#070B24',
        navy900: '#0C1233',
        navy850: '#10173D',
        navy800: '#141B44',
        indigo900: '#141B44',
        indigo850: '#1B2452',
        indigo800: '#1B2452',
      },
      lightSurfaces: {
        lavender100: '#E7E6FD',
        lavender200: '#D5D7FC',
        lavender300: '#BFC5F9',
        lavender350: '#D5D7FC',
        lavender400: '#BFC5F9',
        lavender450: '#BFC5F9',
      },
    },
    bg: {
      dark: '#070B24',
      darkElevated: '#0C1233',
      darkDeep: '#04071A',
      darkGlass: '#10173D',
      darkAccent: '#1B2452',
      light: '#E7E6FD',
      lightElevated: '#F4F2FF',
      lightDeep: '#BFC5F9',
      lightGlass: '#D5D7FC',
    },
    base: {
      white: '#FFFFFF',
      black: '#000000',
    },
    text: {
      primaryDark: '#F4F2FF',
      secondaryDark: 'rgba(226, 224, 255, 0.72)',
      mutedDark: 'rgba(226, 224, 255, 0.50)',
      disabledDark: 'rgba(226, 224, 255, 0.34)',
      primaryLight: '#14122E',
      secondaryLight: 'rgba(20, 18, 46, 0.70)',
      mutedLight: 'rgba(20, 18, 46, 0.52)',
      disabledLight: 'rgba(20, 18, 46, 0.36)',
      onMedia: '#FFFFFF',
      onMediaMuted: 'rgba(255, 255, 255, 0.64)',
      onMediaDisabled: 'rgba(255, 255, 255, 0.38)',
      onAccent: '#14122E',
    },
    semantic: {
      success: '#158777',
      successLight: '#0F6B5E',
      warning: '#E0A237',
      warningLight: '#B97A18',
      error: '#D93B4A',
      errorLight: '#B32736',
      info: '#2477EE',
      infoLight: '#0F34AB',
      verified: '#2477EE',
      online: '#158777',
      offline: '#7C7A99',
      away: '#E0A237',
      busy: '#D93B4A',
    },
    surface: {
      glassDark: 'rgba(16, 23, 61, 0.72)',
      glassLight: 'rgba(213, 215, 252, 0.74)',
      overlay: 'rgba(7, 11, 36, 0.78)',
      borderDark: 'rgba(213, 215, 252, 0.14)',
      borderLight: 'rgba(20, 18, 46, 0.10)',
      canvasDark: '#070B24',
      canvasLight: '#E7E6FD',
      canvasElevatedDark: '#0C1233',
      canvasElevatedLight: '#F4F2FF',
      raisedDark: '#141B44',
      raisedLight: '#F8F7FF',
      secondaryDark: '#10173D',
      secondaryLight: '#BFC5F9',
      insetDark: '#0C1233',
      insetLight: '#D5D7FC',
      accentDark: '#1B2452',
      accentLight: '#D5D7FC',
      interactiveDark: 'rgba(20, 27, 68, 0.72)',
      interactiveLight: 'rgba(255, 255, 255, 0.76)',
      hoverDark: 'rgba(213, 215, 252, 0.07)',
      hoverLight: 'rgba(79, 25, 237, 0.06)',
      pressedDark: 'rgba(213, 215, 252, 0.12)',
      pressedLight: 'rgba(79, 25, 237, 0.10)',
      selectedDark: 'rgba(152, 44, 232, 0.24)',
      selectedLight: 'rgba(79, 25, 237, 0.12)',
      overlayDark: 'rgba(7, 11, 36, 0.80)',
      overlayLight: 'rgba(231, 230, 253, 0.88)',
      borderSubtleDark: 'rgba(213, 215, 252, 0.14)',
      borderSubtleLight: 'rgba(20, 18, 46, 0.10)',
      borderStrongDark: 'rgba(213, 215, 252, 0.24)',
      borderStrongLight: 'rgba(20, 18, 46, 0.18)',
      inputDark: 'rgba(20, 27, 68, 0.56)',
      inputLight: 'rgba(255, 255, 255, 0.76)',
      skeletonDark: 'rgba(213, 215, 252, 0.10)',
      skeletonLight: 'rgba(20, 18, 46, 0.08)',
      mediaOverlay: 'rgba(7, 11, 36, 0.55)',
      selectionDark: 'rgba(152, 44, 232, 0.32)',
      selectionLight: 'rgba(79, 25, 237, 0.16)',
    },
    /** Chart series stay in the brand temperature range, not a rainbow. */
    chart: {
      one: '#982CE8',
      two: '#4F19ED',
      three: '#0833CF',
      four: '#2477EE',
      five: '#1EA8EB',
      six: '#A081E8',
      success: '#158777',
      warning: '#E0A237',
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
    buttonSm: 40,
    buttonMd: 48,
    buttonLg: 56,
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
    sm: '0 1px 2px rgba(7, 11, 36, 0.12)',
    md: '0 4px 14px rgba(7, 11, 36, 0.18)',
    lg: '0 12px 32px rgba(7, 11, 36, 0.24)',
    dialog: '0 24px 64px rgba(7, 11, 36, 0.42)',
    // Kept for compatibility, but deliberately no coloured bloom.
    glow: '0 6px 20px rgba(7, 11, 36, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.14)',
    glowStrong: '0 10px 28px rgba(7, 11, 36, 0.30), inset 0 1px 0 rgba(255, 255, 255, 0.18)',
  },

  /** Glassmorphism backdrop blur. */
  glass: {
    backdropBlur: '8px',
    backdropBlurHeavy: '12px',
    saturate: '130%',
    /** Liquid-glass specular layers: a diagonal sheen, a soft counter-sheen and
     *  an inner bottom shadow that gives each sheet optical depth. */
    sheen: 'rgba(255, 255, 255, 0.18)',
    sheenSoft: 'rgba(255, 255, 255, 0.05)',
    undershineLight: 'rgba(20, 18, 46, 0.06)',
    undershineDark: 'rgba(4, 7, 26, 0.28)',
  },

  /** Vibes/Stories ring geometry. One identity state, one ring. */
  vibeRing: {
    padding: 3,
    paddingCompact: 2,
    gap: 2,
    stroke: 2,
    unseenGradient: 'brand',
    seenColorDark: 'rgba(213, 215, 252, 0.24)',
    seenColorLight: 'rgba(79, 25, 237, 0.22)',
  },

  /** Six-tier Material Architecture. Blur is intentionally capped at 16px. */
  materials: {
    A: {
      role: 'Shell & Top Bar',
      blur: '12px',
      dark: { bg: 'rgba(7, 11, 36, 0.82)', border: 'rgba(213, 215, 252, 0.14)' },
      light: { bg: 'rgba(231, 230, 253, 0.86)', border: 'rgba(20, 18, 46, 0.10)' },
    },
    B: {
      role: 'Primary Navigation Dock & Rail',
      blur: '12px',
      dark: { bg: 'rgba(16, 23, 61, 0.82)', border: 'rgba(213, 215, 252, 0.16)' },
      light: { bg: 'rgba(244, 242, 255, 0.88)', border: 'rgba(20, 18, 46, 0.10)' },
    },
    C: {
      role: 'Feature Panels & Feed Cards',
      blur: '8px',
      dark: { bg: 'rgba(20, 27, 68, 0.68)', border: 'rgba(213, 215, 252, 0.14)' },
      light: { bg: 'rgba(248, 247, 255, 0.90)', border: 'rgba(20, 18, 46, 0.10)' },
    },
    D: {
      role: 'Elevated Popovers & Menus',
      blur: '12px',
      dark: { bg: 'rgba(27, 36, 82, 0.90)', border: 'rgba(213, 215, 252, 0.20)' },
      light: { bg: 'rgba(255, 255, 255, 0.94)', border: 'rgba(20, 18, 46, 0.12)' },
    },
    E: {
      role: 'Media Scrims & Video/Story Overlays',
      blur: '8px',
      dark: { bg: 'rgba(7, 11, 36, 0.58)', border: 'rgba(213, 215, 252, 0.16)' },
      light: { bg: 'rgba(7, 11, 36, 0.56)', border: 'rgba(255, 255, 255, 0.20)' },
    },
    F: {
      role: 'Modals, Dialogs & Bottom Sheets',
      blur: '16px',
      dark: { bg: 'rgba(16, 23, 61, 0.94)', border: 'rgba(213, 215, 252, 0.18)' },
      light: { bg: 'rgba(255, 255, 255, 0.96)', border: 'rgba(20, 18, 46, 0.12)' },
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
      brand: "'Clash Display', 'Inter', system-ui, sans-serif",
      mono: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
    },
    /** Semantic type roles. Prefer these over one-off text-[Npx] values. */
    roles: {
      display: { size: '2.75rem', lineHeight: '1.04', weight: 700, tracking: '-0.035em' },
      page: { size: '1.875rem', lineHeight: '1.12', weight: 700, tracking: '-0.025em' },
      section: { size: '1.375rem', lineHeight: '1.2', weight: 700, tracking: '-0.015em' },
      card: { size: '1rem', lineHeight: '1.35', weight: 600, tracking: '-0.005em' },
      component: { size: '1.125rem', lineHeight: '1.3', weight: 600, tracking: '-0.01em' },
      bodyLarge: { size: '1.0625rem', lineHeight: '1.55', weight: 400, tracking: '0' },
      body: { size: '0.9375rem', lineHeight: '1.55', weight: 400, tracking: '0' },
      secondary: { size: '0.875rem', lineHeight: '1.45', weight: 400, tracking: '0' },
      supporting: { size: '0.8125rem', lineHeight: '1.45', weight: 400, tracking: '0' },
      caption: { size: '0.8125rem', lineHeight: '1.35', weight: 500, tracking: '0.005em' },
      metadata: { size: '0.75rem', lineHeight: '1.3', weight: 500, tracking: '0.01em' },
      label: { size: '0.75rem', lineHeight: '1.2', weight: 600, tracking: '0.01em' },
      button: { size: '0.875rem', lineHeight: '1.2', weight: 600, tracking: '0' },
      badge: { size: '0.6875rem', lineHeight: '1.2', weight: 600, tracking: '0.01em' },
      counter: { size: '0.75rem', lineHeight: '1.2', weight: 600, tracking: '0.01em' },
      timestamp: { size: '0.75rem', lineHeight: '1.3', weight: 400, tracking: '0.005em' },
      metric: { size: '1.75rem', lineHeight: '1.05', weight: 700, tracking: '-0.02em' },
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
export const BRAND_VIOLET_RGB = '152, 44, 232';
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
export const CANVAS_GLOW = Object.freeze({ dark: 0.012, light: 0.008 });

/**
 * The Arvdoul screen canvas: the base background colour with a very restrained brand-violet
 * wash anchored at the top. Several screens hand-rolled this identical gradient
 * string with the brand violet as a decimal literal; this is the one implementation
 * so the wash tracks the tokens.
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

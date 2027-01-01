import { readFileSync } from 'node:fs';

// Brand values come from the design-system token file, not a second copy of the
// hex literals: a palette change must not require editing two registries.
const tokenPayload = JSON.parse(
  readFileSync(new URL('./src/design-system/tokens.json', import.meta.url), 'utf8')
);
const { colors, radius, shadow } = tokenPayload;
const brand = colors.brand;
const brandScale = brand.scale;

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,jsx,ts,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      // Tailwind's default opacity scale skips 8 and 12, so `bg-white/8` and
      // `border-white/12` silently generated NO rule — the glass surfaces in the
      // search components, `videoUtils` glass classes and the ThemeProvider glass
      // presets rendered fully transparent. Declare the steps the UI uses.
      opacity: {
        8: '0.08',
        12: '0.12',
        88: '0.88',
        92: '0.92',
      },
      colors: {
        white: 'rgb(var(--arv-white-rgb) / <alpha-value>)',
        black: 'rgb(var(--arv-black-rgb) / <alpha-value>)',
        // Re-theme Tailwind's stock violet/purple families onto the brand ramp.
        // The app used `purple-*` in 1,300+ places; leaving the stock hue in
        // place was the largest source of off-brand colour.
        purple: brandScale,
        violet: brandScale,
        fuchsia: brandScale,
        indigo: brandScale,
        'arvdoul-bg': colors.surface.canvasDark,
        'arvdoul-surface': colors.surface.glassDark,
        'arvdoul-purple': brand.violet,
        'arvdoul-indigo': brand.indigo,
        'arvdoul-blue': brand.blue,
        'arvdoul-glow-magenta': brand.pink,
        'arvdoul-glow-cyan': brand.cyan,
        'arvdoul-glass': colors.surface.glassDark,
        'arvdoul-border': colors.surface.borderDark,
        'arvdoul-text-primary': colors.text.primaryDark,
        'arvdoul-text-secondary': colors.text.secondaryDark,
        onaccent: {
          DEFAULT: 'var(--arv-text-on-accent)',
          secondary: 'color-mix(in srgb, var(--arv-text-on-accent) 70%, transparent)',
          muted: 'color-mix(in srgb, var(--arv-text-on-accent) 52%, transparent)',
        },
        onmedia: {
          DEFAULT: 'var(--arv-text-on-media)',
          muted: 'var(--arv-text-on-media-muted)',
          disabled: 'var(--arv-text-on-media-disabled)',
        },
        arv: {
          canvas: 'var(--arv-canvas)',
          'canvas-elevated': 'var(--arv-canvas-elevated)',
          surface: {
            raised: 'var(--arv-surface-raised)',
            inset: 'var(--arv-surface-inset)',
            secondary: 'var(--arv-surface-secondary)',
          },
          ink: {
            DEFAULT: 'var(--arv-text-primary)',
            secondary: 'var(--arv-text-secondary)',
            muted: 'var(--arv-text-muted)',
            disabled: 'var(--arv-text-disabled)',
          },
          line: {
            DEFAULT: 'var(--arv-border-subtle)',
            strong: 'var(--arv-border-strong)',
          },
        },
      },
      backgroundImage: {
        'arvdoul-gradient': brand.gradient,
        'gradient-radial': 'radial-gradient(var(--tw-gradient-stops))',
      },
      boxShadow: {
        // Default elevation utilities are the token scale, not Tailwind's
        // stock blue-black bloom. Components that use `shadow-md`/`shadow-lg`
        // therefore inherit the restrained Aether elevation automatically.
        sm: shadow.sm,
        DEFAULT: shadow.sm,
        md: shadow.md,
        lg: shadow.lg,
        xl: shadow.lg,
        '2xl': shadow.lg,
        'arvdoul-glass': shadow.md,
        'arvdoul-button': shadow.sm,
        'arvdoul-glow': shadow.glow,
        // `Dialog` already used `shadow-dialog`, which Tailwind never generated.
        dialog: shadow.dialog,
      },
      borderRadius: {
        'arvdoul-sm': `${radius.sm}px`,
        'arvdoul-md': `${radius.lg}px`,
        'arvdoul-lg': `${radius['2xl']}px`,
        'arvdoul-xl': `${radius.sheet}px`,
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
        display: ['Clash Display', 'Inter', 'system-ui', 'sans-serif'],
      },
      keyframes: {
        'fade-in': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        'fade-in-out': {
          '0%, 100%': { opacity: '0' },
          '50%': { opacity: '1' },
        },
        'slide-up': {
          from: { opacity: '0', transform: 'translateY(16px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
      },
      animation: {
        'pulse-slow': 'pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        'fade-in': 'fade-in 0.3s ease-out',
        'fade-in-out': 'fade-in-out 2s ease-in-out infinite',
        'slide-up': 'slide-up 0.3s ease-out',
        'spin-slow': 'spin 3s linear infinite',
      },
    },
  },
  plugins: [],
}
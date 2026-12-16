import { readFileSync } from 'node:fs';

// Brand values come from the design-system token file, not a second copy of the
// hex literals: a palette change must not require editing two registries.
const { colors: tokens } = JSON.parse(
  readFileSync(new URL('./src/design-system/tokens.json', import.meta.url), 'utf8')
);
const brand = tokens.brand;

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
        'arvdoul-bg': '#03071B',
        'arvdoul-surface': 'rgba(3, 7, 27, 0.85)',
        'arvdoul-purple': brand.violet,
        'arvdoul-indigo': brand.indigo,
        'arvdoul-blue': brand.blue,
        'arvdoul-glow-magenta': brand.pink,
        'arvdoul-glow-cyan': brand.cyan,
        'arvdoul-glass': 'rgba(255, 255, 255, 0.05)',
        'arvdoul-border': 'rgba(255, 255, 255, 0.08)',
        'arvdoul-text-primary': '#FFFFFF',
        'arvdoul-text-secondary': '#94A3B8',
      },
      backgroundImage: {
        'arvdoul-gradient': brand.gradient,
        'gradient-radial': 'radial-gradient(var(--tw-gradient-stops))',
      },
      boxShadow: {
        'arvdoul-glass': '0 10px 28px rgba(2, 4, 18, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
        'arvdoul-button': '0 4px 14px rgba(2, 4, 18, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.16)',
        'arvdoul-glow': '0 6px 20px rgba(2, 4, 18, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.18)',
      },
      borderRadius: {
        'arvdoul-sm': '8px',
        'arvdoul-md': '16px',
        'arvdoul-lg': '24px',
        'arvdoul-xl': '32px',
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
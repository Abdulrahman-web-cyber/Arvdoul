// Shared auth/onboarding visual tokens.

import { brandRgba, tokens } from '../design-system/tokens.js';

// Signup/login/onboarding keep their 125deg/52% geometry by policy.
export const AUTH_GRADIENT = `linear-gradient(125deg, ${tokens.color.brand.violet} 0%, ${tokens.color.brand.indigo} 52%, ${tokens.color.brand.blue} 100%)`;

export const AUTH_THEMES = {
  dark: {
    colorScheme: "dark",
    "--bg": "var(--arv-canvas)",
    "--text": "#F3F5FF",
    "--text-2": "#B4BEDF",
    "--text-3": "#8490B8",
    "--accent-text": "var(--arv-brand-soft-violet)",

    "--card-bg":
      "linear-gradient(145deg, rgba(18,27,70,0.48), rgba(7,12,40,0.25) 48%, rgba(13,23,62,0.36))",
    "--card-border": "rgba(174,185,255,0.20)",
    "--card-shadow":
      "0 36px 90px -32px rgba(0,0,0,0.72), 0 14px 36px -20px rgba(79,25,237,0.32)",
    "--card-inset":
      "inset 0 1px 0 rgba(255,255,255,0.15), inset 0 0 0 1px rgba(255,255,255,0.025)",

    "--field-bg": "rgba(13,22,59,0.30)",
    "--field-bg-focus": "rgba(20,29,78,0.48)",
    "--field-bg-solid": "#0A1030",
    "--field-border": "rgba(160,129,232,0.22)",
    "--field-border-hover": "rgba(160,129,232,0.48)",
    "--field-focus": "#9B8BFF",
    "--field-ring": "rgba(79,25,237,0.23)",
    "--sel-bg": "rgba(17,26,69,0.66)",
    "--sel-glow": "rgba(79,25,237,0.22)",

    "--danger": "#FF879B",
    "--danger-ring": "rgba(255,90,120,0.18)",
    "--success": "var(--arv-success)",
    "--success-ring": "rgba(73,227,172,0.18)",
    "--warn": "#FFC46B",

    "--pop-bg": "rgba(9,15,43,0.96)",
    "--pop-border": "rgba(160,129,232,0.24)",
    "--pop-shadow": "0 24px 60px -12px rgba(0,0,0,0.72)",
    "--pop-active": "rgba(79,25,237,0.17)",
    "--pop-selected": "rgba(79,25,237,0.26)",

    "--line": "rgba(160,129,232,0.23)",
    "--dot": "rgba(160,129,232,0.11)",
    "--glow-a": brandRgba(0.09),
    "--glow-b": "rgba(8,51,207,0.07)",
    "--glow-c": "rgba(79,25,237,0.04)",

    "--btn-off-bg": "rgba(255,255,255,0.065)",
    "--btn-off-text": "rgba(200,208,245,0.43)",
    "--btn-shadow":
      "0 12px 28px -12px rgba(79,25,237,0.55), inset 0 1px 0 rgba(255,255,255,0.28)",

    "--focus-outline": "#A99BFF",
    "--rim-1": "rgba(160,129,232,0.65)",
    "--rim-2": "rgba(36,119,238,0.48)",
    "--spec": "rgba(255,255,255,0.10)",
    "--gender-male": "#30CFFF",
    "--gender-female": "#D58BFF",
    "--field-inset":
      "inset 0 1px 0 rgba(255,255,255,0.075), inset 0 -8px 18px -14px rgba(0,0,0,0.55)",
  },

  light: {
    colorScheme: "light",
    "--bg": "var(--arv-canvas)",
    "--text": tokens.color.text.primaryLight,
    "--text-2": "#4D587B",
    "--text-3": "#7783A5",
    "--accent-text": tokens.color.brand.indigo,

    "--card-bg":
      "linear-gradient(145deg, rgba(255,255,255,0.60), rgba(255,255,255,0.30) 48%, rgba(237,242,255,0.35))",
    "--card-border": "rgba(80,91,177,0.18)",
    "--card-shadow":
      "0 36px 82px -34px rgba(48,56,140,0.27), 0 14px 34px -20px rgba(79,25,237,0.20)",
    "--card-inset":
      "inset 0 1px 0 rgba(255,255,255,0.94), inset 0 0 0 1px rgba(255,255,255,0.24)",

    "--field-bg": "rgba(255,255,255,0.32)",
    "--field-bg-focus": "rgba(255,255,255,0.65)",
    "--field-bg-solid": "#FFFFFF",
    "--field-border": "rgba(61,76,147,0.18)",
    "--field-border-hover": "rgba(79,25,237,0.38)",
    "--field-focus": tokens.color.brand.indigo,
    "--field-ring": "rgba(79,25,237,0.15)",
    "--sel-bg": "rgba(255,255,255,0.50)",
    "--sel-glow": "rgba(79,25,237,0.12)",

    "--danger": "#D42A49",
    "--danger-ring": "rgba(212,42,73,0.13)",
    "--success": "#0E9468",
    "--success-ring": "rgba(14,148,104,0.14)",
    "--warn": "var(--arv-warning-light)",

    "--pop-bg": "rgba(250,251,255,0.98)",
    "--pop-border": "rgba(79,25,237,0.17)",
    "--pop-shadow": "0 24px 56px -14px rgba(40,50,130,0.30)",
    "--pop-active": "rgba(79,25,237,0.075)",
    "--pop-selected": "rgba(79,25,237,0.13)",

    "--line": "rgba(61,76,147,0.18)",
    "--dot": "rgba(79,25,237,0.10)",
    "--glow-a": brandRgba(0.04),
    "--glow-b": "rgba(8,51,207,0.04)",
    "--glow-c": "rgba(79,25,237,0.02)",

    "--btn-off-bg": "rgba(40,60,140,0.065)",
    "--btn-off-text": "rgba(71,82,122,0.52)",
    "--btn-shadow":
      "0 12px 26px -12px rgba(79,25,237,0.36), inset 0 1px 0 rgba(255,255,255,0.28)",

    "--focus-outline": tokens.color.brand.indigo,
    "--rim-1": brandRgba(0.34),
    "--rim-2": "rgba(8,51,207,0.30)",
    "--spec": "rgba(255,255,255,0.67)",
    "--gender-male": "#008AC5",
    "--gender-female": "#A51BDD",
    "--field-inset":
      "inset 0 1px 0 rgba(255,255,255,0.72), inset 0 -8px 18px -14px rgba(40,60,140,0.15)",
  },
}

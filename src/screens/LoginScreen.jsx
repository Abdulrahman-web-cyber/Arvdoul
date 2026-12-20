// src/screens/LoginScreen.jsx

import { logger as __log } from '../utils/Logger.js';
import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useNavigate, Link } from "react-router-dom";
import { motion, AnimatePresence, MotionConfig } from "framer-motion";
import { toast } from "sonner";
import { useTheme } from "@context/ThemeContext.jsx";
import { useAuth } from "../context/AuthContext.jsx";
import { safeReturnPath, clearOnboardingRequired } from "../utils/profileCompletion.js";
import { pickDisplayName } from "../services/profileReadModel.js";
import { brandRgba, tokens } from "../design-system/tokens.js";
import { AppleIcon } from "../components/auth/AppleIcon.jsx";

// Import country codes (same as signup)
import { countryCodes, getCountryByIso } from "../data/countryCodes.js";

/* ────────────────────────────────────────────────────────────────────────────
 * Design system (shared with Signup Step 1 / Step 2)
 * ──────────────────────────────────────────────────────────────────────────── */

const GRADIENT = `linear-gradient(125deg, ${tokens.color.brand.violet} 0%, ${tokens.color.brand.indigo} 52%, ${tokens.color.brand.blue} 100%)`;

const THEMES = {
  dark: {
    colorScheme: "dark",
    "--bg": "#03071B",
    "--text": "#F3F5FF",
    "--text-2": "#B4BEDF",
    "--text-3": "#8490B8",
    "--accent-text": "#B8AAFF",

    "--card-bg":
      "linear-gradient(145deg, rgba(18,27,70,0.48), rgba(7,12,40,0.25) 48%, rgba(13,23,62,0.36))",
    "--card-border": "rgba(174,185,255,0.20)",
    "--card-shadow":
      "0 36px 90px -32px rgba(0,0,0,0.72), 0 14px 36px -20px rgba(65,49,247,0.32)",
    "--card-inset":
      "inset 0 1px 0 rgba(255,255,255,0.15), inset 0 0 0 1px rgba(255,255,255,0.025)",

    "--field-bg": "rgba(13,22,59,0.30)",
    "--field-bg-focus": "rgba(20,29,78,0.48)",
    "--field-bg-solid": "#0A1030",
    "--field-border": "rgba(162,176,255,0.22)",
    "--field-border-hover": "rgba(174,169,255,0.48)",
    "--field-focus": "#9B8BFF",
    "--field-ring": "rgba(117,99,255,0.23)",
    "--sel-glow": "rgba(120,90,255,0.22)",

    "--danger": "#FF879B",
    "--danger-ring": "rgba(255,90,120,0.18)",
    "--success": "#49E3AC",

    "--pop-bg": "rgba(9,15,43,0.96)",
    "--pop-border": "rgba(162,176,255,0.24)",
    "--pop-shadow": "0 24px 60px -12px rgba(0,0,0,0.72)",
    "--pop-active": "rgba(124,108,255,0.17)",
    "--pop-selected": "rgba(124,108,255,0.26)",

    "--line": "rgba(165,178,255,0.23)",
    "--dot": "rgba(165,178,255,0.11)",
    "--glow-a": brandRgba(0.15),
    "--glow-b": "rgba(5,91,251,0.13)",
    "--glow-c": "rgba(68,49,247,0.07)",

    "--btn-off-bg": "rgba(255,255,255,0.065)",
    "--btn-off-text": "rgba(200,208,245,0.43)",
    "--btn-shadow":
      "0 12px 28px -12px rgba(68,49,247,0.55), inset 0 1px 0 rgba(255,255,255,0.28)",

    "--focus-outline": "#A99BFF",
    "--rim-1": "rgba(196,186,255,0.65)",
    "--rim-2": "rgba(70,140,255,0.48)",
    "--spec": "rgba(255,255,255,0.10)",
    "--field-inset":
      "inset 0 1px 0 rgba(255,255,255,0.075), inset 0 -8px 18px -14px rgba(0,0,0,0.55)",
  },

  light: {
    colorScheme: "light",
    "--bg": "#F6F8FC",
    "--text": "#101735",
    "--text-2": "#4D587B",
    "--text-3": "#7783A5",
    "--accent-text": tokens.color.brand.indigo,

    "--card-bg":
      "linear-gradient(145deg, rgba(255,255,255,0.60), rgba(255,255,255,0.30) 48%, rgba(237,242,255,0.35))",
    "--card-border": "rgba(80,91,177,0.18)",
    "--card-shadow":
      "0 36px 82px -34px rgba(48,56,140,0.27), 0 14px 34px -20px rgba(68,49,247,0.20)",
    "--card-inset":
      "inset 0 1px 0 rgba(255,255,255,0.94), inset 0 0 0 1px rgba(255,255,255,0.24)",

    "--field-bg": "rgba(255,255,255,0.32)",
    "--field-bg-focus": "rgba(255,255,255,0.65)",
    "--field-bg-solid": "#FFFFFF",
    "--field-border": "rgba(61,76,147,0.18)",
    "--field-border-hover": "rgba(68,49,247,0.38)",
    "--field-focus": tokens.color.brand.indigo,
    "--field-ring": "rgba(68,49,247,0.15)",
    "--sel-glow": "rgba(68,49,247,0.12)",

    "--danger": "#D42A49",
    "--danger-ring": "rgba(212,42,73,0.13)",
    "--success": "#0E9468",

    "--pop-bg": "rgba(250,251,255,0.98)",
    "--pop-border": "rgba(68,49,247,0.17)",
    "--pop-shadow": "0 24px 56px -14px rgba(40,50,130,0.30)",
    "--pop-active": "rgba(68,49,247,0.075)",
    "--pop-selected": "rgba(68,49,247,0.13)",

    "--line": "rgba(61,76,147,0.18)",
    "--dot": "rgba(68,49,247,0.10)",
    "--glow-a": brandRgba(0.07),
    "--glow-b": "rgba(5,91,251,0.07)",
    "--glow-c": "rgba(68,49,247,0.035)",

    "--btn-off-bg": "rgba(40,60,140,0.065)",
    "--btn-off-text": "rgba(71,82,122,0.52)",
    "--btn-shadow":
      "0 12px 26px -12px rgba(68,49,247,0.36), inset 0 1px 0 rgba(255,255,255,0.28)",

    "--focus-outline": tokens.color.brand.indigo,
    "--rim-1": brandRgba(0.34),
    "--rim-2": "rgba(5,91,251,0.30)",
    "--spec": "rgba(255,255,255,0.67)",
    "--field-inset":
      "inset 0 1px 0 rgba(255,255,255,0.72), inset 0 -8px 18px -14px rgba(40,60,140,0.15)",
  },
};

const STYLES = `
.av2-root {
  position:relative;min-height:100vh;min-height:100dvh;overflow-x:clip;
  background:var(--bg);color:var(--text);
  font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;
  -webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;
  transition:background .3s ease,color .3s ease;
}
.av2-root *,.av2-root *::before,.av2-root *::after {box-sizing:border-box}
.av2-bg {position:fixed;inset:0;z-index:0;overflow:hidden;pointer-events:none}
.av2-orb {position:absolute;border-radius:50%}
.av2-orb-a {width:75vmax;height:75vmax;top:-43vmax;left:-34vmax;background:radial-gradient(circle,var(--glow-a),transparent 65%)}
.av2-orb-b {width:78vmax;height:78vmax;right:-42vmax;bottom:-46vmax;background:radial-gradient(circle,var(--glow-b),transparent 66%)}
.av2-orb-c {width:48vmax;height:48vmax;top:28%;left:30%;background:radial-gradient(circle,var(--glow-c),transparent 66%)}
.av2-dots {
  position:absolute;inset:0;
  background-image:radial-gradient(var(--dot) .8px,transparent 1px);background-size:28px 28px;
  -webkit-mask-image:radial-gradient(ellipse at 50% 30%,#000,transparent 76%);
  mask-image:radial-gradient(ellipse at 50% 30%,#000,transparent 76%);
}
.av2-shell {
  position:relative;z-index:1;display:flex;flex-direction:column;min-height:100vh;min-height:100dvh;
  padding:max(18px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right))
    max(22px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left));
}
.av2-wrap {width:100%;max-width:540px;margin:auto}

/* Card */
.av2-card {
  position:relative;isolation:isolate;padding:28px 23px 23px;
  border:1px solid var(--card-border);border-radius:28px;background:var(--card-bg);
  box-shadow:var(--card-shadow),var(--card-inset);
  -webkit-backdrop-filter:blur(34px) saturate(175%);backdrop-filter:blur(34px) saturate(175%);
  transition:background .3s,border-color .3s;
}
.av2-card::before {
  content:"";position:absolute;inset:0;z-index:-1;border-radius:inherit;pointer-events:none;
  background:linear-gradient(142deg,rgba(255,255,255,.10),transparent 34%,transparent 74%,rgba(100,130,255,.045));
}
.av2-rim {
  position:absolute;inset:0;padding:1px;border-radius:inherit;pointer-events:none;
  background:linear-gradient(145deg,var(--rim-1),transparent 30%,transparent 69%,var(--rim-2));
  -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);
  -webkit-mask-composite:xor;mask-composite:exclude;
}
.av2-spec {position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:-1;background:radial-gradient(105% 42% at 12% 0%,var(--spec),transparent 63%)}
.av2-card>header,.av2-card>.av2-body {position:relative;z-index:1}
.av2-h1 {margin:0;font-size:clamp(23px,5vw,28px);line-height:1.17;font-weight:800;letter-spacing:-.035em}
.av2-sub {margin:9px 0 0;color:var(--text-2);font-size:13.5px;line-height:1.55}
.av2-divider {
  display:flex;align-items:center;gap:12px;margin:23px 0 17px;color:var(--text-3);
  font-size:10.5px;font-weight:750;letter-spacing:.15em;text-transform:uppercase;
}
.av2-divider::before,.av2-divider::after {content:"";flex:1;height:1px;background:linear-gradient(90deg,transparent,var(--line))}
.av2-divider::after {background:linear-gradient(270deg,transparent,var(--line))}
.av2-panel {display:flex;flex-direction:column;gap:19px;margin-top:20px}

/* Method switch */
.av2-seg {
  position:relative;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:5px;padding:6px;
  border:1px solid var(--field-border);border-radius:20px;background:var(--field-bg);box-shadow:var(--field-inset);
  -webkit-backdrop-filter:blur(16px) saturate(150%);backdrop-filter:blur(16px) saturate(150%);
}
.av2-seg-btn {
  position:relative;isolation:isolate;display:flex;flex-direction:column;align-items:center;gap:4px;min-width:0;
  padding:10px 3px 9px;border:0;border-radius:15px;background:transparent;color:var(--text-2);
  font:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:color .2s;
}
.av2-seg-btn:hover {color:var(--text)}
.av2-seg-btn[aria-selected="true"] {color:#fff}
.av2-seg-btn:disabled {opacity:.55;cursor:not-allowed}
.av2-seg-pill {
  position:absolute;inset:0;z-index:-1;border-radius:15px;background:${GRADIENT};
  box-shadow:inset 0 1px 0 rgba(255,255,255,.35),0 9px 18px -12px rgba(68,49,247,.6);
}
.av2-seg-ico {display:grid;place-items:center;width:34px;height:34px;border-radius:50%;background:var(--pop-active);transition:background .2s}
.av2-seg-btn[aria-selected="true"] .av2-seg-ico {background:rgba(255,255,255,.2)}
.av2-seg-ico[data-google="true"] {background:#fff}
.av2-seg-ico[data-apple="true"] {background:#000;color:#fff}
.av2-seg-label {font-size:12.5px;font-weight:750}
.av2-seg-desc {font-size:10px;font-weight:600;opacity:.72}

/* Labels + messages */
.av2-label-row {display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 8px 2px}
.av2-label {display:flex;align-items:center;gap:3px;color:var(--text-2);font-size:13px;font-weight:700;transition:color .2s}
.av2-label[data-focus="true"] {color:var(--accent-text)}
.av2-label[data-invalid="true"] {color:var(--danger)}
.av2-req {color:var(--danger);font-weight:800}
.av2-hint {color:var(--text-3);font-size:11px;font-weight:600}
.av2-msg {display:flex;align-items:flex-start;gap:6px;margin:8px 2px 0;color:var(--danger);font-size:12px;font-weight:650;line-height:1.45}
.av2-msg svg {flex:none;margin-top:1px}
.av2-link {
  padding:4px 2px;border:0;background:none;color:var(--accent-text);font:inherit;font-size:12.5px;font-weight:750;
  cursor:pointer;-webkit-tap-highlight-color:transparent;border-radius:6px;
}
.av2-link:hover:not(:disabled) {text-decoration:underline;text-underline-offset:3px}
.av2-link:disabled {opacity:.5;cursor:not-allowed}

/* Rectangular glass field */
.av2-field {
  position:relative;display:flex;align-items:center;gap:10px;min-width:0;height:56px;padding:0 13px;
  border:1px solid var(--field-border);border-radius:12px;background:var(--field-bg);
  color:var(--text-3);box-shadow:var(--field-inset);
  -webkit-backdrop-filter:blur(16px) saturate(145%);backdrop-filter:blur(16px) saturate(145%);
  transition:border-color .22s,background .22s,box-shadow .22s,color .22s;
}
.av2-field::after {
  content:"";position:absolute;left:10px;right:10px;bottom:-1px;height:2px;border-radius:2px;
  background:${GRADIENT};transform:scaleX(0);transform-origin:left center;
  transition:transform .32s cubic-bezier(.22,1,.36,1);pointer-events:none;
}
.av2-field:hover {border-color:var(--field-border-hover)}
.av2-field:focus-within {
  border-color:var(--field-focus);background:var(--field-bg-focus);color:var(--accent-text);
  box-shadow:var(--field-inset),0 0 0 3px var(--field-ring);
}
.av2-field:focus-within::after {transform:scaleX(1)}
.av2-field[data-invalid="true"] {border-color:var(--danger);color:var(--danger);box-shadow:var(--field-inset),0 0 0 3px var(--danger-ring)}
.av2-field[data-invalid="true"]::after {background:var(--danger);transform:scaleX(1)}
.av2-field[data-disabled="true"] {opacity:.55;cursor:not-allowed}
.av2-field-ico {display:grid;place-items:center;flex:none}
.av2-input {
  flex:1;min-width:0;height:100%;padding:0;border:0;outline:0;background:transparent;
  color:var(--text);font:inherit;font-size:16px;font-weight:600;letter-spacing:-.01em;
  text-overflow:ellipsis;appearance:none;-webkit-appearance:none;
}
.av2-input::placeholder {color:var(--text-3);font-size:15px;font-weight:450;letter-spacing:0}
.av2-input:disabled {cursor:not-allowed}
.av2-input:-webkit-autofill,.av2-input:-webkit-autofill:focus {
  -webkit-text-fill-color:var(--text);caret-color:var(--text);-webkit-box-shadow:0 0 0 1000px var(--field-bg-solid) inset;
}
.av2-iconbtn {
  display:grid;place-items:center;flex:none;width:38px;height:38px;margin-right:-8px;border:0;border-radius:10px;
  background:transparent;color:var(--text-3);cursor:pointer;-webkit-tap-highlight-color:transparent;transition:background .2s,color .2s;
}
.av2-iconbtn:hover {background:var(--pop-active);color:var(--text)}
.av2-iconbtn:disabled {opacity:.5;cursor:not-allowed}

/* Remember me */
.av2-remember {
  position:relative;display:inline-flex;align-items:center;gap:10px;width:fit-content;min-height:28px;
  color:var(--text-2);font-size:13px;font-weight:650;cursor:pointer;user-select:none;-webkit-tap-highlight-color:transparent;
}
.av2-remember input {position:absolute;opacity:0;width:20px;height:20px;margin:0;cursor:pointer}
.av2-box {
  display:grid;place-items:center;flex:none;width:20px;height:20px;border:1px solid var(--field-border);
  border-radius:6px;background:var(--field-bg);box-shadow:var(--field-inset);color:transparent;
  transition:background .2s,border-color .2s,color .2s,box-shadow .2s;
}
.av2-remember:hover .av2-box {border-color:var(--field-border-hover)}
.av2-remember input:checked+.av2-box {background:${GRADIENT};border-color:transparent;color:#fff}
.av2-remember input:focus-visible+.av2-box {outline:2px solid var(--focus-outline);outline-offset:3px}
.av2-remember input:disabled {cursor:not-allowed}
.av2-remember input:disabled+.av2-box {opacity:.55}

/* Phone */
.av2-phone {display:flex;align-items:stretch;gap:10px}
.av2-phone>.av2-field {flex:1}
.av2-cc {position:relative;flex:none;width:124px}
.av2-cc-btn {
  display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;height:56px;padding:0 11px;
  border:1px solid var(--field-border);border-radius:12px;background:var(--field-bg);color:var(--text);
  box-shadow:var(--field-inset);font:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent;
  -webkit-backdrop-filter:blur(16px) saturate(145%);backdrop-filter:blur(16px) saturate(145%);
  transition:border-color .2s,box-shadow .2s,background .2s;
}
.av2-cc-btn:hover {border-color:var(--field-border-hover)}
.av2-cc-btn[data-open="true"] {border-color:var(--field-focus);background:var(--field-bg-focus);box-shadow:var(--field-inset),0 0 0 3px var(--field-ring)}
.av2-cc-btn:disabled {opacity:.55;cursor:not-allowed}
.av2-cc-main {display:flex;align-items:baseline;gap:6px;min-width:0}
.av2-cc-code {font-size:15px;font-weight:750}
.av2-cc-iso {color:var(--text-3);font-size:10.5px;font-weight:700;letter-spacing:.04em}
.av2-chev {flex:none;color:var(--text-3);transition:transform .2s,color .2s}
.av2-cc-btn[data-open="true"] .av2-chev {transform:rotate(180deg);color:var(--field-focus)}
.av2-pop {
  position:absolute;z-index:80;top:calc(100% + 8px);left:0;display:flex;flex-direction:column;overflow:hidden;
  width:min(330px,calc(100vw - 52px));max-height:312px;border:1px solid var(--pop-border);border-radius:16px;
  background:var(--pop-bg);box-shadow:var(--pop-shadow);
  -webkit-backdrop-filter:blur(24px) saturate(160%);backdrop-filter:blur(24px) saturate(160%);
}
.av2-pop-search {
  display:flex;align-items:center;gap:8px;flex:none;height:44px;margin:8px;padding:0 12px;color:var(--text-3);
  border:1px solid var(--field-border);border-radius:10px;background:var(--field-bg);
}
.av2-pop-search:focus-within {border-color:var(--field-focus);box-shadow:0 0 0 3px var(--field-ring)}
.av2-pop-search input {flex:1;min-width:0;height:100%;border:0;outline:0;background:transparent;color:var(--text);font:inherit;font-size:14px;font-weight:550}
.av2-pop-search input::placeholder {color:var(--text-3);font-weight:450}
.av2-pop-list {overflow-y:auto;overscroll-behavior:contain;padding:0 6px 6px;max-height:236px;scrollbar-width:thin;-webkit-overflow-scrolling:touch}
.av2-pop-list::-webkit-scrollbar {width:7px}
.av2-pop-list::-webkit-scrollbar-thumb {background:var(--line);border-radius:8px}
.av2-country {
  display:flex;align-items:center;gap:10px;width:100%;min-height:42px;padding:0 10px;border:0;border-radius:10px;
  background:transparent;color:var(--text-2);font:inherit;font-size:14px;font-weight:550;text-align:left;cursor:pointer;
}
.av2-country:hover {background:var(--pop-active);color:var(--text)}
.av2-country[aria-selected="true"] {background:var(--pop-selected);color:var(--text);font-weight:700}
.av2-country-flag {font-size:18px;line-height:1;flex:none}
.av2-country-name {flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.av2-country-code {flex:none;color:var(--text-3);font-variant-numeric:tabular-nums;font-size:13px}
.av2-country svg {flex:none;color:var(--accent-text)}
.av2-empty {padding:18px 10px;color:var(--text-3);font-size:13px;text-align:center}

/* Google */
.av2-gcard {padding:24px 18px 18px;border:1px solid var(--field-border);border-radius:20px;background:var(--field-bg);box-shadow:var(--field-inset);text-align:center}
.av2-gmark {display:grid;place-items:center;width:64px;height:64px;margin:0 auto 14px;border-radius:20px;background:#fff;box-shadow:0 14px 28px -16px rgba(0,0,0,.45),inset 0 0 0 1px rgba(0,0,0,.06)}
.av2-gtitle {margin:0 0 4px;font-size:17px;font-weight:800;letter-spacing:-.02em}
.av2-gsub {margin:0 0 18px;color:var(--text-2);font-size:12.5px}
.av2-gbtn {
  display:flex;align-items:center;justify-content:center;gap:10px;width:100%;min-height:54px;padding:0 18px;
  border:1px solid rgba(15,23,42,.14);border-radius:16px;background:#fff;color:#1f2937;
  font:inherit;font-size:15px;font-weight:750;cursor:pointer;-webkit-tap-highlight-color:transparent;
  box-shadow:0 12px 24px -16px rgba(0,0,0,.45);transition:transform .2s,box-shadow .2s,background .2s;
}
.av2-gbtn:hover {background:#f8fafc;transform:translateY(-1px)}
.av2-gbtn:disabled {opacity:.6;cursor:not-allowed;transform:none}
.av2-amark {display:grid;place-items:center;width:64px;height:64px;margin:0 auto 14px;border-radius:20px;background:#000;color:#fff;box-shadow:0 14px 28px -16px rgba(0,0,0,.55),inset 0 0 0 1px rgba(255,255,255,.16)}
.av2-root[data-theme="dark"] .av2-amark {background:#fff;color:#09090B;box-shadow:0 14px 28px -16px rgba(0,0,0,.6)}
.av2-abtn {
  display:flex;align-items:center;justify-content:center;gap:10px;width:100%;min-height:54px;padding:0 18px;
  border:1px solid rgba(0,0,0,.18);border-radius:16px;background:#000;color:#fff;
  font:inherit;font-size:15px;font-weight:750;cursor:pointer;-webkit-tap-highlight-color:transparent;
  box-shadow:0 12px 24px -16px rgba(0,0,0,.5);transition:transform .2s,box-shadow .2s,background .2s,opacity .2s;
}
.av2-abtn:hover:not(:disabled) {background:#111319;transform:translateY(-1px)}
.av2-root[data-theme="dark"] .av2-abtn {background:#fff;color:#09090B;border-color:rgba(255,255,255,.22)}
.av2-root[data-theme="dark"] .av2-abtn:hover:not(:disabled) {background:#f1f5f9}
.av2-abtn:disabled {opacity:.6;cursor:not-allowed;transform:none}
.av2-gnote {margin:14px 0 0;color:var(--text-3);font-size:11px;line-height:1.5}
.av2-alt {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.av2-btn-alt {
  display:flex;align-items:center;justify-content:center;gap:9px;width:100%;min-height:48px;padding:0 16px;
  border:1px solid var(--field-border);border-radius:14px;background:var(--field-bg);color:var(--accent-text);
  font:inherit;font-size:13.5px;font-weight:750;cursor:pointer;-webkit-tap-highlight-color:transparent;
  transition:border-color .2s,background .2s;
}
.av2-btn-alt:hover:not(:disabled) {border-color:var(--field-border-hover);background:var(--field-bg-focus)}

/* Actions */
.av2-btn {
  position:relative;isolation:isolate;overflow:hidden;display:flex;align-items:center;justify-content:center;gap:11px;
  width:100%;min-height:56px;padding:0 20px;border:1px solid rgba(255,255,255,.18);border-radius:17px;
  background:${GRADIENT};color:#fff;box-shadow:var(--btn-shadow);font:inherit;font-size:15.5px;font-weight:800;letter-spacing:.005em;
  cursor:pointer;-webkit-tap-highlight-color:transparent;transition:transform .2s,filter .2s,box-shadow .2s;
}
.av2-btn:hover:not(:disabled) {filter:brightness(1.06);transform:translateY(-1px)}
.av2-btn::after {
  content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;
  background:linear-gradient(110deg,transparent 30%,rgba(255,255,255,.24) 50%,transparent 70%);transform:translateX(-120%);
}
.av2-btn:hover:not(:disabled)::after {animation:av2-shine .85s ease}
.av2-btn:disabled {
  border-color:var(--field-border);background:var(--btn-off-bg);color:var(--btn-off-text);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.08);cursor:not-allowed;
}
.av2-btn:disabled::after {display:none}
.av2-btn[data-loading="true"] {background:${GRADIENT};color:#fff;cursor:progress;box-shadow:var(--btn-shadow)}
.av2-note {margin:-4px 0 0;text-align:center;color:var(--text-3);font-size:12px;line-height:1.5}
.av2-alert {
  display:flex;align-items:flex-start;gap:10px;margin-top:16px;padding:12px 14px;border-radius:14px;
  border:1px solid color-mix(in srgb,var(--danger) 38%,transparent);background:color-mix(in srgb,var(--danger) 9%,transparent);
  color:var(--danger);font-size:12.5px;font-weight:650;line-height:1.5;
}
.av2-alert svg {flex:none;margin-top:1px}
.av2-switch {margin-top:22px;padding-top:18px;border-top:1px solid var(--line);text-align:center;color:var(--text-2);font-size:13.5px}
.av2-switch a {margin-left:4px;color:var(--accent-text);font-weight:800;text-decoration:none;border-radius:6px}
.av2-switch a:hover {text-decoration:underline;text-underline-offset:3px}
.av2-secure {display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:6px 12px;margin:18px 0 0;color:var(--text-3);font-size:12px;font-weight:600}
.av2-secure span {display:inline-flex;align-items:center;gap:6px}
.av2-secure i {width:3px;height:3px;border-radius:50%;background:var(--text-3);opacity:.6}
.av2-foot {margin:10px 0 0;text-align:center;color:var(--text-3);font-size:12px}
.av2-legal-links {display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:6px 12px;margin:12px 0 0;font-size:12px}
.av2-legal-links a {color:var(--text-3);text-decoration:none;min-height:44px;display:inline-flex;align-items:center;padding:0 4px}
.av2-legal-links a:hover {color:var(--text-1);text-decoration:underline;text-underline-offset:3px}
.av2-spin {animation:av2-spin .8s linear infinite;transform-origin:center}
.av2-recaptcha {position:fixed;right:0;bottom:0;z-index:50;pointer-events:auto}

.av2-root button:focus-visible,.av2-root input:focus-visible,.av2-root a:focus-visible {outline:2px solid var(--focus-outline);outline-offset:3px}
.av2-root .av2-input:focus-visible,.av2-root .av2-pop-search input:focus-visible,.av2-root .av2-remember input:focus-visible {outline:none}

@keyframes av2-spin {to{transform:rotate(360deg)}}
@keyframes av2-shine {to{transform:translateX(120%)}}

@media(min-width:520px) {.av2-card {padding:33px 32px 26px}}
@media(max-width:390px) {
  .av2-shell {padding-left:13px;padding-right:13px}
  .av2-card {padding:24px 17px 20px;border-radius:24px}
  .av2-cc {width:108px}
  .av2-cc-code {font-size:14px}
  .av2-field {padding:0 11px;height:54px}
  .av2-cc-btn {height:54px;padding:0 9px}
  .av2-phone {gap:8px}
}
@media(max-width:340px) {
  .av2-seg-desc {display:none}
  .av2-alt {grid-template-columns:minmax(0,1fr)}
}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))) {
  .av2-card {background:var(--field-bg-solid)}
  .av2-field,.av2-cc-btn,.av2-seg,.av2-pop {background:var(--field-bg-solid)}
}
@media(forced-colors:active) {
  .av2-card,.av2-field,.av2-cc-btn,.av2-pop,.av2-seg,.av2-gcard {border:1px solid CanvasText}
  .av2-seg-btn[aria-selected="true"] {outline:2px solid Highlight}
}
@media(prefers-reduced-motion:reduce) {
  .av2-root *,.av2-root *::before,.av2-root *::after {animation:none!important;transition-duration:.01ms!important;scroll-behavior:auto!important}
}
`;

/* ────────────────────────────────────────────────────────────────────────────
 * Icons
 * ──────────────────────────────────────────────────────────────────────────── */

const Svg = ({ size = 20, stroke = 1.9, children, ...rest }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={stroke}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
    {children}
  </svg>
);

const PhoneIcon = (p) => (
  <Svg {...p}>
    <path d="M5 4h3.3a1 1 0 0 1 .95.68l1.5 4.5a1 1 0 0 1-.5 1.2l-2.26 1.13a11 11 0 0 0 5.52 5.52l1.13-2.26a1 1 0 0 1 1.2-.5l4.5 1.5a1 1 0 0 1 .68.95V19a2 2 0 0 1-2 2h-1C9.72 21 3 14.28 3 6V5a1 1 0 0 1 1-1z" />
  </Svg>
);
const MailIcon = (p) => (
  <Svg {...p}>
    <rect x="3" y="5" width="18" height="14" rx="2.5" />
    <path d="m3.5 7.5 7.4 4.6a2 2 0 0 0 2.2 0l7.4-4.6" />
  </Svg>
);
const LockIcon = (p) => (
  <Svg {...p}>
    <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" />
    <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
  </Svg>
);
const ShieldCheckIcon = (p) => (
  <Svg {...p}>
    <path d="M12 3 4.5 6v5.5c0 4.4 3.1 8 7.5 9.5 4.4-1.5 7.5-5.1 7.5-9.5V6L12 3z" />
    <path d="m8.8 12.2 2.3 2.3 4.2-4.4" />
  </Svg>
);
const CheckIcon = (p) => (
  <Svg {...p}>
    <path d="m5 12.5 4.6 4.6L19 7.6" />
  </Svg>
);
const AlertIcon = (p) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7.8v5M12 16.4h.01" />
  </Svg>
);
const ChevronIcon = (p) => (
  <Svg {...p}>
    <path d="m6 9.5 6 6 6-6" />
  </Svg>
);
const SearchIcon = (p) => (
  <Svg {...p}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m20 20-3.8-3.8" />
  </Svg>
);
const EyeIcon = (p) => (
  <Svg {...p}>
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
    <circle cx="12" cy="12" r="3" />
  </Svg>
);
const EyeOffIcon = (p) => (
  <Svg {...p}>
    <path d="M10.6 5.7A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-3 3.8M6.5 7.2C3.9 9 2.5 12 2.5 12s3.5 6.5 9.5 6.5c1.5 0 2.8-.4 4-1" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18" />
  </Svg>
);
const SendIcon = (p) => (
  <Svg {...p}>
    <path d="M21 3 10.5 13.5" />
    <path d="M21 3 14.5 21l-4-7.5L3 9.5 21 3z" />
  </Svg>
);
const SpinnerIcon = (p) => (
  <Svg {...p} className="av2-spin">
    <circle cx="12" cy="12" r="9" opacity=".25" />
    <path d="M21 12a9 9 0 0 0-9-9" />
  </Svg>
);
const GoogleIcon = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
  </svg>
);

const FieldError = ({ id, message }) => (
  <AnimatePresence initial={false}>
    {message && (
      <motion.p
        id={id}
        key="err"
        className="av2-msg"
        role="alert"
        initial={{ opacity: 0, height: 0 }}
        animate={{ opacity: 1, height: "auto" }}
        exit={{ opacity: 0, height: 0 }}
        style={{ overflow: "hidden" }}
      >
        <AlertIcon size={14} />
        <span>{message}</span>
      </motion.p>
    )}
  </AnimatePresence>
);

/* ────────────────────────────────────────────────────────────────────────────
 * Phone input
 * ──────────────────────────────────────────────────────────────────────────── */

const UltimatePhoneInput = React.memo(({
  value,
  onChange,
  error,
  disabled = false,
  onValidationChange = () => {}
}) => {
  const [isFocused, setIsFocused] = useState(false);
  const [selectedCountry, setSelectedCountry] = useState(() => getCountryByIso('US'));
  const [phoneNumber, setPhoneNumber] = useState('');
  const [showCountryDropdown, setShowCountryDropdown] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const dropdownRef = useRef(null);
  const inputRef = useRef(null);
  const countryButtonRef = useRef(null);

  const validatePhoneNumber = useCallback((fullNumber) => {
    const cleaned = fullNumber.replace(/\D/g, '');
    const isValid = cleaned.length >= 10 && cleaned.length <= 15;
    onValidationChange(isValid);
    return isValid;
  }, [onValidationChange]);

  useEffect(() => {
    if (value) {
      const matchedCountry = countryCodes.find(country =>
        value.startsWith(country.code)
      ) || selectedCountry;
      setSelectedCountry(matchedCountry);
      const numberPart = value.slice(matchedCountry.code.length);
      setPhoneNumber(numberPart);
      validatePhoneNumber(`${matchedCountry.code}${numberPart.replace(/\D/g, '')}`);
    } else {
      setPhoneNumber('');
      onValidationChange(false);
    }
    // onValidationChange is a parent callback; including it would re-run on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, selectedCountry]);

  const handlePhoneChange = (e) => {
    const input = e.target.value;
    const cleaned = input.replace(/[^\d\s\-()]/g, '');
    setPhoneNumber(cleaned);
    const fullNumber = `${selectedCountry.code}${cleaned.replace(/\D/g, '')}`;
    onChange(fullNumber);
    validatePhoneNumber(fullNumber);
  };

  const handleCountrySelect = (country) => {
    setSelectedCountry(country);
    setShowCountryDropdown(false);
    setSearchQuery('');
    const fullNumber = `${country.code}${phoneNumber.replace(/\D/g, '')}`;
    onChange(fullNumber);
    validatePhoneNumber(fullNumber);
    setTimeout(() => inputRef.current?.focus(), 100);
  };

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setShowCountryDropdown(false);
        setSearchQuery('');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleKeyDown = (event) => {
    if (event.key === 'Escape' && showCountryDropdown) {
      event.stopPropagation();
      setShowCountryDropdown(false);
      setSearchQuery('');
      countryButtonRef.current?.focus();
    }
  };

  const filteredCountries = useMemo(() => {
    if (!searchQuery) return countryCodes;
    const query = searchQuery.toLowerCase();
    return countryCodes.filter(country =>
      country.name.toLowerCase().includes(query) ||
      country.code.toLowerCase().includes(query) ||
      country.iso.toLowerCase().includes(query)
    );
  }, [searchQuery]);

  return (
    <div ref={dropdownRef} onKeyDown={handleKeyDown}>
      <div className="av2-label-row">
        <label
          htmlFor="login-phone-number"
          className="av2-label"
          data-focus={isFocused || !!value}
          data-invalid={!!error}
        >
          Phone Number <span className="av2-req" aria-hidden="true">*</span>
        </label>
        <span className="av2-hint">Verification code will be sent</span>
      </div>

      <div className="av2-phone">
        <div className="av2-cc">
          <button
            ref={countryButtonRef}
            type="button"
            onClick={() => !disabled && setShowCountryDropdown(!showCountryDropdown)}
            disabled={disabled}
            className="av2-cc-btn"
            data-open={showCountryDropdown}
            aria-haspopup="listbox"
            aria-expanded={showCountryDropdown}
            aria-label={`Country code ${selectedCountry.code} ${selectedCountry.iso}`}
          >
            <span className="av2-cc-main">
              <span className="av2-cc-code">{selectedCountry.code}</span>
              <span className="av2-cc-iso">{selectedCountry.iso}</span>
            </span>
            <ChevronIcon size={16} className="av2-chev" />
          </button>

          <AnimatePresence>
            {showCountryDropdown && (
              <motion.div
                initial={{ opacity: 0, y: -8, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.97 }}
                transition={{ duration: 0.15, ease: "easeOut" }}
                className="av2-pop"
                style={{ transformOrigin: "top left" }}
              >
                <label className="av2-pop-search">
                  <SearchIcon size={17} />
                  <input
                    type="text"
                    placeholder="Search country or code"
                    aria-label="Search countries"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    autoComplete="off"
                    autoFocus
                  />
                </label>
                <div className="av2-pop-list" role="listbox" aria-label="Country codes">
                  {filteredCountries.map((country) => {
                    const isSelected = country.code === selectedCountry.code;
                    return (
                      <button
                        key={`${country.iso}-${country.code}`}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => handleCountrySelect(country)}
                        className="av2-country"
                      >
                        <span className="av2-country-flag">{country.flag}</span>
                        <span className="av2-country-name">{country.name}</span>
                        <span className="av2-country-code">{country.code}</span>
                        {isSelected && <CheckIcon size={16} stroke={2.6} />}
                      </button>
                    );
                  })}
                  {filteredCountries.length === 0 && (
                    <div className="av2-empty">No countries found</div>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div className="av2-field" data-invalid={!!error} data-disabled={!!disabled}>
          <input
            ref={inputRef}
            id="login-phone-number"
            name="phone"
            type="tel"
            className="av2-input"
            value={phoneNumber}
            onChange={handlePhoneChange}
            onFocus={() => setIsFocused(true)}
            onBlur={() => setIsFocused(false)}
            disabled={disabled}
            placeholder="Phone number"
            autoComplete="tel-national"
            inputMode="tel"
            aria-invalid={!!error}
            aria-describedby={error ? "login-phone-error" : undefined}
          />
        </div>
      </div>

      <FieldError id="login-phone-error" message={error} />
    </div>
  );
});
UltimatePhoneInput.displayName = 'UltimatePhoneInput';

/* ────────────────────────────────────────────────────────────────────────────
 * Google
 * ──────────────────────────────────────────────────────────────────────────── */

const UltimateGoogleAuth = React.memo(({ onSuccess, onError, loading = false }) => {
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [error, setError] = useState(null);
  const { signInWithGoogle, prewarmGoogleAuth } = useAuth();
  const isInIframe = typeof window !== 'undefined' && (() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  })();

  useEffect(() => {
    prewarmGoogleAuth?.();
  }, [prewarmGoogleAuth]);

  const handleGoogleSignIn = async () => {
    if (loading || isAuthenticating) return;
    setIsAuthenticating(true);
    setError(null);
    try {
      const result = await signInWithGoogle({ isLogin: true, flow: 'login' });
      if (result?.redirecting) {
        toast.info("Redirecting to Google Sign-In...");
        return;
      }
      if (result?.success) {
        const userInfo = {
          uid: result.user?.uid,
          email: result.user?.email,
          displayName: result.user?.displayName,
          isNewUser: Boolean(result.isNewUser && !result.user?.hasExistingProfile),
          hasExistingProfile: Boolean(result.user?.hasExistingProfile),
          isProfileComplete: result.user?.isProfileComplete
        };
        onSuccess(userInfo);
      } else {
        throw new Error(result?.error || "Google authentication failed");
      }
    } catch (error) {
      let friendlyMessage = "Google authentication failed";
      const code = error?.code || '';
      if (code === 'auth/popup-blocked') {
        friendlyMessage = "Your browser blocked the Google sign-in window. Arvdoul will retry with a full-page sign-in; if it still fails, open this page in your main browser rather than an embedded browser.";
      } else if (code === 'auth/operation-not-supported-in-this-environment' || code === 'auth/web-storage-unsupported') {
        friendlyMessage = "Google sign-in is not supported in this browser context. Open Arvdoul in Chrome or another supported browser and try again.";
      } else if (code === 'auth/user-not-found' || error?.message?.includes('No Arvdoul account found')) {
        friendlyMessage = "No Arvdoul account found with this Google account. Please sign up to create an account.";
      } else if (code === 'auth/unauthorized-domain') {
        friendlyMessage = "This domain is not authorized for Google Sign-In in Firebase. Please sign in with Phone or Email.";
      } else if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        friendlyMessage = "Google sign-in was cancelled.";
      } else if (code === 'auth/network-request-failed') {
        friendlyMessage = "Network error. Please check your connection and try again.";
      } else if (code === 'auth/account-exists-with-different-credential') {
        friendlyMessage = "An account already exists with this email using another sign-in method. Please sign in using that method.";
      } else if (error?.message) {
        friendlyMessage = error.message;
      }
      
      if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
        setError(friendlyMessage);
        onError({ ...error, message: friendlyMessage, isUserNotFound: code === 'auth/user-not-found' || friendlyMessage.includes('sign up') });
      } else {
        setError(null);
      }
    } finally {
      setIsAuthenticating(false);
    }
  };

  const busy = loading || isAuthenticating;

  return (
    <div className="av2-gcard">
      <motion.div
        initial={{ scale: 0.6, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: "spring", stiffness: 320, damping: 22, delay: 0.05 }}
        className="av2-gmark"
      >
        <GoogleIcon size={32} />
      </motion.div>

      <h3 className="av2-gtitle">Fast &amp; Secure Login</h3>
      <p className="av2-gsub">One-click authentication • No password needed</p>

      {error && (
        <motion.div
          initial={{ opacity: 0, y: -5 }}
          animate={{ opacity: 1, y: 0 }}
          className="av2-alert"
          style={{ marginTop: 0, marginBottom: 14, textAlign: "left", flexDirection: "column", alignItems: "flex-start", gap: 8 }}
          role="alert"
        >
          <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
            <AlertIcon size={16} />
            <span>{error}</span>
          </div>
          {isInIframe && typeof window !== 'undefined' && (
            <a
              href={window.location.href}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "6px 12px",
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 700,
                background: "rgba(255,255,255,0.14)",
                color: "inherit",
                textDecoration: "none",
                border: "1px solid rgba(255,255,255,0.22)"
              }}
            >
              Open in New Tab
            </a>
          )}
        </motion.div>
      )}

      <motion.button
        type="button"
        onClick={handleGoogleSignIn}
        disabled={busy}
        whileTap={!busy ? { scale: 0.98 } : undefined}
        className="av2-gbtn"
      >
        {busy ? (
          <>
            <SpinnerIcon size={18} />
            <span>Connecting to Google...</span>
          </>
        ) : (
          <>
            <GoogleIcon size={20} />
            <span>Continue with Google</span>
          </>
        )}
      </motion.button>

      <p className="av2-gnote">Your Google account information will be used to sign in.</p>
    </div>
  );
});
UltimateGoogleAuth.displayName = 'UltimateGoogleAuth';

/* ────────────────────────────────────────────────────────────────────────────
 * Apple
 * ──────────────────────────────────────────────────────────────────────────── */

const UltimateAppleAuth = React.memo(({ onSuccess, onError, onSwitchMethod, loading = false }) => {
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [error, setError] = useState(null);
  const [collision, setCollision] = useState(null);
  const { signInWithApple, prewarmAppleAuth } = useAuth();
  const isInIframe = typeof window !== 'undefined' && (() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  })();

  useEffect(() => {
    prewarmAppleAuth?.();
  }, [prewarmAppleAuth]);

  const handleAppleSignIn = async () => {
    if (loading || isAuthenticating) return;
    setIsAuthenticating(true);
    setError(null);
    setCollision(null);
    try {
      const result = await signInWithApple({ isLogin: true, flow: 'login' });
      if (result?.redirecting) {
        toast.info("Redirecting to Sign in with Apple...");
        return;
      }
      if (result?.success) {
        const userInfo = {
          uid: result.user?.uid,
          email: result.user?.email,
          isPrivateRelayEmail: result.user?.isPrivateRelayEmail,
          displayName: result.user?.displayName,
          isNewUser: Boolean(result.isNewUser && !result.user?.hasExistingProfile),
          hasExistingProfile: Boolean(result.user?.hasExistingProfile),
          requiresProfileCompletion: Boolean(result.user?.requiresProfileCompletion),
          isProfileComplete: result.user?.isProfileComplete
        };
        onSuccess(userInfo);
      } else {
        throw new Error(result?.error || "Apple authentication failed");
      }
    } catch (err) {
      let friendlyMessage = err?.message || "Apple authentication failed";
      const code = err?.code || '';
      if (code === 'auth/popup-blocked') {
        friendlyMessage = "Your browser blocked the Apple sign-in window. Allow pop-ups or open Arvdoul in a standalone browser tab and try again.";
      } else if (code === 'auth/operation-not-supported-in-this-environment' || code === 'auth/web-storage-unsupported') {
        friendlyMessage = "Apple sign-in is not supported in this browser context. Open Arvdoul in Chrome, Safari, or another supported browser and try again.";
      } else if (code === 'auth/account-exists-with-different-credential') {
        friendlyMessage = "An Arvdoul account already exists with this email under another sign-in method. Sign in with your original method first, then connect Apple in Settings.";
        setCollision(err?.collision || { email: null, existingMethods: [] });
      } else if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError(null);
        return;
      }
      setError(friendlyMessage);
      onError({ ...err, message: friendlyMessage });
    } finally {
      setIsAuthenticating(false);
    }
  };

  const busy = loading || isAuthenticating;

  return (
    <div className="av2-gcard">
      <motion.div
        initial={{ scale: 0.6, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: "spring", stiffness: 320, damping: 22, delay: 0.05 }}
        className="av2-amark"
      >
        <AppleIcon size={32} />
      </motion.div>

      <h3 className="av2-gtitle">Private &amp; Fast with Apple</h3>
      <p className="av2-gsub">Sign in securely • Supports Hide My Email</p>

      {error && (
        <motion.div
          initial={{ opacity: 0, y: -5 }}
          animate={{ opacity: 1, y: 0 }}
          className="av2-alert"
          style={{ marginTop: 0, marginBottom: 14, textAlign: "left", flexDirection: "column", alignItems: "flex-start", gap: 8 }}
          role="alert"
        >
          <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
            <AlertIcon size={16} />
            <span>{error}</span>
          </div>
          {collision && typeof onSwitchMethod === 'function' && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
              <button
                type="button"
                className="av2-btn-alt"
                style={{ width: "auto", minHeight: 44, padding: "0 14px", fontSize: 12 }}
                onClick={() => onSwitchMethod('email')}
              >
                Sign in with Email
              </button>
              <button
                type="button"
                className="av2-btn-alt"
                style={{ width: "auto", minHeight: 44, padding: "0 14px", fontSize: 12 }}
                onClick={() => onSwitchMethod('google')}
              >
                Sign in with Google
              </button>
              <button
                type="button"
                className="av2-btn-alt"
                style={{ width: "auto", minHeight: 44, padding: "0 14px", fontSize: 12 }}
                onClick={() => onSwitchMethod('phone')}
              >
                Sign in with Phone
              </button>
            </div>
          )}
          {isInIframe && typeof window !== 'undefined' && (
            <a
              href={window.location.href}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                minHeight: 44,
                padding: "0 14px",
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 700,
                background: "rgba(255,255,255,0.14)",
                color: "inherit",
                textDecoration: "none",
                border: "1px solid rgba(255,255,255,0.22)"
              }}
            >
              Open in New Tab
            </a>
          )}
        </motion.div>
      )}

      <motion.button
        type="button"
        onClick={handleAppleSignIn}
        disabled={busy}
        whileTap={!busy ? { scale: 0.98 } : undefined}
        className="av2-abtn"
      >
        {busy ? (
          <>
            <SpinnerIcon size={18} />
            <span>Connecting to Apple...</span>
          </>
        ) : (
          <>
            <AppleIcon size={20} />
            <span>Continue with Apple</span>
          </>
        )}
      </motion.button>

      <p className="av2-gnote">Works with your Apple ID. You can keep your email private with Hide My Email.</p>
    </div>
  );
});
UltimateAppleAuth.displayName = 'UltimateAppleAuth';

/* ────────────────────────────────────────────────────────────────────────────
 * Method switch
 * ──────────────────────────────────────────────────────────────────────────── */

const METHODS = [
  { id: 'phone', label: 'Phone', description: 'SMS', icon: <PhoneIcon size={18} /> },
  { id: 'email', label: 'Email', description: 'Traditional', icon: <MailIcon size={18} /> },
  { id: 'google', label: 'Google', description: 'One-Click', icon: <GoogleIcon size={18} /> },
  { id: 'apple', label: 'Apple', description: 'Private', icon: <AppleIcon size={18} /> },
];

const UltimateMethodToggle = React.memo(({ method, onToggle, disabled = false }) => {
  const handleKeyDown = (event) => {
    if (disabled) return;
    const index = METHODS.findIndex((option) => option.id === method);
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      const next = METHODS[(index + 1) % METHODS.length].id;
      onToggle(next);
      document.getElementById(`login-method-${next}`)?.focus();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      const prev = METHODS[(index - 1 + METHODS.length) % METHODS.length].id;
      onToggle(prev);
      document.getElementById(`login-method-${prev}`)?.focus();
    }
  };

  return (
    <div className="av2-seg" role="tablist" aria-label="Sign in method" onKeyDown={handleKeyDown}>
      {METHODS.map((option) => {
        const isActive = method === option.id;
        return (
          <motion.button
            key={option.id}
            id={`login-method-${option.id}`}
            type="button"
            role="tab"
            aria-selected={isActive}
            tabIndex={isActive ? 0 : -1}
            onClick={() => !disabled && onToggle(option.id)}
            disabled={disabled}
            whileTap={!disabled ? { scale: 0.97 } : undefined}
            className="av2-seg-btn"
          >
            {isActive && (
              <motion.span
                layoutId="loginMethodBackground"
                className="av2-seg-pill"
                initial={false}
                transition={{ type: "spring", stiffness: 500, damping: 34 }}
              />
            )}
            <span className="av2-seg-ico" data-google={option.id === 'google'} data-apple={option.id === 'apple'}>{option.icon}</span>
            <span className="av2-seg-label">{option.label}</span>
            <span className="av2-seg-desc">{option.description}</span>
          </motion.button>
        );
      })}
    </div>
  );
});
UltimateMethodToggle.displayName = 'UltimateMethodToggle';

/* ────────────────────────────────────────────────────────────────────────────
 * Screen
 * ──────────────────────────────────────────────────────────────────────────── */

export default function LoginScreen() {
  const navigate = useNavigate();
  const themeCtx = useTheme?.() || { theme: 'light' };
  const { theme } = themeCtx;
  const {
    user,
    authError,
    isAuthenticated,
    profileResolved,
    needsOnboarding,
    signInWithEmailPassword,
    verifyMFAAndSignIn,
    sendPhoneVerificationCode,
    createRecaptchaVerifier,
    cleanupRecaptchaVerifier
  } = useAuth();

  const [method, setMethod] = useState("email");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [phoneNumber, setPhoneNumber] = useState("");
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState({});
  const [rememberMe, setRememberMe] = useState(true);
  const [recaptchaVerifier, setRecaptchaVerifier] = useState(null);
  const [shakeCard, setShakeCard] = useState(false);
  const [isPhoneValid, setIsPhoneValid] = useState(false);
  // Second factor (TOTP). Populated when signInWithEmailPassword reports
  // `auth/multi-factor-auth-required`; the challenge is resolved below.
  const [mfaChallenge, setMfaChallenge] = useState(null);
  const [mfaCode, setMfaCode] = useState("");

  const emailRef = useRef(null);

  const resolvedTheme = theme === 'system'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : theme;

  // Shake on error
  const triggerShake = useCallback(() => {
    setShakeCard(true);
    setTimeout(() => setShakeCard(false), 600);
  }, []);

  // Redirect if already authenticated — if account has incomplete profile, guide to setup-profile
  useEffect(() => {
    if (!isAuthenticated || !user || !profileResolved) return;
    if (needsOnboarding || user?.isProfileComplete === false) {
      navigate('/setup-profile', { replace: true, state: { welcomeMessage: true, isLogin: true } });
      return;
    }
    clearOnboardingRequired();
    const from = safeReturnPath(new URLSearchParams(window.location.search).get('from'));
    navigate(from, { replace: true, state: { welcomeMessage: true, isLogin: true } });
  }, [isAuthenticated, user, profileResolved, needsOnboarding, navigate]);

  useEffect(() => {
    if (typeof authError !== 'string') return;
    if (!authError.startsWith('Google sign-in') && !authError.startsWith('Apple sign-in')) return;
    setErrors((previous) => ({ ...previous, general: authError }));
    toast.error(authError);
  }, [authError]);

  // Focus the email field only where it won't pop a mobile keyboard unexpectedly.
  useEffect(() => {
    if (method !== "email") return undefined;
    if (typeof window === "undefined" || !window.matchMedia?.("(pointer: fine)").matches) return undefined;
    const timer = setTimeout(() => emailRef.current?.focus({ preventScroll: true }), 340);
    return () => clearTimeout(timer);
  }, [method]);

  // Initialize reCAPTCHA for phone method
  useEffect(() => {
    if (method !== "phone") {
      if (recaptchaVerifier) {
        cleanupRecaptchaVerifier("login-recaptcha-container");
        setRecaptchaVerifier(null);
      }
      return;
    }

    let mounted = true;
    const initializeRecaptcha = async () => {
      try {
        const verifier = await createRecaptchaVerifier("login-recaptcha-container", {
          size: 'invisible',
          callback: () => {}, // token is consumed by the sign-in call
          'expired-callback': () => {
            cleanupRecaptchaVerifier("login-recaptcha-container");
            if (mounted) setRecaptchaVerifier(null);
          }
        });
        if (mounted) setRecaptchaVerifier(verifier);
      } catch (error) {
        __log.warn("reCAPTCHA pre-init notice:", error?.message);
      }
    };

    initializeRecaptcha();

    return () => {
      mounted = false;
      if (method !== "phone") {
        cleanupRecaptchaVerifier("login-recaptcha-container");
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- adding recaptchaVerifier would re-init the widget after it is created
  }, [method, createRecaptchaVerifier, cleanupRecaptchaVerifier]);

  const validateEmail = (email) => {
    if (!email) return "Email is required";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "Please enter a valid email address";
    return null;
  };

  const validatePassword = (password) => {
    if (!password) return "Password is required";
    if (password.length < 6) return "Password must be at least 6 characters";
    return null;
  };

  const validatePhoneNumber = (phone) => {
    if (!phone) return "Phone number is required";
    if (!phone.startsWith('+')) return "Must start with '+'";
    const digits = phone.slice(1).replace(/\D/g, '');
    if (digits.length < 10) return "At least 10 digits";
    if (digits.length > 15) return "Too long";
    return null;
  };

  const handleEmailLogin = async (e) => {
    e?.preventDefault();
    setLoading(true);
    setErrors({});

    const emailError = validateEmail(email);
    const passwordError = validatePassword(password);
    if (emailError || passwordError) {
      setErrors({ email: emailError, password: passwordError });
      setLoading(false);
      triggerShake();
      return;
    }

    try {
      const result = await signInWithEmailPassword(email, password);
      if (result?.requiresMFA) {
        setMfaChallenge({ resolver: result.resolver, hints: result.hints || [] });
        setMfaCode("");
        setLoading(false);
        return;
      }
      if (result?.success) {
        if (result.requiresVerification || result.user?.isUnverified || (result.user?.emailVerified === false && result.user?.authProvider === 'email')) {
          navigate("/verify-email", {
            replace: true,
            state: {
              email: result.user?.email || email,
              userId: result.user?.uid || result.user?.userId,
              fromLogin: true
            }
          });
          return;
        }
        if (rememberMe) localStorage.setItem('rememberMe', 'true');
        else localStorage.removeItem('rememberMe');
        const from = safeReturnPath(new URLSearchParams(window.location.search).get('from'));
        navigate(from, { replace: true, state: { welcomeMessage: true, isLogin: true } });
      } else {
        throw new Error(result?.error || "Login failed");
      }
    } catch (error) {
      let errorMsg = "Login failed";
      let field = "general";
      if (error.message) {
        const msg = error.message.toLowerCase();
        if (msg.includes('user-not-found') || msg.includes('wrong-password')) errorMsg = "Invalid email or password";
        else if (msg.includes('too-many-requests')) errorMsg = "Too many attempts. Try again later.";
        else if (msg.includes('user-disabled')) errorMsg = "This account has been disabled.";
        else if (msg.includes('invalid-email')) { errorMsg = "Invalid email address"; field = "email"; }
        else if (msg.includes('network')) errorMsg = "Network error. Check your connection.";
        else errorMsg = error.message || errorMsg;
      }
      if (field === "email") setErrors({ email: errorMsg });
      else if (field === "password") setErrors({ password: errorMsg });
      else setErrors({ general: errorMsg });
      toast.error(errorMsg);
      triggerShake();
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyMFA = async (e) => {
    e?.preventDefault();
    if (!mfaChallenge?.resolver) return;
    if (!/^\d{6}$/.test(mfaCode.trim())) {
      setErrors({ general: "Enter the 6-digit code from your authenticator app" });
      triggerShake();
      return;
    }
    setLoading(true);
    setErrors({});
    try {
      await verifyMFAAndSignIn(mfaChallenge.resolver, mfaCode.trim());
      if (rememberMe) localStorage.setItem('rememberMe', 'true');
      else localStorage.removeItem('rememberMe');
      const from = safeReturnPath(new URLSearchParams(window.location.search).get('from'));
      navigate(from, { replace: true, state: { welcomeMessage: true, isLogin: true } });
    } catch (error) {
      const msg = (error?.message || '').toLowerCase();
      const errorMsg = msg.includes('invalid') || msg.includes('code')
        ? "That code is incorrect. Please try again."
        : "Verification failed. Please try again.";
      setErrors({ general: errorMsg });
      toast.error(errorMsg);
      triggerShake();
    } finally {
      setLoading(false);
    }
  };

  const handlePhoneLogin = async () => {
    setLoading(true);
    setErrors({});

    const phoneError = validatePhoneNumber(phoneNumber);
    if (phoneError) {
      setErrors({ phone: phoneError });
      toast.error(phoneError);
      setLoading(false);
      triggerShake();
      return;
    }

    try {
      let verifier = recaptchaVerifier;
      if (!verifier) {
        verifier = await createRecaptchaVerifier("login-recaptcha-container");
        setRecaptchaVerifier(verifier);
      }
      const result = await sendPhoneVerificationCode(phoneNumber, verifier);
      navigate("/otp-verification", {
        state: { verificationId: result.verificationId, phoneNumber, isLogin: true },
        replace: true
      });
    } catch (error) {
      let errorMsg = "Failed to send verification code";
      if (error.message) {
        const msg = error.message.toLowerCase();
        if (msg.includes('invalid-phone-number')) errorMsg = "Invalid phone number format";
        else if (msg.includes('too-many-requests')) errorMsg = "Too many attempts. Try again later.";
        else if (msg.includes('quota-exceeded')) errorMsg = "SMS quota exceeded. Please try again later.";
        else if (msg.includes('network')) errorMsg = "Network error. Check your connection.";
        else if (msg.includes('captcha')) errorMsg = "Security check failed. Please refresh and try again.";
        else if (msg.includes('operation-not-allowed')) errorMsg = "Phone sign-in is not enabled for this app.";
        else if (msg.includes('user-not-found')) errorMsg = "No account found with this phone number.";
        else errorMsg = error.message || errorMsg;
      }
      setErrors({ phone: errorMsg });
      toast.error(errorMsg);
      cleanupRecaptchaVerifier("login-recaptcha-container");
      setRecaptchaVerifier(null);
      triggerShake();
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSuccess = (userInfo) => {
    const completedExistingProfile = Boolean(userInfo?.hasExistingProfile && userInfo?.isProfileComplete === true);
    const shouldOnboard = !completedExistingProfile && (
      Boolean(userInfo?.isProfileComplete === false || userInfo?.requiresProfileCompletion || userInfo?.isNewUser) ||
      needsOnboarding
    );
    if (shouldOnboard) {
      toast.success("Welcome to Arvdoul! Let's complete your profile.");
      navigate('/setup-profile', { replace: true, state: { welcomeMessage: true, isLogin: true, userData: userInfo, method: 'google' } });
      return;
    }
    const welcomeName = pickDisplayName([userInfo?.displayName, userInfo?.name, userInfo?.username], { fallback: null });
    toast.success(welcomeName ? `Welcome back, ${welcomeName}!` : 'Welcome back!');
    const from = safeReturnPath(new URLSearchParams(window.location.search).get('from'));
    navigate(from, { replace: true, state: { welcomeMessage: true, displayName: userInfo?.displayName, isLogin: true } });
  };

  const handleGoogleError = (error) => {
    setErrors({ general: error.message });
    toast.error(error.message || "Google authentication failed");
    triggerShake();
    if (error?.isUserNotFound || error?.code === 'auth/user-not-found' || error?.message?.includes('sign up')) {
      setTimeout(() => {
        navigate("/signup/step1", { state: { fromLogin: true } });
      }, 1800);
    }
  };

  const handleAppleSuccess = (userInfo) => {
    const completedExistingProfile = Boolean(userInfo?.hasExistingProfile && userInfo?.isProfileComplete === true);
    const shouldOnboard = !completedExistingProfile && (
      Boolean(userInfo?.isProfileComplete === false || userInfo?.requiresProfileCompletion || userInfo?.isNewUser) ||
      needsOnboarding
    );
    if (shouldOnboard) {
      toast.success("Welcome to Arvdoul! Let's complete your profile.");
      navigate('/setup-profile', { replace: true, state: { welcomeMessage: true, isLogin: true, userData: userInfo, method: 'apple' } });
      return;
    }
    const welcomeName = pickDisplayName([userInfo?.displayName, userInfo?.name, userInfo?.username], { fallback: null });
    toast.success(welcomeName ? `Welcome back, ${welcomeName}!` : 'Welcome back!');
    const from = safeReturnPath(new URLSearchParams(window.location.search).get('from'));
    navigate(from, { replace: true, state: { welcomeMessage: true, displayName: userInfo?.displayName, isLogin: true } });
  };

  const handleAppleError = (error) => {
    setErrors({ general: error.message });
    toast.error(error.message || "Apple authentication failed");
    triggerShake();
  };

  const handleForgotPassword = () => {
    if (!email) {
      toast.error("Please enter your email first");
      return;
    }
    const emailError = validateEmail(email);
    if (emailError) {
      setErrors({ email: emailError });
      toast.error(emailError);
      return;
    }
    navigate(`/forgot-password?email=${encodeURIComponent(email)}`);
  };

  const rootVariables = resolvedTheme === 'dark' ? THEMES.dark : THEMES.light;
  const year = new Date().getFullYear();
  const canSubmitEmail = !loading && !!email && !!password;
  const canSubmitPhone = !loading && isPhoneValid;

  return (
    <MotionConfig reducedMotion="user">
      <div className="av2-root" style={rootVariables} data-theme={resolvedTheme}>
        <style>{STYLES}</style>

        <div className="av2-bg" aria-hidden="true">
          <span className="av2-orb av2-orb-a" />
          <span className="av2-orb av2-orb-b" />
          <span className="av2-orb av2-orb-c" />
          <span className="av2-dots" />
        </div>

        <main className="av2-shell">
          <motion.div
            className="av2-wrap"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
          >
            <motion.section
              className="av2-card"
              aria-labelledby="login-title"
              animate={shakeCard ? { x: [0, -10, 10, -10, 10, 0] } : { x: 0 }}
              transition={{ duration: 0.5 }}
            >
              <span className="av2-spec" aria-hidden="true" />
              <span className="av2-rim" aria-hidden="true" />

              <header>
                <h1 id="login-title" className="av2-h1">Welcome Back</h1>
                <p className="av2-sub">Sign in to continue to Arvdoul</p>
              </header>

              <div className="av2-body">
                {mfaChallenge ? (
                  <form
                    className="av2-panel"
                    onSubmit={handleVerifyMFA}
                    noValidate
                    aria-label="Two-factor authentication"
                  >
                    <div>
                      <div className="av2-label-row">
                        <label htmlFor="login-mfa-code" className="av2-label">
                          Authentication code <span className="av2-req" aria-hidden="true">*</span>
                        </label>
                      </div>
                      <p className="av2-sub" style={{ marginBottom: 10 }}>
                        Enter the 6-digit code from your authenticator app.
                      </p>
                      <div className="av2-field" data-disabled={!!loading}>
                        <span className="av2-field-ico"><LockIcon size={19} /></span>
                        <input
                          id="login-mfa-code"
                          name="mfa-code"
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          className="av2-input"
                          value={mfaCode}
                          onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                          placeholder="123456"
                          disabled={loading}
                          autoFocus
                        />
                      </div>
                    </div>

                    <button type="submit" className="av2-btn" data-loading={loading} disabled={loading}>
                      {loading ? "Verifying…" : "Verify & sign in"}
                    </button>
                    <button
                      type="button"
                      className="av2-btn-alt"
                      onClick={() => { setMfaChallenge(null); setMfaCode(""); setErrors({}); }}
                      disabled={loading}
                    >
                      Back
                    </button>
                  </form>
                ) : (
                <>
                <div className="av2-divider" aria-hidden="true">Sign in with</div>

                <UltimateMethodToggle method={method} onToggle={setMethod} disabled={loading} />

                <AnimatePresence mode="wait">
                  {method === "email" && (
                    <motion.form
                      key="email"
                      role="tabpanel"
                      aria-labelledby="login-method-email"
                      initial={{ opacity: 0, x: -20 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: 20 }}
                      onSubmit={handleEmailLogin}
                      noValidate
                      className="av2-panel"
                    >
                      <div>
                        <div className="av2-label-row">
                          <label htmlFor="login-email" className="av2-label" data-invalid={!!errors.email}>
                            Email Address <span className="av2-req" aria-hidden="true">*</span>
                          </label>
                        </div>
                        <div className="av2-field" data-invalid={!!errors.email} data-disabled={!!loading}>
                          <span className="av2-field-ico"><MailIcon size={19} /></span>
                          <input
                            ref={emailRef}
                            id="login-email"
                            name="email"
                            type="email"
                            className="av2-input"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder="you@example.com"
                            disabled={loading}
                            autoComplete="email"
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            aria-invalid={!!errors.email}
                            aria-describedby={errors.email ? "login-email-error" : undefined}
                          />
                        </div>
                        <FieldError id="login-email-error" message={errors.email} />
                      </div>

                      <div>
                        <div className="av2-label-row">
                          <label htmlFor="login-password" className="av2-label" data-invalid={!!errors.password}>
                            Password <span className="av2-req" aria-hidden="true">*</span>
                          </label>
                          <button type="button" className="av2-link" onClick={handleForgotPassword} disabled={loading}>
                            Forgot password?
                          </button>
                        </div>
                        <div className="av2-field" data-invalid={!!errors.password} data-disabled={!!loading}>
                          <span className="av2-field-ico"><LockIcon size={19} /></span>
                          <input
                            id="login-password"
                            name="password"
                            type={showPassword ? "text" : "password"}
                            className="av2-input"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder="Enter your password"
                            disabled={loading}
                            autoComplete="current-password"
                            aria-invalid={!!errors.password}
                            aria-describedby={errors.password ? "login-password-error" : undefined}
                          />
                          <button
                            type="button"
                            className="av2-iconbtn"
                            onClick={() => setShowPassword(!showPassword)}
                            disabled={loading}
                            aria-label={showPassword ? "Hide password" : "Show password"}
                            aria-pressed={showPassword}
                          >
                            {showPassword ? <EyeOffIcon size={19} /> : <EyeIcon size={19} />}
                          </button>
                        </div>
                        <FieldError id="login-password-error" message={errors.password} />
                      </div>

                      <label className="av2-remember" htmlFor="remember">
                        <input
                          type="checkbox"
                          id="remember"
                          checked={rememberMe}
                          onChange={(e) => setRememberMe(e.target.checked)}
                          disabled={loading}
                        />
                        <span className="av2-box" aria-hidden="true"><CheckIcon size={13} stroke={3.2} /></span>
                        <span>Remember me on this device</span>
                      </label>

                      <motion.button
                        type="submit"
                        disabled={!canSubmitEmail}
                        whileTap={canSubmitEmail ? { scale: 0.98 } : undefined}
                        className="av2-btn"
                        data-loading={loading}
                      >
                        {loading ? (
                          <>
                            <SpinnerIcon size={19} />
                            <span>Signing in...</span>
                          </>
                        ) : (
                          <span>Sign In with Email</span>
                        )}
                      </motion.button>
                    </motion.form>
                  )}

                  {method === "phone" && (
                    <motion.div
                      key="phone"
                      role="tabpanel"
                      aria-labelledby="login-method-phone"
                      initial={{ opacity: 0, x: 20 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -20 }}
                      className="av2-panel"
                    >
                      <UltimatePhoneInput
                        value={phoneNumber}
                        onChange={setPhoneNumber}
                        error={errors.phone}
                        disabled={loading}
                        onValidationChange={setIsPhoneValid}
                      />
                      <motion.button
                        type="button"
                        onClick={handlePhoneLogin}
                        disabled={!canSubmitPhone}
                        whileTap={canSubmitPhone ? { scale: 0.98 } : undefined}
                        className="av2-btn"
                        data-loading={loading}
                      >
                        {loading ? (
                          <>
                            <SpinnerIcon size={19} />
                            <span>Sending Code...</span>
                          </>
                        ) : (
                          <>
                            <span>Send Verification Code</span>
                            <SendIcon size={18} />
                          </>
                        )}
                      </motion.button>
                      <p className="av2-note">We'll send a 6-digit code to your phone</p>
                    </motion.div>
                  )}

                  {method === "google" && (
                    <motion.div
                      key="google"
                      role="tabpanel"
                      aria-labelledby="login-method-google"
                      initial={{ opacity: 0, x: 20 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -20 }}
                      className="av2-panel"
                    >
                      <UltimateGoogleAuth onSuccess={handleGoogleSuccess} onError={handleGoogleError} loading={loading} />
                      <div className="av2-alt">
                        <button type="button" className="av2-btn-alt" onClick={() => setMethod("email")}>
                          <MailIcon size={17} />
                          Email
                        </button>
                        <button type="button" className="av2-btn-alt" onClick={() => setMethod("phone")}>
                          <PhoneIcon size={17} />
                          Phone
                        </button>
                      </div>
                    </motion.div>
                  )}

                  {method === "apple" && (
                    <motion.div
                      key="apple"
                      role="tabpanel"
                      aria-labelledby="login-method-apple"
                      initial={{ opacity: 0, x: 20 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -20 }}
                      className="av2-panel"
                    >
                      <UltimateAppleAuth
                        onSuccess={handleAppleSuccess}
                        onError={handleAppleError}
                        onSwitchMethod={(nextMethod) => {
                          setErrors({});
                          setMethod(nextMethod);
                        }}
                        loading={loading}
                      />
                      <div className="av2-alt">
                        <button type="button" className="av2-btn-alt" onClick={() => setMethod("email")}>
                          <MailIcon size={17} />
                          Email
                        </button>
                        <button type="button" className="av2-btn-alt" onClick={() => setMethod("google")}>
                          <GoogleIcon size={17} />
                          Google
                        </button>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {errors.general && (
                  <motion.div initial={{ opacity: 0, y: -5 }} animate={{ opacity: 1, y: 0 }} className="av2-alert" role="alert">
                    <AlertIcon size={16} />
                    <span>{errors.general}</span>
                  </motion.div>
                )}

                <p className="av2-switch">
                  Don't have an account?
                  <Link to="/signup/step1">Sign up now</Link>
                </p>
                </>
                )}
              </div>
            </motion.section>

            <footer>
              <p className="av2-secure">
                <span><LockIcon size={14} />Encrypted in transit (TLS)</span>
                <i aria-hidden="true" />
                <span><ShieldCheckIcon size={14} />Protected by Firebase Auth</span>
              </p>
              <nav aria-label="Legal and platform links" className="av2-legal-links">
                <Link to="/about">About</Link>
                <Link to="/privacy">Privacy</Link>
                <Link to="/terms">Terms</Link>
                <Link to="/cookies">Cookies</Link>
                <Link to="/contact">Contact</Link>
              </nav>
              <p className="av2-foot">© {year} Arvdoul</p>
            </footer>
          </motion.div>
        </main>

        {/* reCAPTCHA container */}
        <div id="login-recaptcha-container" className="av2-recaptcha" />
      </div>
    </MotionConfig>
  );
}

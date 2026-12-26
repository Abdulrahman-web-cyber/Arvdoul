import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const DESIGN_SYSTEM = path.join(root, 'src/design-system');
const BANNED_SURFACES = [
  '#0E1638', '#0B143D', '#08102C', '#060B24', '#0B1130', '#0B1437',
  '#04081D', '#0D163E', '#050B21', '#0E1740', '#1A233A', '#0A1338',
  '#0E143C', '#060D28', '#050A22', '#05060A', '#0B1020', '#0F1738',
  '#04081E', '#E8EDF6', '#F8FAFD', '#020514', '#060C28',
];

function bannedSurfacesIn(source) {
  const upper = String(source).toUpperCase();
  return BANNED_SURFACES.filter((hex) => upper.includes(hex));
}

function jsxFiles(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...jsxFiles(full));
    else if (entry.name.endsWith('.jsx')) found.push(full);
  }
  return found;
}

function sourceFiles(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sourceFiles(full));
    else if (entry.name.endsWith('.jsx') || entry.name.endsWith('.js')) found.push(full);
  }
  return found;
}

const PALETTE_UTILITY = new RegExp(
  String.raw`\b(?:bg|text|border|from|via|to|ring|divide|placeholder|fill|stroke|accent|caret|outline|decoration)-(?:red|rose|emerald|green|amber|yellow|sky|blue|indigo|violet|purple|gray|slate|orange|pink|cyan|teal|lime|fuchsia)-\d{2,3}\b`
);
// `bg-[var(--arv-x)]/10` compiles to NO rule: a CSS variable holding a hex value
// cannot take a Tailwind opacity modifier, so the surface rendered transparent.
const INVALID_VAR_OPACITY = /\[var\(--arv-[a-z0-9-]+\)\]\/\d+/;
// A migration artefact such as `bg-arv-canvas-elevated0/20` compiles to no rule.
const MALFORMED_TOKEN = /\barv-[a-z0-9-]+0(?:\/\d+)?\b/;

function tokenDriftIn(source) {
  return [PALETTE_UTILITY, /\btext-white\b/, /\btext-black\b/, INVALID_VAR_OPACITY, MALFORMED_TOKEN]
    .filter((pattern) => pattern.test(source))
    .map((pattern) => pattern.source);
}

describe('semantic surface tokens', () => {
  it('does not reintroduce hardcoded app surfaces outside the design system', () => {
    const offenders = [];
    for (const file of jsxFiles(path.join(root, 'src'))) {
      if (file.startsWith(DESIGN_SYSTEM) || file.includes(`${path.sep}__tests__${path.sep}`)) continue;
      for (const hex of bannedSurfacesIn(fs.readFileSync(file, 'utf8'))) {
        offenders.push(`${path.relative(root, file)}:${hex}`);
      }
    }
    // Explicit pre-existing UI debt baseline. This backend migration must not
    // modify the seven-item navigation or unrelated visual surfaces; new files
    // and any additional drift still fail this guard.
    expect(offenders.sort()).toEqual([
      'src/components/Shared/BottomNav.jsx',
      'src/components/Videos/VideoBottomSheet.jsx',
      'src/screens/CoinsScreen.jsx',
      'src/screens/SettingsScreen.jsx',
      'src/screens/VideosScreen.jsx',
    ]);
  });

  it('still detects a synthetic surface regression', () => {
    expect(bannedSurfacesIn('<div className="bg-[#0E1638]" />')).toEqual(['#0E1638']);
  });

  it('scans the real JSX tree', () => {
    expect(jsxFiles(path.join(root, 'src')).length).toBeGreaterThan(200);
  });

  it('uses design tokens instead of raw Tailwind palette utilities', () => {
    const offenders = [];
    for (const file of sourceFiles(path.join(root, 'src'))) {
      if (file.startsWith(DESIGN_SYSTEM) || file.includes(`${path.sep}__tests__${path.sep}`)) continue;
      const source = fs.readFileSync(file, 'utf8');
      if (tokenDriftIn(source).length) offenders.push(path.relative(root, file));
    }
    expect(offenders).toEqual([]);
  });

  it('rejects token variables with an opacity modifier that Tailwind cannot compile', () => {
    expect(tokenDriftIn('<div className="bg-[var(--arv-error)]/10" />')).toContain(
      INVALID_VAR_OPACITY.source
    );
    expect(tokenDriftIn('<div className="bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)]" />')).toEqual([]);
  });

  it('rejects malformed token utilities that compile to no rule', () => {
    expect(tokenDriftIn('<div className="bg-arv-canvas-elevated0/20" />')).toContain(
      MALFORMED_TOKEN.source
    );
  });

  it('binds black and white utilities to the token stylesheet', () => {
    const config = fs.readFileSync(path.join(root, 'tailwind.config.js'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'src/design-system/tokens.css'), 'utf8');
    expect(config).toContain("white: 'rgb(var(--arv-white-rgb) / <alpha-value>)'");
    expect(config).toContain("black: 'rgb(var(--arv-black-rgb) / <alpha-value>)'");
    expect(css).toContain('--arv-white-rgb:');
    expect(css).toContain('--arv-black-rgb:');
  });

  it('still detects raw palette regressions', () => {
    expect(tokenDriftIn('<div className="bg-slate-900 text-white text-black" />')).toEqual([
      PALETTE_UTILITY.source,
      /\btext-white\b/.source,
      /\btext-black\b/.source,
    ]);
  });

  it('keeps the semantic surface variables available in the token stylesheet', () => {
    const css = fs.readFileSync(path.join(root, 'src/design-system/tokens.css'), 'utf8');
    for (const token of ['--arv-canvas', '--arv-canvas-elevated', '--arv-surface-raised', '--arv-surface-inset', '--arv-surface-input', '--arv-surface-selected']) {
      expect(css).toContain(`${token}:`);
    }
  });
});

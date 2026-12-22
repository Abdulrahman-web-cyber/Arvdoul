import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';

const manifest = JSON.parse(fs.readFileSync('public/manifest.json', 'utf8'));
const routes = fs.readFileSync('src/routes/AppRoutes.jsx', 'utf8');

describe('PWA manifest routes', () => {
  it('every shortcut URL resolves to a declared route', () => {
    for (const shortcut of manifest.shortcuts || []) {
      expect(routes).toContain(`path="${shortcut.url}"`);
    }
  });
});

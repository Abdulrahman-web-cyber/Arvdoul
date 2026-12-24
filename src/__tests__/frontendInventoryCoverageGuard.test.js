import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const ROUTES_FILE = path.join(root, 'src/routes/AppRoutes.jsx');
const INVENTORY_FILE = path.join(root, 'docs/frontend/frontend-route-inventory.json');
const ALLOWED_STATUS = new Set([
  'not-assessed',
  'assessed',
  'assessed-redirect',
  'designed',
  'in-implementation',
  'implemented',
  'functionally-verified',
  'visually-verified',
  'complete',
]);

function liveRoutePaths() {
  const src = fs.readFileSync(ROUTES_FILE, 'utf8').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
  return [...src.matchAll(/<Route\s+path="([^"]+)"/g)].map((match) => match[1]);
}

describe('frontend route inventory coverage', () => {
  it('lists every live route exactly once', () => {
    const inventory = JSON.parse(fs.readFileSync(INVENTORY_FILE, 'utf8'));
    const routes = inventory.routes || [];
    const inventoryPaths = routes.map((route) => route.path);
    const livePaths = liveRoutePaths();

    expect(livePaths.length).toBeGreaterThan(170);
    expect(new Set(inventoryPaths).size).toBe(inventoryPaths.length);
    expect(new Set(livePaths)).toEqual(new Set(inventoryPaths));
    expect(inventory.total).toBe(routes.length);
  });

  it('gives every route its access, layout, feature and explicit status', () => {
    const inventory = JSON.parse(fs.readFileSync(INVENTORY_FILE, 'utf8'));
    for (const route of inventory.routes) {
      expect(route.path).toBeTruthy();
      expect(route.component).toBeTruthy();
      expect(route.feature).toBeTruthy();
      expect(['app', 'admin', 'public']).toContain(route.layout);
      expect(['public', 'protected', 'admin', 'redirect']).toContain(route.access);
      expect(ALLOWED_STATUS.has(route.status)).toBe(true);
    }
  });
});

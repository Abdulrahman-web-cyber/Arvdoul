import fs from 'node:fs';
import path from 'node:path';
import { parse } from '@babel/parser';

const ROOT = process.cwd();
const ROUTES_SOURCE = 'src/routes/AppRoutes.jsx';
const ROUTES_OUT = 'docs/frontend/frontend-route-inventory.json';
const COMPONENTS_OUT = 'docs/frontend/frontend-component-inventory.json';
const COMPONENT_ROOTS = ['src/screens', 'src/components', 'src/layouts'];

const PUBLIC_LAYOUT_PATHS = [
  '/intro', '/login', '/signup', '/forgot-password', '/reset-password',
  '/verify-email', '/about', '/privacy', '/terms', '/cookies', '/contact',
  '/help', '/sitemap', '/otp',
];

const FEATURE_RULES = [
  [/^\/(admin|owner)/, 'admin'],
  [/^\/(messages|chat|call|calls)/, 'chat'],
  [/^\/(videos?|sparks|reels?|watch)/, 'sparks'],
  [/^\/(create-post|create-story|create|compose|studio|editor)/, 'creation'],
  [/^\/(profile|profiles|passport|u\/|me)/, 'profile'],
  [/^\/(coins|wallet|payments?|subscribe|subscription|earnings|payouts?|store)/, 'finance'],
  [/^\/(search|discover|explore)/, 'discovery'],
  [/^\/(community|communities|channels)/, 'communities'],
  [/^\/(event|events)/, 'events'],
  [/^\/(live|spaces?|audio-room)/, 'liveSpaces'],
  [/^\/(stories|vibes?|archived-stories)/, 'vibes'],
  [/^\/(ads?|marketing|campaigns)/, 'ads'],
  [/^\/(notifications|settings|support|help-center|safety|legal|audit|system)/, 'system'],
  [/^\/(intro|login|signup|forgot-password|reset-password|verify-email|otp)/, 'auth'],
  [/^\/(about|privacy|terms|cookies|contact|help|sitemap)/, 'public'],
  [/^\/home/, 'home'],
];

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
  } catch {
    return null;
  }
};

const deriveFeature = (routePath, access) => {
  if (access === 'admin') return 'admin';
  const match = FEATURE_RULES.find(([re]) => re.test(routePath));
  return match ? match[1] : 'other';
};

const deriveLayout = (routePath, access) => {
  if (access === 'admin') return 'admin';
  if (PUBLIC_LAYOUT_PATHS.some((p) => routePath === p || routePath.startsWith(`${p}/`))) return 'public';
  return 'app';
};

function parseRoutes() {
  const source = fs.readFileSync(path.join(ROOT, ROUTES_SOURCE), 'utf8');
  const ast = parse(source, { sourceType: 'module', plugins: ['jsx'] });
  const parsed = [];

  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    if (node.type === 'JSXElement' && node.openingElement?.name?.name === 'Route') {
      const pathAttr = node.openingElement.attributes.find(
        (attr) => attr.type === 'JSXAttribute' && attr.name?.name === 'path',
      );
      const routePath = pathAttr?.value?.value;
      if (typeof routePath === 'string') {
        const names = [];
        let redirectTo = null;
        const collect = (child) => {
          if (!child || typeof child !== 'object') return;
          if (Array.isArray(child)) {
            for (const item of child) collect(item);
            return;
          }
          if (child.type === 'JSXElement') {
            const name = child.openingElement?.name?.name;
            if (name) names.push(name);
            if (name === 'Navigate' || name === 'RedirectProfilePosts') {
              const to = child.openingElement.attributes.find(
                (attr) => attr.type === 'JSXAttribute' && attr.name?.name === 'to',
              );
              if (to?.value?.value) redirectTo = to.value.value;
            }
          }
          for (const key of Object.keys(child)) {
            if (['loc', 'start', 'end', 'leadingComments', 'trailingComments', 'innerComments'].includes(key)) continue;
            collect(child[key]);
          }
        };
        collect(node.children);
        collect(node.openingElement.attributes);
        const access = names.includes('AdminRoute')
          ? 'admin'
          : names.includes('ProtectedRoute')
            ? 'protected'
            : redirectTo
              ? 'redirect'
              : 'public';
        const component = names.find(
          (name) => /Screen$|^Create|^Edit|^Post|^Profile|^Sparks|^Redirect/.test(name)
            && !/Boundary|Provider|Route|Layout|Outlet|Suspense/.test(name),
        ) || names.find(
          (name) => /Route$/.test(name)
            && !/^(Protected|Public|Admin|Private|Index)Route$/.test(name)
            && !/Boundary|Provider|Layout|Outlet|Suspense/.test(name),
        ) || names.find(
          (name) => /^[A-Z]/.test(name) && !/Boundary|Provider|Route|Layout|Outlet|Suspense/.test(name),
        ) || (redirectTo ? 'Navigate' : null);
        if (!component) {
          throw new Error(`Route "${routePath}" has no resolvable screen component.`);
        }
        parsed.push({ path: routePath, line: node.loc?.start?.line ?? null, component, access, redirectTo });
      }
    }
    for (const key of Object.keys(node)) {
      if (['loc', 'start', 'end', 'leadingComments', 'trailingComments', 'innerComments'].includes(key)) continue;
      walk(node[key]);
    }
  };

  walk(ast.program);
  return parsed;
}

function syncRoutes() {
  const previous = readJson(ROUTES_OUT);
  const previousByPath = new Map((previous?.routes || []).map((route) => [route.path, route]));
  const unique = [];
  const seen = new Set();
  for (const route of parseRoutes()) {
    if (seen.has(route.path)) continue;
    seen.add(route.path);
    const old = previousByPath.get(route.path) || {};
    unique.push({
      path: route.path,
      line: route.line,
      component: route.component,
      access: route.access,
      redirectTo: route.redirectTo,
      status: old.status || (route.access === 'redirect' ? 'assessed-redirect' : 'assessed'),
      feature: old.feature || deriveFeature(route.path, route.access),
      layout: old.layout || deriveLayout(route.path, route.access),
    });
  }
  const unchanged = previous && JSON.stringify(previous.routes) === JSON.stringify(unique);
  const output = {
    generatedFrom: ROUTES_SOURCE,
    total: unique.length,
    routes: unique,
    updatedAt: unchanged ? previous.updatedAt : new Date().toISOString(),
    note: 'Generated from the AppRoutes.jsx AST. Status is authored evidence and is preserved by the sync script.',
  };
  fs.mkdirSync(path.dirname(path.join(ROOT, ROUTES_OUT)), { recursive: true });
  fs.writeFileSync(path.join(ROOT, ROUTES_OUT), `${JSON.stringify(output, null, 2)}\n`);
  return unique.length;
}

function componentFiles() {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.jsx') || entry.name.endsWith('.js')) files.push(full);
    }
  };
  for (const dir of COMPONENT_ROOTS) {
    if (fs.existsSync(path.join(ROOT, dir))) walk(path.join(ROOT, dir));
  }
  return files;
}

function deriveKind(file) {
  const base = path.basename(file);
  if (/(?:Modal|Drawer|Sheet|Dialog|Popover|Menu|Tooltip|Banner|Toast|ConfirmProvider)/.test(base)) return 'overlay';
  if (file.startsWith('src/screens/')) return 'screen';
  if (file.startsWith('src/layouts/')) return 'layout';
  return 'component';
}

function syncComponents() {
  const previous = readJson(COMPONENTS_OUT);
  const previousByFile = new Map((previous?.items || []).map((item) => [item.file, item]));
  const items = componentFiles()
    .map((file) => path.relative(ROOT, file).replace(/\\/g, '/'))
    .sort()
    .map((file) => {
      const old = previousByFile.get(file) || {};
      return {
        file,
        kind: old.kind || deriveKind(file),
        status: old.status || 'assessed',
      };
    });
  const counts = items.reduce((acc, item) => {
    acc[item.kind] = (acc[item.kind] || 0) + 1;
    return acc;
  }, {});
  const output = {
    generatedFrom: COMPONENT_ROOTS,
    total: items.length,
    counts,
    note: 'Every screen, layout, component and overlay module is listed. Status advances only with code + test + rendered verification evidence.',
    items,
  };
  fs.writeFileSync(path.join(ROOT, COMPONENTS_OUT), `${JSON.stringify(output, null, 2)}\n`);
  return items.length;
}

const routes = syncRoutes();
const components = syncComponents();
console.log(`frontend inventory synced: ${routes} routes, ${components} component modules`);

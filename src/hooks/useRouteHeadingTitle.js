import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

const TITLE_SUFFIX = ' · Arvdoul';

// Fallback labels keep the tab title meaningful while a lazy screen is still
// mounting (and for detail routes whose heading arrives with remote data).
const ROUTE_LABELS = [
  ['/messages/new', 'New message'],
  ['/messages', 'Messages'],
  ['/notifications', 'Notifications'],
  ['/search', 'Search'],
  ['/explore', 'Explore'],
  ['/profile/settings', 'Settings'],
  ['/profile', 'Profile'],
  ['/u/', 'Profile'],
  ['/post/', 'Post'],
  ['/sparks', 'Sparks'],
  ['/videos', 'Sparks'],
  ['/reels', 'Sparks'],
  ['/stories', 'Vibes'],
  ['/settings', 'Settings'],
  ['/create-post', 'Create post'],
  ['/create-story', 'Create Vibe'],
  ['/menu', 'Menu'],
  ['/coins', 'Coins'],
  ['/wallet', 'Wallet'],
  ['/subscription', 'Subscription'],
  ['/community', 'Communities'],
  ['/event', 'Events'],
  ['/marketplace', 'Marketplace'],
  ['/sounds', 'Sounds'],
  ['/spaces', 'Spaces'],
  ['/live', 'Live'],
  ['/rankings', 'Rankings'],
  ['/achievements', 'Achievements'],
  ['/titles', 'Titles'],
  ['/progress', 'Progress'],
  ['/passport', 'Digital passport'],
  ['/saved', 'Saved'],
  ['/collections', 'Collections'],
  ['/offline', 'Offline activity'],
  ['/help', 'Help'],
  ['/admin', 'Admin'],
  ['/home', 'Home'],
  ['/', 'Home'],
];

export function fallbackRouteTitle(pathname = '/') {
  const path = String(pathname || '/');
  const match = ROUTE_LABELS.find(([prefix]) => (
    prefix === '/' ? path === '/' : path === prefix || path.startsWith(prefix)
  ));
  return match?.[1] || 'Arvdoul';
}

export function deriveDocumentTitle(heading = '', pathname = '/') {
  const text = String(heading || '').replace(/\s+/g, ' ').trim();
  const title = text || fallbackRouteTitle(pathname) || 'Arvdoul';
  return title.includes('Arvdoul') ? title : `${title}${TITLE_SUFFIX}`;
}

/**
 * Keeps the browser tab honest on authenticated routes. Public pages already
 * set their own title through `useDocumentHead`; this covers the app shell,
 * where a lazy screen's first paint used to leave the previous tab title in
 * place indefinitely. The visible h1 wins, with a route fallback while data
 * (and therefore the heading) is still loading.
 */
export function useRouteHeadingTitle() {
  const { pathname } = useLocation();
  const [announcement, setAnnouncement] = useState('');
  const isFirstRouteRef = useRef(true);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const initialRoute = isFirstRouteRef.current;
    isFirstRouteRef.current = false;
    let cancelled = false;
    let observer = null;
    let settleTimer = null;

    const apply = (heading) => {
      const title = deriveDocumentTitle(heading, pathname);
      document.title = title;
      if (!initialRoute) {
        setAnnouncement(`Navigated to ${title.replace(TITLE_SUFFIX, '')}`);
      }
    };

    const scan = () => {
      const root = document.getElementById('main-content') || document.querySelector('main');
      const heading = root?.querySelector('h1, [data-screen-title]') || document.querySelector('main h1');
      const text = heading?.textContent?.trim();
      if (!text) return false;
      apply(text);
      return true;
    };

    const start = () => {
      if (cancelled) return;
      setAnnouncement('');
      if (scan()) return;
      const root = document.getElementById('main-content') || document.body;
      if (typeof MutationObserver !== 'undefined' && root) {
        observer = new MutationObserver(() => {
          if (scan()) {
            observer?.disconnect();
            observer = null;
          }
        });
        observer.observe(root, { childList: true, subtree: true, characterData: true });
      }
      settleTimer = window.setTimeout(() => {
        if (!cancelled && !scan()) apply('');
        observer?.disconnect();
        observer = null;
      }, 1200);
    };

    const frame = typeof window !== 'undefined' && window.requestAnimationFrame
      ? window.requestAnimationFrame(start)
      : window.setTimeout(start, 0);

    return () => {
      cancelled = true;
      observer?.disconnect();
      if (settleTimer) window.clearTimeout(settleTimer);
      if (typeof window !== 'undefined' && window.cancelAnimationFrame) window.cancelAnimationFrame(frame);
      else window.clearTimeout(frame);
    };
  }, [pathname]);

  return announcement;
}

export default useRouteHeadingTitle;

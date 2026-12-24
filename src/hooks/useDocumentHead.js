import { useEffect } from 'react';

const FALLBACK_ORIGIN = 'https://arvdoul-8057b.web.app';

// Public routes are the only indexable surfaces, so the document head is
// applied directly instead of relying on a head manager that can silently
// no-op in the running bundle.
export function useDocumentHead({ title, description, canonicalPath = '/' } = {}) {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const pageTitle = title
      ? (title.includes('Arvdoul') ? title : `${title} · Arvdoul`)
      : 'Arvdoul';
    document.title = pageTitle;

    const setMeta = (attribute, key, value) => {
      if (!value) return;
      let element = document.head.querySelector(`meta[${attribute}="${key}"]`);
      if (!element) {
        element = document.createElement('meta');
        element.setAttribute(attribute, key);
        document.head.appendChild(element);
      }
      element.setAttribute('content', value);
    };

    setMeta('name', 'description', description);
    setMeta('property', 'og:title', pageTitle);
    setMeta('property', 'og:description', description);
    setMeta('name', 'twitter:title', pageTitle);
    setMeta('name', 'twitter:description', description);

    const origin = typeof window !== 'undefined' ? window.location.origin : FALLBACK_ORIGIN;
    const canonicalUrl = `${origin}${canonicalPath}`;
    setMeta('property', 'og:url', canonicalUrl);

    let canonical = document.head.querySelector('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.setAttribute('rel', 'canonical');
      document.head.appendChild(canonical);
    }
    canonical.setAttribute('href', canonicalUrl);
  }, [title, description, canonicalPath]);
}

export default useDocumentHead;

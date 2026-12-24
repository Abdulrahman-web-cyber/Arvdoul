// src/screens/CreatePost/CreateLink.jsx
import { logger as __log } from '../../utils/Logger.js';
import React, { useEffect, useCallback, useState, useRef, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { CheckCircle2, Edit3, Eye, Link2, Save } from 'lucide-react';
import { callFunction, FUNCTIONS } from '../../services/callableService.js';
import LoadingSpinner from '../../components/Shared/LoadingSpinner';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { LazyImage } from '../../components/Shared/LazyImage';
import { useCreatePostState, useCreatePostServices } from './CreatePostContext.jsx';
import { INPUT_CLASS, SURFACE_GLASS_CLASS } from './createPostConstants.js';

const MAX_URL_LENGTH = 2048;
const MAX_TITLE_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 500;
const SCRAPE_DEBOUNCE = 700;

const LinkPreviewCard = React.memo(({ metadata }) => {
  if (!metadata) return null;
  const { title, description, image, siteName } = metadata;
  return (
    <div className={`${SURFACE_GLASS_CLASS} p-5 space-y-2.5`}>
      <p className="text-[11px] font-semibold uppercase tracking-wider text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]">
        Link Card Preview
      </p>
      {image && (
        <LazyImage
          src={image}
          alt={title || 'Link preview image'}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="w-full h-44 object-cover rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]"
          onError={(e) => {
            e.currentTarget.style.display = 'none';
          }}
        />
      )}
      <h3 className="font-semibold text-base text-arv-ink dark:text-arv-ink line-clamp-2">
        {title || 'Untitled link'}
      </h3>
      {description && (
        <p className="text-sm text-arv-ink-secondary dark:text-arv-ink line-clamp-3">
          {description}
        </p>
      )}
      {siteName && <p className="text-xs font-medium text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]">{siteName}</p>}
    </div>
  );
});

export default function CreateLink() {
  const { state, dispatch } = useCreatePostState();
  const { saveDraft, autoSaveStatus, lastSavedAt } = useCreatePostServices();

  const link = state.typeData.link;
  const content = state.content || '';

  const [scraping, setScraping] = useState(false);
  const [scrapeNotice, setScrapeNotice] = useState('');
  const [thumbError, setThumbError] = useState('');
  const [customThumbnail, setCustomThumbnail] = useState(link.thumbnail || '');
  const [previewOpen, setPreviewOpen] = useState(false);

  // Sync local custom thumbnail input when a draft or edit payload loads
  useEffect(() => {
    setCustomThumbnail(link.thumbnail || '');
  }, [link.thumbnail]);

  const normalizedUrl = useMemo(() => (link.url || '').trim(), [link.url]);

  const isValidUrl = useMemo(() => {
    if (!normalizedUrl) return false;
    try {
      const url = new URL(normalizedUrl);
      return ['http:', 'https:'].includes(url.protocol);
    } catch {
      return false;
    }
  }, [normalizedUrl]);

  const metadata = link.metadata || null;
  const urlRef = useRef(normalizedUrl);
  const titleRef = useRef(link.title || '');
  titleRef.current = link.title || '';
  const metadataRef = useRef(metadata);
  metadataRef.current = metadata;

  const requestIdRef = useRef(0);
  const scrapeTimerRef = useRef(null);

  const scrapeLink = useCallback(
    async (url) => {
      if (!url) return;
      if (metadataRef.current && metadataRef.current.url === url) return;

      const currentId = ++requestIdRef.current;
      setScraping(true);
      setScrapeNotice('');
      try {
        const data = (await callFunction(FUNCTIONS.SCRAPE_LINK, { url })) ?? {};
        if (currentId !== requestIdRef.current || urlRef.current !== url) return;
        const meta = {
          url,
          title: data.title || '',
          description: data.description || '',
          image: data.image || '',
          siteName: data.siteName || '',
        };
        dispatch({ type: 'SET_LINK_METADATA', payload: meta });
        if (!titleRef.current && meta.title) {
          dispatch({ type: 'SET_LINK_TITLE', payload: meta.title });
        }
      } catch (err) {
        if (currentId === requestIdRef.current && urlRef.current === url) {
          __log.warn('[CreateLink] Preview scrape failed:', err?.message);
          setScrapeNotice('Live preview unavailable for this site — you can still enter a custom title and thumbnail.');
        }
      } finally {
        if (currentId === requestIdRef.current) {
          setScraping(false);
        }
      }
    },
    [dispatch]
  );

  useEffect(() => {
    urlRef.current = normalizedUrl;
    clearTimeout(scrapeTimerRef.current);

    if (!isValidUrl) {
      if (metadataRef.current) {
        dispatch({ type: 'SET_LINK_METADATA', payload: null });
      }
      return;
    }

    if (metadataRef.current && metadataRef.current.url !== normalizedUrl) {
      if (titleRef.current === metadataRef.current.title) {
        dispatch({ type: 'SET_LINK_TITLE', payload: '' });
      }
      dispatch({ type: 'SET_LINK_METADATA', payload: null });
    }

    if (metadataRef.current?.url === normalizedUrl) return;

    scrapeTimerRef.current = setTimeout(() => {
      scrapeLink(normalizedUrl);
    }, SCRAPE_DEBOUNCE);

    return () => clearTimeout(scrapeTimerRef.current);
  }, [normalizedUrl, isValidUrl, scrapeLink, dispatch]);

  useEffect(() => {
    dispatch({ type: 'SET_CONTENT_READY', payload: normalizedUrl.length > 0 && isValidUrl });
  }, [normalizedUrl, isValidUrl, dispatch]);

  const handleUrlChange = useCallback(
    (e) => {
      const value = e.target.value;
      if (value.length <= MAX_URL_LENGTH) {
        dispatch({ type: 'SET_LINK_URL', payload: value });
      }
    },
    [dispatch]
  );

  const handleTitleChange = useCallback(
    (e) => {
      const value = e.target.value;
      if (value.length <= MAX_TITLE_LENGTH) {
        dispatch({ type: 'SET_LINK_TITLE', payload: value });
      }
    },
    [dispatch]
  );

  const handleDescriptionChange = useCallback(
    (e) => {
      const value = e.target.value;
      if (value.length <= MAX_DESCRIPTION_LENGTH) {
        dispatch({ type: 'SET_CONTENT', payload: value });
      }
    },
    [dispatch]
  );

  const handleThumbnailChange = useCallback(
    (e) => {
      const raw = e.target.value.trim();
      let valid = true;
      if (raw.length > 0) {
        try {
          const url = new URL(raw);
          if (!['http:', 'https:'].includes(url.protocol)) valid = false;
        } catch {
          valid = false;
        }
      }
      setCustomThumbnail(raw);
      setThumbError(!valid && raw.length > 0 ? 'Thumbnail URL must start with http:// or https://' : '');
      dispatch({ type: 'SET_LINK_THUMBNAIL', payload: valid ? raw : '' });
    },
    [dispatch]
  );

  const previewData = useMemo(() => {
    if (metadata && metadata.url === normalizedUrl) {
      return {
        ...metadata,
        title: link.title || metadata.title,
        description: content || metadata.description,
        image: customThumbnail || metadata.image,
      };
    }
    return {
      title: link.title,
      description: content,
      image: customThumbnail,
      siteName: '',
    };
  }, [metadata, normalizedUrl, link.title, content, customThumbnail]);

  return (
    <div className="max-w-3xl mx-auto w-full py-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-arv-ink dark:text-arv-ink">
            Share a Link
          </h2>
          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
            Attach an article, resource, or web link with live preview metadata
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPreviewOpen((v) => !v)}
            aria-pressed={previewOpen}
            aria-label={previewOpen ? 'Switch to link editor' : 'Preview link card'}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-arv-line dark:border-white/[0.1] bg-white dark:bg-arv-surface-raised text-xs font-semibold text-arv-ink dark:text-arv-ink hover:bg-white dark:hover:bg-arv-surface-raised transition-colors flex items-center gap-1.5 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            {previewOpen ? <Edit3 className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            <span>{previewOpen ? 'Edit' : 'Preview'}</span>
          </button>

          <button
            type="button"
            onClick={saveDraft}
            disabled={autoSaveStatus === 'saving'}
            aria-label="Save draft"
            className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold text-onmedia transition-opacity hover:opacity-95 flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            style={{ background: BRAND_GRADIENT }}
          >
            {autoSaveStatus === 'saving' ? (
              <LoadingSpinner size="xs" color="white" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            <span>Save Draft</span>
          </button>
        </div>
      </div>

      <div className={`${SURFACE_GLASS_CLASS} p-4 sm:p-5 space-y-4`}>
        <div>
          <label
            htmlFor="link-url-input"
            className="text-xs font-semibold text-arv-ink dark:text-arv-ink mb-1.5 block"
          >
            Web URL
          </label>
          <div className="relative">
            <Link2 className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-arv-ink-muted pointer-events-none" />
            <input
              id="link-url-input"
              type="url"
              value={link.url || ''}
              onChange={handleUrlChange}
              placeholder="https://example.com/article"
              maxLength={MAX_URL_LENGTH}
              className={`${INPUT_CLASS} pl-10`}
              autoFocus
              aria-label="Link URL"
              aria-invalid={!isValidUrl && normalizedUrl.length > 0}
            />
          </div>
          {!isValidUrl && normalizedUrl.length > 0 && (
            <p className="text-xs text-[var(--arv-error)] mt-1.5" role="alert">
              Please enter a valid http or https URL
            </p>
          )}
          {scraping && (
            <div className="flex items-center gap-2 mt-2 text-xs text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]">
              <LoadingSpinner size="xs" />
              <span>Fetching link metadata...</span>
            </div>
          )}
          {!scraping && scrapeNotice && isValidUrl && (
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-1.5">
              {scrapeNotice}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="link-title-input"
            className="text-xs font-semibold text-arv-ink dark:text-arv-ink mb-1.5 block tabular-nums"
          >
            Custom Title ({(link.title || '').length}/{MAX_TITLE_LENGTH})
          </label>
          <input
            id="link-title-input"
            type="text"
            value={link.title || ''}
            onChange={handleTitleChange}
            placeholder="Optional headline override"
            maxLength={MAX_TITLE_LENGTH}
            className={INPUT_CLASS}
            aria-label="Custom title"
          />
        </div>

        <div>
          <label
            htmlFor="link-description-input"
            className="text-xs font-semibold text-arv-ink dark:text-arv-ink mb-1.5 block tabular-nums"
          >
            Commentary ({content.length}/{MAX_DESCRIPTION_LENGTH})
          </label>
          <textarea
            id="link-description-input"
            value={content}
            onChange={handleDescriptionChange}
            placeholder="Why are you sharing this link?"
            maxLength={MAX_DESCRIPTION_LENGTH}
            rows={3}
            className={`${INPUT_CLASS} resize-none`}
            aria-label="Link description"
          />
        </div>

        <div>
          <label
            htmlFor="link-thumb-input"
            className="text-xs font-semibold text-arv-ink dark:text-arv-ink mb-1.5 block"
          >
            Custom Thumbnail URL (optional)
          </label>
          <input
            id="link-thumb-input"
            type="url"
            value={customThumbnail}
            onChange={handleThumbnailChange}
            placeholder="https://example.com/preview.jpg"
            className={INPUT_CLASS}
            aria-label="Custom thumbnail URL"
            aria-invalid={Boolean(thumbError)}
          />
          {thumbError && (
            <p className="text-xs text-[var(--arv-error)] mt-1.5" role="alert">
              {thumbError}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end text-xs text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums" aria-live="polite">
          {autoSaveStatus === 'saving' && (
            <span className="flex items-center gap-1.5">
              <LoadingSpinner size="xs" /> Saving draft...
            </span>
          )}
          {autoSaveStatus === 'saved' && lastSavedAt && (
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-success)]" />
              Saved {new Date(lastSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
        </div>
      </div>

      <AnimatePresence>
        {previewOpen && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
          >
            <LinkPreviewCard metadata={previewData} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

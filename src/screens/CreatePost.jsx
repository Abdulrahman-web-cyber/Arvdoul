// src/screens/CreatePost.jsx

import { logger as __log } from '../utils/Logger.js';
import { emitSyncProgress } from '../utils/syncProgress.js';
import { lazyWithRetry } from '../utils/lazyWithRetry.js';
import React, {
  useReducer,
  useEffect,
  useCallback,
  useRef,
  useState,
  useMemo,
  Suspense,
} from 'react';
import { useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { toast } from 'sonner';
import { AlertCircle, ArrowLeft, ArrowRight, BarChart2, Calendar, CheckCircle2, ChevronDown, Copy, LayoutTemplate, Megaphone, RotateCcw, Save, Search, Trash2, X } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useLayoutChrome } from '../context/LayoutChromeContext.jsx';
import LoadingSpinner from '../components/Shared/LoadingSpinner.jsx';
import { ErrorBoundary } from '../components/ErrorBoundary.jsx';
import { usePrompt } from '../components/Shared/ConfirmProvider.jsx';
import { BRAND_GRADIENT, brandRgba } from '../design-system/tokens.js';
import {
  ServicesContext,
  StateContext,
  useCreatePostServices,
  useCreatePostState,
} from './CreatePost/CreatePostContext.jsx';
import {
  POST_TYPES,
  VISIBILITY_OPTIONS,
  MEDIA_LIMITS,
  SURFACE_GLASS_CLASS,
} from './CreatePost/createPostConstants.js';
import {
  initialState,
  reducer,
  canProceedForState,
} from './CreatePost/createPostReducer.js';
import {
  openCreatePostDB,
  storeBlobWithDedup,
  getOwnedBlob,
  listDraftsForOwner,
  getDraftForOwner,
  saveDraftRecord,
  deleteDraftRecord,
  listDraftVersionsForOwner,
  listTemplatesForOwner,
  saveTemplateRecord,
  deleteTemplateRecord,
  getTemplateForOwner,
  listOfflineQueueForOwner,
  getOfflineQueueItemForOwner,
  putOfflineQueueItem,
  deleteOfflineQueueItem,
  stripEphemeralUrlsFromMediaItems,
} from './CreatePost/createPostStorage.js';
import {
  Modal,
  VisibilityPanel,
  LocationPanel,
  SchedulingPanel,
  InsightsPanel,
  ModerationStatus,
  ReviewSummary,
} from './CreatePost/ComposerPanels.jsx';
import EditPostLoader from './CreatePost/EditPostLoader.jsx';

export {
  useCreatePostServices,
  useCreatePostState,
  VISIBILITY_OPTIONS,
  MEDIA_LIMITS,
  POST_TYPES,
  VisibilityPanel,
  LocationPanel,
  SchedulingPanel,
  InsightsPanel,
  ModerationStatus,
  ReviewSummary,
};

const EDITOR_LOADERS = {
  text: () => import('./CreatePost/CreateText'),
  image: () => import('./CreatePost/CreateImage'),
  video: () => import('./CreatePost/CreateVideo'),
  poll: () => import('./CreatePost/CreatePoll'),
  question: () => import('./CreatePost/CreateQuestion'),
  link: () => import('./CreatePost/CreateLink'),
  audio: () => import('./CreatePost/CreateAudio'),
  event: () => import('./CreatePost/CreateEvent'),
};

const preloadEditor = (typeId) => {
  const loader = EDITOR_LOADERS[typeId];
  if (loader) {
    loader().catch((err) => {
      __log.warn(`[CreatePost] Editor preload note (${typeId}):`, err?.message);
    });
  }
};

// Lazy-loaded editors & secondary panels
const CreateText = lazyWithRetry(EDITOR_LOADERS.text, 'CreateText');
const CreateImage = lazyWithRetry(EDITOR_LOADERS.image, 'CreateImage');
const CreateVideo = lazyWithRetry(EDITOR_LOADERS.video, 'CreateVideo');
const CreatePoll = lazyWithRetry(EDITOR_LOADERS.poll, 'CreatePoll');
const CreateQuestion = lazyWithRetry(EDITOR_LOADERS.question, 'CreateQuestion');
const CreateLink = lazyWithRetry(EDITOR_LOADERS.link, 'CreateLink');
const CreateAudio = lazyWithRetry(EDITOR_LOADERS.audio, 'CreateAudio');
const CreateEvent = lazyWithRetry(EDITOR_LOADERS.event, 'CreateEvent');
const LazyVirtuoso = lazyWithRetry(
  () => import('react-virtuoso').then((m) => ({ default: m.Virtuoso })),
  'LazyVirtuoso'
);
const CreatorInsightsDrawer = lazyWithRetry(() => import('./CreatePost/CreatorInsightsDrawer.jsx'), 'CreatorInsightsDrawer');
const ComposerControlCenter = lazyWithRetry(() => import('./CreatePost/sections/ComposerControlCenter.jsx'), 'ComposerControlCenter');

function DelayedEditorFallback() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 160);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="min-h-[60vh] flex items-center justify-center">
      {visible ? <LoadingSpinner size="lg" /> : null}
    </div>
  );
}

function CreatePostProvider({ children }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  useEffect(() => {
    if (!searchParams.get('edit') && searchParams.get('type') === 'vibe') {
      navigate('/create-story', { replace: true });
    }
  }, [navigate, searchParams]);
  const communityIdParam = searchParams.get('community') || null;
  const { theme: rawTheme, resolvedTheme, isDark: ctxIsDark } = useTheme() || {};
  const { user } = useAuth();
  const promptDialog = usePrompt();
  const isDark = typeof ctxIsDark === 'boolean'
    ? ctxIsDark
    : (rawTheme === 'dark' || rawTheme === 'midnight' || (rawTheme === 'system' && (resolvedTheme === 'dark' || resolvedTheme === 'midnight')));
  const prefersReducedMotion = useReducedMotion();

  const [state, dispatch] = useReducer(reducer, null, () => {
    const requestedType = searchParams.get('type');
    const isEdit = Boolean(searchParams.get('edit'));
    if (
      !isEdit &&
      requestedType &&
      requestedType !== 'vibe' &&
      POST_TYPES.some((t) => t.id === requestedType)
    ) {
      preloadEditor(requestedType);
      return { ...initialState, postType: requestedType, step: 2 };
    }
    const routeType = location.state?.prefillType || location.state?.mediaType || null;
    if (
      (typeof location.state?.prefillContent === 'string' && location.state.prefillContent.trim()) ||
      (routeType && POST_TYPES.some((t) => t.id === routeType))
    ) {
      const preType = routeType && POST_TYPES.some((t) => t.id === routeType) ? routeType : 'text';
      preloadEditor(preType);
      return {
        ...initialState,
        postType: preType,
        content: typeof location.state?.prefillContent === 'string' ? location.state.prefillContent : '',
        step: 2,
      };
    }
    return initialState;
  });

  const navReturnStateRef = useRef(
    location.state &&
      (location.state.videoFile ||
        location.state.videoUrl ||
        location.state.thumbnailFile ||
        location.state.thumbnailUrl ||
        location.state.draftId)
      ? location.state
      : null
  );
  const navReturnAppliedRef = useRef(false);

  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [draftsList, setDraftsList] = useState([]);
  const [offlineQueueItems, setOfflineQueueItems] = useState([]);
  const [dbReady, setDbReady] = useState(false);
  const [autoSaveStatus, setAutoSaveStatus] = useState('idle');
  const [lastSavedAt, setLastSavedAt] = useState(null);

  const mountedRef = useRef(true);
  const dbRef = useRef(null);
  const dbInitDoneRef = useRef(false);
  const processingOfflineRef = useRef(false);
  const publishLockRef = useRef(false);
  const mediaPreviewUrlsRef = useRef([]);
  const initPromiseRef = useRef(null);
  const autoSaveTimerRef = useRef(null);

  const stateRef = useRef(state);
  const isOfflineRef = useRef(isOffline);
  const draftsListRef = useRef(draftsList);
  const userRef = useRef(user);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  useEffect(() => {
    isOfflineRef.current = isOffline;
  }, [isOffline]);
  useEffect(() => {
    draftsListRef.current = draftsList;
  }, [draftsList]);
  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const services = useRef({
    firestore: null,
    storage: null,
    search: null,
    feed: null,
  });

  const ensureFirestoreService = useCallback(async () => {
    if (services.current.firestore) return services.current.firestore;
    try {
      const { getFirestoreService } = await import('../services/firestoreService');
      const svc = getFirestoreService();
      services.current.firestore = svc;
      return svc;
    } catch (e) {
      __log.warn('[CreatePost] Firestore init note:', e?.message);
      return null;
    }
  }, []);

  const ensureStorageService = useCallback(async () => {
    if (services.current.storage) return services.current.storage;
    try {
      const { getStorageService } = await import('../services/storageService');
      const svc = getStorageService();
      services.current.storage = svc;
      return svc;
    } catch (e) {
      __log.warn('[CreatePost] Storage init note:', e?.message);
      return null;
    }
  }, []);

  const ensureSearchService = useCallback(async () => {
    if (services.current.search) return services.current.search;
    try {
      const { getSearchService } = await import('../services/searchService');
      const svc = getSearchService();
      services.current.search = svc;
      return svc;
    } catch (e) {
      __log.warn('[CreatePost] Search init note:', e?.message);
      return null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const previewUrls = mediaPreviewUrlsRef.current;
    return () => {
      mountedRef.current = false;
      clearTimeout(autoSaveTimerRef.current);
      previewUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  const refreshDraftsList = useCallback(async (uidOverride) => {
    const uid = uidOverride ?? userRef.current?.uid;
    if (!dbRef.current || !uid) {
      setDraftsList([]);
      return;
    }
    const owned = await listDraftsForOwner(dbRef.current, uid);
    if (mountedRef.current) setDraftsList(owned);
  }, []);

  const refreshOfflineQueue = useCallback(async (uidOverride) => {
    const uid = uidOverride ?? userRef.current?.uid;
    if (!dbRef.current || !uid) {
      setOfflineQueueItems([]);
      return;
    }
    const owned = await listOfflineQueueForOwner(dbRef.current, uid);
    if (mountedRef.current) setOfflineQueueItems(owned);
  }, []);

  // Non-blocking background initialization: UI paints immediately on frame 1 while
  // IndexedDB drafts/queue and service instances hydrate asynchronously.
  const initBackgroundResources = useCallback(async () => {
    if (initPromiseRef.current) return initPromiseRef.current;

    const initTask = (async () => {
      try {
        const db = await openCreatePostDB();
        if (!mountedRef.current) return;
        dbRef.current = db;
        if (db) {
          await Promise.all([refreshDraftsList(), refreshOfflineQueue()]);
        }
        if (mountedRef.current) setDbReady(true);
      } catch (err) {
        __log.warn('[CreatePost] Local storage init note:', err?.message);
        if (mountedRef.current) setDbReady(true);
      } finally {
        dbInitDoneRef.current = true;
        initPromiseRef.current = null;
      }
    })();

    initPromiseRef.current = initTask;
    return initTask;
  }, [refreshDraftsList, refreshOfflineQueue]);

  const ensureDB = useCallback(async () => {
    if (dbRef.current) return dbRef.current;
    if (dbInitDoneRef.current) return null;
    await initBackgroundResources();
    return dbRef.current;
  }, [initBackgroundResources]);

  useEffect(() => {
    initBackgroundResources();
    // Warm only the publishing services; editor chunks load on format intent.
    const warm = () => {
      ensureFirestoreService();
      ensureStorageService();
    };
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      const id = window.requestIdleCallback(warm, { timeout: 1000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = setTimeout(warm, 120);
    return () => clearTimeout(timer);
  }, [initBackgroundResources, ensureFirestoreService, ensureStorageService]);

  // Re-scope local drafts & queue immediately on account switch or sign-out
  useEffect(() => {
    if (!dbReady || !dbRef.current) return;
    refreshDraftsList(user?.uid);
    refreshOfflineQueue(user?.uid);
  }, [user?.uid, dbReady, refreshDraftsList, refreshOfflineQueue]);

  const hydrateDraftMedia = useCallback(async (mediaItems, uid) => {
    const restored = [];
    for (const m of Array.isArray(mediaItems) ? mediaItems : []) {
      if (m.blobId && dbRef.current && uid) {
        const blobRec = await getOwnedBlob(dbRef.current, m.blobId, uid);
        if (blobRec?.blob) {
          const file = new File([blobRec.blob], m.name || 'media', {
            type: blobRec.type || m.type || 'application/octet-stream',
          });
          const preview = URL.createObjectURL(file);
          mediaPreviewUrlsRef.current.push(preview);
          restored.push({ ...m, file, preview, blobId: null });
        } else {
          restored.push({ ...m, error: 'Original file missing' });
        }
      } else {
        restored.push(m);
      }
    }
    return restored;
  }, []);

  const persistDraft = useCallback(
    async ({ silent = false } = {}) => {
      const uid = userRef.current?.uid;
      if (!uid || !stateRef.current.postType || stateRef.current.editPostId) {
        return false;
      }
      const db = dbRef.current || (await ensureDB());
      if (!db) return false;
      const data = stateRef.current;
      setAutoSaveStatus('saving');
      try {
        const mediaToStore = [];
        for (const m of data.mediaItems || []) {
          if (m.file) {
            const blobId = await storeBlobWithDedup(db, m.file, m.type, uid);
            mediaToStore.push({
              ...m,
              file: null,
              preview: null,
              thumbnailUrl:
                typeof m.thumbnailUrl === 'string' && !m.thumbnailUrl.startsWith('blob:')
                  ? m.thumbnailUrl
                  : null,
              blobId,
            });
          } else {
            mediaToStore.push(...stripEphemeralUrlsFromMediaItems([m]));
          }
        }

        const { _past, _future, ...cleanState } = data;
        const draftPayload = {
          id: data.draftId || `draft_${uid}_${data.postType}_${Date.now()}`,
          ownerUid: uid,
          postType: data.postType,
          data: {
            ...cleanState,
            mediaItems: mediaToStore,
            draftId: undefined,
            typeData: {
              ...cleanState.typeData,
              audio: {
                ...(cleanState.typeData?.audio || {}),
                file: null,
                coverFile: null,
                previewUrl:
                  typeof cleanState.typeData?.audio?.url === 'string' &&
                  cleanState.typeData.audio.url.startsWith('http')
                    ? cleanState.typeData.audio.url
                    : null,
              },
            },
          },
          updatedAt: Date.now(),
        };

        await saveDraftRecord(db, draftPayload, uid);
        if (!data.draftId) dispatch({ type: 'SET_DRAFT_ID', payload: draftPayload.id });
        dispatch({ type: 'SET_IS_DIRTY', payload: false });
        await refreshDraftsList(uid);

        setAutoSaveStatus('saved');
        setLastSavedAt(Date.now());

        const fsService = await ensureFirestoreService();
        if (!isOfflineRef.current && fsService?.saveDraft) {
          try {
            await fsService.saveDraft(draftPayload.id, uid, draftPayload);
            if (!silent) toast.success('Draft saved and synced');
          } catch (cloudErr) {
            __log.warn('[CreatePost] Cloud draft sync note:', cloudErr?.message);
            if (!silent) toast.success('Draft saved on this device');
          }
        } else if (!silent) {
          toast.success('Draft saved on this device');
        }
        return draftPayload.id;
      } catch (err) {
        __log.warn('[CreatePost] Save draft failed:', err?.message);
        setAutoSaveStatus('error');
        if (!silent) toast.error(err?.message || 'Failed to save draft');
        return false;
      }
    },
    [ensureDB, refreshDraftsList, ensureFirestoreService]
  );

  const saveDraft = useCallback(
    (opts = {}) => persistDraft({ silent: opts?.silent === true }),
    [persistDraft]
  );

  // Unified parent debounced autosave (replaces duplicate child autosave loops)
  useEffect(() => {
    if (!dbReady || !state.postType || !state.isDirty || state.editPostId || state.loading) {
      return;
    }
    clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = setTimeout(() => {
      persistDraft({ silent: true });
    }, 2200);
    return () => clearTimeout(autoSaveTimerRef.current);
  }, [
    dbReady,
    state.postType,
    state.isDirty,
    state.editPostId,
    state.loading,
    state.content,
    state.contentJSON,
    state.mediaItems,
    state.visibility,
    state.location,
    state.scheduledTime,
    state.pollClosesAt,
    state.typeData,
    persistDraft,
  ]);

  const loadDraft = useCallback(
    async (draftId) => {
      const uid = userRef.current?.uid;
      if (!uid) return;
      const db = await ensureDB();
      let draft = db ? await getDraftForOwner(db, draftId, uid) : null;
      const fsService = !draft && !isOfflineRef.current ? await ensureFirestoreService() : null;
      if (!draft && fsService?.getDraft) {
        try {
          const cloudDraft = await fsService.getDraft(draftId);
          if (cloudDraft && (!cloudDraft.ownerUid || cloudDraft.ownerUid === uid)) {
            draft = cloudDraft;
          }
        } catch (e) {
          __log.warn('[CreatePost] Cloud draft fetch failed:', e?.message);
        }
      }
      if (!draft) {
        toast.error('Draft not found');
        return;
      }
      const restoredMedia = await hydrateDraftMedia(draft.data?.mediaItems, uid);
      dispatch({
        type: 'LOAD_DRAFT',
        payload: {
          ...draft.data,
          mediaItems: restoredMedia,
          draftId: draft.id,
          postType: draft.postType,
          step: 2,
        },
      });
      toast.success('Draft loaded');
    },
    [ensureDB, hydrateDraftMedia, ensureFirestoreService]
  );

  // Hydrate returning exports from VideoEditor / ThumbnailDesigner (preserving any draft context)
  useEffect(() => {
    const navState = navReturnStateRef.current;
    if (!navState || navReturnAppliedRef.current || !dbReady) return;
    navReturnAppliedRef.current = true;

    let cancelled = false;
    (async () => {
      try {
        const uid = userRef.current?.uid || null;
        let baseData = null;
        let baseDraftId = navState.draftId || null;
        let basePostType =
          navState.prefillType || navState.mediaType || stateRef.current.postType || 'video';

        if (navState.draftId && uid && dbRef.current) {
          const draft = await getDraftForOwner(dbRef.current, navState.draftId, uid);
          if (draft && !cancelled) {
            const restoredMedia = await hydrateDraftMedia(draft.data?.mediaItems, uid);
            baseData = {
              ...draft.data,
              mediaItems: restoredMedia,
            };
            baseDraftId = draft.id;
            basePostType = draft.postType || basePostType;
          }
        }

        if (cancelled) return;
        const currentMedia = Array.isArray(baseData?.mediaItems)
          ? [...baseData.mediaItems]
          : [...(stateRef.current.mediaItems || [])];

        let nextMedia = currentMedia;
        let audioOverride = null;
        if (navState.videoFile || navState.videoUrl) {
          const preview =
            navState.videoUrl ||
            (navState.videoFile ? URL.createObjectURL(navState.videoFile) : null);
          if (preview && preview.startsWith('blob:')) {
            mediaPreviewUrlsRef.current.push(preview);
          }
          const targetIdx = navState.mediaId
            ? nextMedia.findIndex((m) => m.id === navState.mediaId)
            : nextMedia.findIndex((m) => m.type === 'video');
          const existing = targetIdx >= 0 ? nextMedia[targetIdx] : null;
          const updatedVideoItem = {
            id: existing?.id || navState.mediaId || `video_edit_${Date.now()}`,
            file: navState.videoFile || existing?.file || null,
            preview: preview || existing?.preview || null,
            url:
              !navState.videoFile &&
              typeof navState.videoUrl === 'string' &&
              navState.videoUrl.startsWith('http')
                ? navState.videoUrl
                : null,
            storagePath: navState.videoFile ? null : existing?.storagePath || null,
            thumbnailUrl: existing?.thumbnailUrl || null,
            thumbnailFile: existing?.thumbnailFile || null,
            duration: Number(navState.duration) || existing?.duration || 0,
            type: 'video',
            name: navState.videoFile?.name || navState.title || existing?.name || 'Edited Video',
            size: navState.videoFile?.size || existing?.size || 0,
            progress: 100,
            error: null,
            edited: true,
          };
          if (targetIdx >= 0) {
            nextMedia[targetIdx] = updatedVideoItem;
          } else {
            nextMedia = [updatedVideoItem];
          }
        } else if (navState.thumbnailFile || navState.thumbnailUrl) {
          if (navState.thumbnailUrl && navState.thumbnailUrl.startsWith('blob:')) {
            mediaPreviewUrlsRef.current.push(navState.thumbnailUrl);
          }
          const targetIdx = navState.mediaId
            ? nextMedia.findIndex((m) => m.id === navState.mediaId)
            : nextMedia.findIndex((m) => m.type === 'video');
          if (targetIdx >= 0) {
            nextMedia[targetIdx] = {
              ...nextMedia[targetIdx],
              thumbnailFile: navState.thumbnailFile || nextMedia[targetIdx].thumbnailFile || null,
              thumbnailUrl: navState.thumbnailUrl || nextMedia[targetIdx].thumbnailUrl || null,
              thumbnail: navState.thumbnailUrl || nextMedia[targetIdx].thumbnail || null,
            };
          }
        } else if (navState.audioFile) {
          const preview = URL.createObjectURL(navState.audioFile);
          mediaPreviewUrlsRef.current.push(preview);
          const prevAudio = baseData?.typeData?.audio || stateRef.current.typeData?.audio || {};
          audioOverride = {
            ...prevAudio,
            file: navState.audioFile,
            url: '',
            previewUrl: preview,
            title: navState.title || prevAudio.title || 'Audio Mix',
          };
          nextMedia = [
            {
              id: 'audio-main',
              type: 'audio',
              file: navState.audioFile,
              preview,
              url: '',
              name: navState.title || navState.audioFile.name || 'audio_mix',
              alt: navState.title || 'Audio Mix',
            },
          ];
        } else if (!baseData && !navState.draftId) {
          return;
        }

        preloadEditor(basePostType);
        const mergedTypeData = {
          ...(baseData?.typeData || stateRef.current.typeData),
          ...(navState.subType
            ? {
                video: {
                  ...(baseData?.typeData?.video || stateRef.current.typeData?.video),
                  subType: navState.subType,
                  ...(Number(navState.duration) > 0 ? { duration: Number(navState.duration) } : {}),
                },
              }
            : {}),
          ...(audioOverride ? { audio: audioOverride } : {}),
        };
        dispatch({
          type: 'LOAD_DRAFT',
          payload: {
            ...(baseData || stateRef.current),
            postType: basePostType,
            draftId: baseDraftId,
            mediaItems: nextMedia,
            typeData: mergedTypeData,
            step: 2,
            isDirty: true,
          },
        });
      } catch (handoffErr) {
        __log.warn('[CreatePost] Editor return hydration note:', handoffErr?.message);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [dbReady, hydrateDraftMedia]);

  const deleteDraft = useCallback(
    async (draftId, { silent = false } = {}) => {
      const uid = userRef.current?.uid;
      if (!uid || !draftId) return;
      const db = await ensureDB();
      if (db) {
        await deleteDraftRecord(db, draftId, uid);
        await refreshDraftsList(uid);
      }
      const fsService = !isOfflineRef.current ? await ensureFirestoreService() : null;
      if (fsService?.deleteDraft) {
        try {
          await fsService.deleteDraft(draftId);
        } catch (e) {
          __log.warn('[CreatePost] Cloud draft delete failed:', e?.message);
        }
      }
      if (!silent) toast.success('Draft deleted');
    },
    [ensureDB, refreshDraftsList, ensureFirestoreService]
  );

  const duplicateDraft = useCallback(
    async (draftId) => {
      const uid = userRef.current?.uid;
      if (!uid || !draftId) return false;
      const db = await ensureDB();
      if (!db) return false;
      const draft = await getDraftForOwner(db, draftId, uid);
      if (!draft) {
        toast.error('Draft not found');
        return false;
      }
      const copyId = `draft_${uid}_${draft.postType}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await saveDraftRecord(db, {
        ...draft,
        id: copyId,
        updatedAt: Date.now(),
        data: {
          ...(draft.data || {}),
          draftId: undefined,
          clientPostId: undefined,
        },
      }, uid);
      await refreshDraftsList(uid);
      toast.success('Draft duplicated');
      return true;
    },
    [ensureDB, refreshDraftsList]
  );

  const resumeLatestDraft = useCallback(async () => {
    if (draftsListRef.current.length === 0) return;
    await loadDraft(draftsListRef.current[0].id);
  }, [loadDraft]);

  const saveAsTemplate = useCallback(async () => {
    const uid = userRef.current?.uid;
    if (!uid || !stateRef.current.postType) return;
    const db = await ensureDB();
    if (!db) {
      toast.error('Local template storage unavailable');
      return;
    }
    const name = await promptDialog({
      title: 'Save as Template',
      message: 'Enter a name for this reusable post template:',
      placeholder: 'e.g. Weekly Update',
      confirmText: 'Save Template',
    });
    if (!name || !name.trim()) return;
    await saveTemplateRecord(db, {
      name,
      postType: stateRef.current.postType,
      state: stateRef.current,
      ownerUid: uid,
    });
    toast.success('Template saved');
  }, [ensureDB, promptDialog]);

  const saveDraftAsTemplate = useCallback(async (draftId) => {
    const uid = userRef.current?.uid;
    if (!uid || !draftId) return false;
    const db = await ensureDB();
    if (!db) {
      toast.error('Local template storage unavailable');
      return false;
    }
    const draft = await getDraftForOwner(db, draftId, uid);
    if (!draft) {
      toast.error('Draft not found');
      return false;
    }
    const name = await promptDialog({
      title: 'Save Draft as Template',
      message: 'Enter a name for this reusable post template:',
      placeholder: 'e.g. Weekly Update',
      confirmText: 'Save Template',
    });
    if (!name || !name.trim()) return false;
    await saveTemplateRecord(db, {
      name,
      postType: draft.postType,
      state: draft.data || {},
      ownerUid: uid,
    });
    toast.success('Template saved from draft');
    return true;
  }, [ensureDB, promptDialog]);

  const loadTemplate = useCallback(async (templateId) => {
    const uid = userRef.current?.uid;
    if (!uid) return;
    const db = await ensureDB();
    if (!db) return;
    const tpl = await getTemplateForOwner(db, templateId, uid);
    if (!tpl) {
      toast.error('Template not found');
      return;
    }
    dispatch({
      type: 'LOAD_DRAFT',
      payload: { ...tpl.data, draftId: null, postType: tpl.postType, step: 2, isDirty: true },
    });
    toast.success('Template loaded');
  }, [ensureDB]);

  const getDraftVersions = useCallback(async (draftId) => {
    const uid = userRef.current?.uid;
    if (!uid) return [];
    const db = await ensureDB();
    if (!db) return [];
    return listDraftVersionsForOwner(db, draftId, uid);
  }, [ensureDB]);

  const addToOfflineQueue = useCallback(
    async (postData) => {
      const uid = userRef.current?.uid;
      if (!uid) {
        throw new Error('Sign in required to queue offline posts');
      }
      const db = await ensureDB();
      if (!db) {
        throw new Error('Offline storage unavailable');
      }
      const id = postData.clientPostId || `queue_${uid}_${Date.now()}`;
      const mediaToStore = [];
      for (const m of postData.mediaItems || []) {
        if (m.file) {
          const blobId = await storeBlobWithDedup(db, m.file, m.type, uid);
          mediaToStore.push({ ...m, file: null, preview: null, blobId });
        } else {
          mediaToStore.push(...stripEphemeralUrlsFromMediaItems([m]));
        }
      }
      await putOfflineQueueItem(
        db,
        {
          id,
          ownerUid: uid,
          postType: postData.postType || stateRef.current.postType,
          data: {
            ...postData,
            mediaItems: mediaToStore,
            communityId: postData.communityId ?? communityIdParam ?? null,
          },
          createdAt: Date.now(),
          retries: 0,
        },
        uid
      );
      await refreshOfflineQueue(uid);
    },
    [ensureDB, refreshOfflineQueue, communityIdParam]
  );

  const uploadMedia = useCallback(
    async (mediaItems, signal) => {
      if (isOfflineRef.current) {
        throw new Error('Cannot upload media while offline');
      }
      const uid = userRef.current?.uid;
      if (!uid) throw new Error('You must be signed in to upload media');
      const [{ uploadComposerMedia }, storageService] = await Promise.all([
        import('./CreatePost/postMediaPipeline.js'),
        ensureStorageService(),
      ]);
      return uploadComposerMedia(mediaItems, {
        uid,
        visibility: stateRef.current?.visibility || 'public',
        storageService,
        signal,
        onItemProgress: (id, percent) =>
          dispatch({ type: 'UPDATE_MEDIA_PROGRESS', payload: { id, updates: { progress: percent } } }),
        onBatchProgress: (pct) => dispatch({ type: 'SET_PROGRESS', payload: pct }),
      });
    },
    [ensureStorageService]
  );

  const publishPost = useCallback(
    async (overrideState = null, isOfflineReplay = false) => {
      if (publishLockRef.current) return null;
      publishLockRef.current = true;
      dispatch({ type: 'SET_LOADING', payload: true });
      emitSyncProgress('post_publish', true, 'Publishing post…');
      dispatch({ type: 'CLEAR_ERROR' });

      const current = overrideState || stateRef.current;
      const communityId =
        current.communityId ||
        (current.identityMeta?.publishAs === 'community'
          ? current.identityMeta?.communityDestinationId
          : null) ||
        communityIdParam;

      try {
        const [{ executePostPublish }] = await Promise.all([
          import('./CreatePost/postPublishPipeline.js'),
          ensureFirestoreService(),
          ensureStorageService(),
        ]);
        const result = await executePostPublish({
          current,
          communityId,
          userSnapshot: userRef.current,
          services: services.current,
          isOffline: isOfflineRef.current,
          isOfflineReplay,
          onMediaItemProgress: (id, percent) =>
            dispatch({ type: 'UPDATE_MEDIA_PROGRESS', payload: { id, updates: { progress: percent } } }),
          onMediaBatchProgress: (pct) => dispatch({ type: 'SET_PROGRESS', payload: pct }),
          // Keep the durable URL on the item: a failed publish is retried, and
          // without this the retry re-uploaded (and re-billed) every asset.
          onMediaUploaded: (id, uploaded) =>
            dispatch({
              type: 'UPDATE_MEDIA_PROGRESS',
              payload: { id, updates: { url: uploaded?.url || undefined, thumbnail: uploaded?.thumbnail || undefined } },
            }),
          onDeleteDraft: (id) => deleteDraft(id, { silent: true }),
          onEnqueueOffline: addToOfflineQueue,
        });

        if (!isOfflineReplay) {
          if (result.status === 'queued') {
            toast.info('You are offline — your post is queued and will publish automatically.');
            navigate('/home');
          } else if (result.status === 'updated') {
            toast.success('Post updated');
            navigate(`/post/${result.postId}`);
          } else if (result.isScheduled) {
            toast.success(
              result.linkedCampaignId
                ? 'Post & Ad Campaign scheduled'
                : 'Post scheduled'
            );
            navigate('/profile');
          } else {
            if (result.linkedCampaignId) {
              toast.success('Post published and linked Ad Campaign drafted in Advertising Center.');
            } else if (result.promotionError) {
              toast.warning(`Post published, but ad campaign setup failed: ${result.promotionError}`);
            } else if (result.eventPublishError) {
              toast.warning(`Post published, but the linked event is still a draft: ${result.eventPublishError}`);
            } else {
              toast.success('Post published');
            }
            if (result.communityId && result.communityId !== communityId) {
              navigate(`/community/${result.communityId}`);
            } else {
              navigate(communityId ? `/community/${communityId}` : '/home');
            }
          }
        }
        return result;
      } catch (err) {
        __log.error('[CreatePost] Publish error:', err);
        if (!isOfflineReplay) {
          dispatch({ type: 'SET_ERROR', payload: err?.message || 'Failed to publish post' });
          toast.error(err?.message || 'Failed to publish post');
        }
        if (isOfflineReplay) throw err;
        return null;
      } finally {
        dispatch({ type: 'SET_LOADING', payload: false });
        publishLockRef.current = false;
        emitSyncProgress('post_publish', false);
      }
    },
    [communityIdParam, deleteDraft, addToOfflineQueue, navigate, ensureFirestoreService, ensureStorageService]
  );

  const processOfflineQueue = useCallback(async () => {
    const uid = userRef.current?.uid;
    if (!dbRef.current || !uid || isOfflineRef.current || processingOfflineRef.current) return;
    processingOfflineRef.current = true;
    try {
      const items = await listOfflineQueueForOwner(dbRef.current, uid);
      if (items.length === 0) return;
      toast.info(`Syncing ${items.length} queued post${items.length === 1 ? '' : 's'}...`);
      for (const item of items) {
        const restoredMedia = await hydrateDraftMedia(item.data?.mediaItems, uid);
        try {
          const published = await publishPost({ ...item.data, mediaItems: restoredMedia }, true);
          // `publishPost` returns null when the publish lock is held and
          // `{ status: 'queued' }` when the device went offline again. Neither
          // is a published post, so the queue entry must survive.
          if (!published || published.status === 'queued') {
            throw new Error(published ? 'Still offline — post kept in the queue' : 'Publish already in progress');
          }
          await deleteOfflineQueueItem(dbRef.current, item.id, uid);
        } catch (err) {
          __log.warn('[CreatePost] Offline replay failed:', err?.message);
          await putOfflineQueueItem(
            dbRef.current,
            { ...item, retries: (item.retries || 0) + 1 },
            uid
          );
        } finally {
          for (const m of restoredMedia) {
            if (m.preview?.startsWith('blob:')) URL.revokeObjectURL(m.preview);
          }
        }
      }
      await refreshOfflineQueue(uid);
    } finally {
      processingOfflineRef.current = false;
    }
  }, [hydrateDraftMedia, publishPost, refreshOfflineQueue]);

  useEffect(() => {
    const onOnline = () => {
      setIsOffline(false);
      processOfflineQueue();
    };
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [processOfflineQueue]);

  const retryOfflineItem = useCallback(
    async (itemId) => {
      const uid = userRef.current?.uid;
      if (!dbRef.current || !uid) return;
      const item = await getOfflineQueueItemForOwner(dbRef.current, itemId, uid);
      if (!item) return;
      const restoredMedia = await hydrateDraftMedia(item.data?.mediaItems, uid);
      try {
        const published = await publishPost({ ...item.data, mediaItems: restoredMedia }, true);
        if (!published || published.status === 'queued') {
          throw new Error(published ? 'Still offline — post kept in the queue' : 'Publish already in progress');
        }
        await deleteOfflineQueueItem(dbRef.current, item.id, uid);
        await refreshOfflineQueue(uid);
        toast.success('Published queued post');
      } catch (err) {
        toast.error(err?.message || 'Failed to publish queued post');
      } finally {
        for (const m of restoredMedia) {
          if (m.preview?.startsWith('blob:')) URL.revokeObjectURL(m.preview);
        }
      }
    },
    [hydrateDraftMedia, publishPost, refreshOfflineQueue]
  );

  const deleteOfflineItem = useCallback(
    async (itemId) => {
      const uid = userRef.current?.uid;
      if (!dbRef.current || !uid) return;
      await deleteOfflineQueueItem(dbRef.current, itemId, uid);
      await refreshOfflineQueue(uid);
      toast.success('Removed queued post');
    },
    [refreshOfflineQueue]
  );

  const moderateContent = useCallback(async (content, mediaUrls) => {
    try {
      const { callFunction, FUNCTIONS } = await import('../services/callableService.js');
      const result = await callFunction(FUNCTIONS.MODERATE_POST, { content, mediaUrls });
      dispatch({ type: 'SET_MODERATION_STATUS', payload: result });
      return result;
    } catch (e) {
      __log.warn('[CreatePost] Moderation check unavailable:', e?.message);
      const unknown = {
        approved: false,
        unknown: true,
        flags: [],
        reason: 'moderation_unavailable',
      };
      dispatch({ type: 'SET_MODERATION_STATUS', payload: unknown });
      return unknown;
    }
  }, []);

  const getPredictions = useCallback(async () => {
    try {
      const { callFunction, FUNCTIONS } = await import('../services/callableService.js');
      const result = await callFunction(FUNCTIONS.PREDICT_POST_PERFORMANCE, {
        postType: stateRef.current.postType,
        content: stateRef.current.content,
        mediaCount: stateRef.current.mediaItems.length,
        scheduledTime: stateRef.current.scheduledTime,
        visibility: stateRef.current.visibility,
      });
      dispatch({ type: 'SET_INSIGHTS', payload: result });
    } catch (insightsErr) {
      __log.warn('[CreatePost] Post performance forecast unavailable:', insightsErr?.message);
    }
  }, []);

  const searchUsers = useCallback(async (query) => {
    const svc = await ensureSearchService();
    if (svc && typeof svc.searchUsers === 'function') {
      const res = await svc.searchUsers(query, { limit: 7 });
      return Array.isArray(res) ? res : res?.users || [];
    }
    return [];
  }, [ensureSearchService]);

  const debounceTimerRef = useRef(null);
  const lastModInputRef = useRef('');

  useEffect(() => {
    if (!state.postType) return;
    const hostedUrls = (state.mediaItems || [])
      .map((m) => m.url)
      .filter((u) => typeof u === 'string' && u.startsWith('http'));
    const sig = `${state.content}::${hostedUrls.join(',')}`;
    if (sig === lastModInputRef.current) return;
    lastModInputRef.current = sig;

    clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      if (state.content?.trim()) {
        moderateContent(state.content, hostedUrls);
      }
    }, 900);
    return () => clearTimeout(debounceTimerRef.current);
  }, [state.postType, state.content, state.mediaItems, moderateContent]);

  const [showDraftModal, setShowDraftModal] = useState(false);
  const [pendingType, setPendingType] = useState(null);
  const [draftToResume, setDraftToResume] = useState(null);
  const [showUnsavedModal, setShowUnsavedModal] = useState(false);
  const [unsavedAction, setUnsavedAction] = useState(null);
  const [showTemplates, setShowTemplates] = useState(false);
  const [templates, setTemplates] = useState([]);
  const [pendingDeleteTemplateId, setPendingDeleteTemplateId] = useState(null);
  const [showVersions, setShowVersions] = useState(false);
  const [versions, setVersions] = useState([]);
  const [selectedDraftId, setSelectedDraftId] = useState(null);

  const selectPostType = useCallback(
    (typeId) => {
      if (typeId === 'vibe') {
        navigate('/create-story');
        return;
      }
      if (stateRef.current.isDirty && stateRef.current.postType) {
        setUnsavedAction('switch-type');
        setPendingType(typeId);
        setShowUnsavedModal(true);
        return;
      }
      const existingDraft = draftsListRef.current.find((d) => d.postType === typeId);
      if (existingDraft) {
        setPendingType(typeId);
        setDraftToResume(existingDraft);
        setShowDraftModal(true);
        return;
      }
      dispatch({ type: 'RESET' });
      dispatch({ type: 'SET_POST_TYPE', payload: typeId });
      dispatch({ type: 'SET_STEP', payload: 2 });
    },
    [navigate]
  );

  const startAdPost = useCallback(
    (typeId = 'image') => {
      if (stateRef.current.isDirty && stateRef.current.postType) {
        selectPostType(typeId);
        return;
      }
      preloadEditor(typeId);
      dispatch({ type: 'RESET' });
      dispatch({ type: 'SET_POST_TYPE', payload: typeId });
      dispatch({
        type: 'SET_COMMERCIAL_SETTINGS',
        payload: { disclosureType: 'sponsored_ad' },
      });
      dispatch({
        type: 'SET_PROMOTION_INTENT',
        payload: {
          enabled: true,
          promotionKind: typeId === 'video' ? 'spark_video' : 'post',
        },
      });
      dispatch({ type: 'SET_STEP', payload: 2 });
    },
    [selectPostType]
  );

  const navigateBackSafe = useCallback(() => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      navigate(-1);
    } else {
      navigate('/home', { replace: true });
    }
  }, [navigate]);

  const confirmDiscard = useCallback(() => {
    setShowUnsavedModal(false);
    if (unsavedAction === 'back') {
      dispatch({ type: 'RESET' });
      dispatch({ type: 'SET_POST_TYPE', payload: null });
      dispatch({ type: 'SET_STEP', payload: 1 });
    } else if (unsavedAction === 'exit-edit') {
      dispatch({ type: 'RESET' });
      navigateBackSafe();
    } else if (unsavedAction === 'switch-type' && pendingType) {
      const existingDraft = draftsListRef.current.find((d) => d.postType === pendingType);
      if (existingDraft) {
        setDraftToResume(existingDraft);
        setShowDraftModal(true);
      } else {
        dispatch({ type: 'RESET' });
        dispatch({ type: 'SET_POST_TYPE', payload: pendingType });
        dispatch({ type: 'SET_STEP', payload: 2 });
      }
    }
    setUnsavedAction(null);
    setPendingType(null);
  }, [unsavedAction, pendingType, navigateBackSafe]);

  const cancelDiscard = useCallback(() => {
    setShowUnsavedModal(false);
    setUnsavedAction(null);
    setPendingType(null);
  }, []);

  const handleResumeDraft = useCallback(async () => {
    if (draftToResume) {
      await loadDraft(draftToResume.id);
    }
    setShowDraftModal(false);
    setDraftToResume(null);
    setPendingType(null);
  }, [draftToResume, loadDraft]);

  const handleStartFresh = useCallback(() => {
    dispatch({ type: 'RESET' });
    dispatch({ type: 'SET_POST_TYPE', payload: pendingType });
    dispatch({ type: 'SET_STEP', payload: 2 });
    setShowDraftModal(false);
    setDraftToResume(null);
    setPendingType(null);
  }, [pendingType]);

  const goBackToLauncher = useCallback(() => {
    if (stateRef.current.editPostId) {
      if (stateRef.current.isDirty) {
        setUnsavedAction('exit-edit');
        setShowUnsavedModal(true);
        return;
      }
      navigateBackSafe();
      return;
    }
    if (stateRef.current.isDirty) {
      setUnsavedAction('back');
      setShowUnsavedModal(true);
      return;
    }
    dispatch({ type: 'RESET' });
    dispatch({ type: 'SET_POST_TYPE', payload: null });
    dispatch({ type: 'SET_STEP', payload: 1 });
  }, [navigateBackSafe]);

  const loadTemplates = useCallback(async () => {
    const uid = userRef.current?.uid;
    if (!uid) return;
    const db = await ensureDB();
    const all = db ? await listTemplatesForOwner(db, uid) : [];
    setTemplates(all);
    setPendingDeleteTemplateId(null);
    setShowTemplates(true);
  }, [ensureDB]);

  const deleteTemplate = useCallback(async (templateId) => {
    const uid = userRef.current?.uid;
    if (!uid || !templateId) return false;
    const db = await ensureDB();
    if (!db) {
      toast.error('Local template storage unavailable');
      return false;
    }
    const deleted = await deleteTemplateRecord(db, templateId, uid);
    if (!deleted) {
      toast.error('Template was not found');
      return false;
    }
    setTemplates((prev) => prev.filter((tpl) => tpl.id !== templateId));
    setPendingDeleteTemplateId(null);
    toast.success('Template deleted');
    return true;
  }, [ensureDB]);

  const loadVersions = useCallback(
    async (draftId) => {
      setSelectedDraftId(draftId);
      const vers = await getDraftVersions(draftId);
      setVersions(vers);
      setShowVersions(true);
    },
    [getDraftVersions]
  );

  const restoreVersion = useCallback(
    async (version) => {
      const uid = userRef.current?.uid;
      const restoredMedia = await hydrateDraftMedia(version.data?.mediaItems, uid);
      dispatch({
        type: 'LOAD_DRAFT',
        payload: {
          ...version.data,
          mediaItems: restoredMedia,
          draftId: selectedDraftId,
          postType: version.data?.postType || stateRef.current.postType,
          step: 2,
          isDirty: true,
        },
      });
      setShowVersions(false);
      toast.success('Version restored');
    },
    [selectedDraftId, hydrateDraftMedia]
  );

  useEffect(() => {
    const handler = (e) => {
      if (
        e.target.tagName === 'INPUT' ||
        e.target.tagName === 'TEXTAREA' ||
        e.target.isContentEditable
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        if (stateRef.current.postType) saveDraft();
        else toast.info('Select a post type first');
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (stateRef.current.postType && stateRef.current.step === 3) publishPost();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        dispatch({ type: 'UNDO' });
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        dispatch({ type: 'REDO' });
      }
      if (
        e.key === 'Escape' &&
        stateRef.current.postType &&
        !showDraftModal &&
        !showUnsavedModal &&
        !showTemplates &&
        !showVersions
      ) {
        e.preventDefault();
        goBackToLauncher();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [
    saveDraft,
    publishPost,
    goBackToLauncher,
    showDraftModal,
    showUnsavedModal,
    showTemplates,
    showVersions,
  ]);

  useEffect(() => {
    const handler = (e) => {
      if (stateRef.current.isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, []);

  const canPublishForTopBar = useMemo(() => canProceedForState(state), [state]);

  useEffect(() => {
    const typeLabel = POST_TYPES.find((t) => t.id === state.postType)?.label || 'Post';
    const title = state.editPostId
      ? `Edit ${typeLabel}`
      : state.step >= 2 && state.postType
      ? `Create ${typeLabel}`
      : 'Create Post';
    window.dispatchEvent(
      new CustomEvent('arvdoul:composer_header_state', {
        detail: {
          title,
          step: state.step,
          postType: state.postType || null,
          autoSaveStatus,
          canPublish: canPublishForTopBar,
          isPublishing: Boolean(state.loading),
          isEditing: Boolean(state.editPostId),
          scheduledTime: state.scheduledTime || null,
        },
      })
    );
  }, [
    state.step,
    state.postType,
    state.loading,
    state.editPostId,
    state.scheduledTime,
    autoSaveStatus,
    canPublishForTopBar,
  ]);

  useEffect(() => {
    return () => {
      window.dispatchEvent(
        new CustomEvent('arvdoul:composer_header_state', { detail: null })
      );
    };
  }, []);

  useEffect(() => {
    const handleComposerPublish = () => {
      if (
        stateRef.current.step >= 2 &&
        canProceedForState(stateRef.current) &&
        !stateRef.current.loading
      ) {
        publishPost();
      }
    };
    const handleComposerNext = () => {
      if (
        stateRef.current.step === 2 &&
        canProceedForState(stateRef.current) &&
        !stateRef.current.loading
      ) {
        dispatch({ type: 'SET_STEP', payload: 3 });
      }
    };
    const handleComposerSaveDraft = () => {
      if (stateRef.current.postType && !stateRef.current.editPostId) {
        saveDraft();
      }
    };
    const handleComposerBack = () => {
      if (stateRef.current.step > 2) {
        dispatch({ type: 'SET_STEP', payload: stateRef.current.step - 1 });
      } else if (stateRef.current.step === 2) {
        goBackToLauncher();
      } else {
        navigateBackSafe();
      }
    };
    window.addEventListener('arvdoul:composer_publish', handleComposerPublish);
    window.addEventListener('arvdoul:composer_next', handleComposerNext);
    window.addEventListener('arvdoul:composer_save_draft', handleComposerSaveDraft);
    window.addEventListener('arvdoul:composer_back', handleComposerBack);
    return () => {
      window.removeEventListener('arvdoul:composer_publish', handleComposerPublish);
      window.removeEventListener('arvdoul:composer_next', handleComposerNext);
      window.removeEventListener('arvdoul:composer_save_draft', handleComposerSaveDraft);
      window.removeEventListener('arvdoul:composer_back', handleComposerBack);
    };
  }, [publishPost, saveDraft, goBackToLauncher, navigateBackSafe]);

  const servicesValue = useMemo(
    () => ({
      services: services.current,
      dbRef,
      isOffline,
      offlineQueueItems,
      isDark,
      prefersReducedMotion,
      autoSaveStatus,
      lastSavedAt,
      searchUsers,
      saveDraft,
      loadDraft,
      deleteDraft,
      duplicateDraft,
      publishPost,
      uploadMedia,
      selectPostType,
      startAdPost,
      resumeLatestDraft,
      goBackToLauncher,
      getPredictions,
      moderateContent,
      retryOfflineItem,
      deleteOfflineItem,
      saveAsTemplate,
      saveDraftAsTemplate,
      loadTemplate,
      loadTemplates,
      getDraftVersions,
      loadVersions,
      restoreVersion,
      showTemplates,
      setShowTemplates,
      templates,
      showVersions,
      setShowVersions,
      versions,
    }),
    [
      isOffline,
      offlineQueueItems,
      isDark,
      prefersReducedMotion,
      autoSaveStatus,
      lastSavedAt,
      searchUsers,
      saveDraft,
      loadDraft,
      deleteDraft,
      duplicateDraft,
      publishPost,
      uploadMedia,
      selectPostType,
      startAdPost,
      resumeLatestDraft,
      goBackToLauncher,
      getPredictions,
      moderateContent,
      retryOfflineItem,
      deleteOfflineItem,
      saveAsTemplate,
      saveDraftAsTemplate,
      loadTemplate,
      loadTemplates,
      getDraftVersions,
      loadVersions,
      restoreVersion,
      showTemplates,
      templates,
      showVersions,
      versions,
    ]
  );

  const stateValue = useMemo(() => ({ state, dispatch, draftsList }), [state, draftsList]);

  return (
    <ServicesContext.Provider value={servicesValue}>
      <StateContext.Provider value={stateValue}>
        {children}
        <AnimatePresence>
          {showDraftModal && (
            <Modal onClose={() => setShowDraftModal(false)} labelledBy="draft-modal-title">
              <h3 id="draft-modal-title" className="text-lg font-bold mb-1.5">
                Resume saved draft?
              </h3>
              <p className="text-sm text-arv-ink-secondary dark:text-arv-ink mb-5">
                You have an unfinished {pendingType} draft saved. Would you like to continue where you left off?
              </p>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={handleResumeDraft}
                  className="min-h-[44px] flex-1 py-2.5 rounded-xl text-onmedia font-semibold text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                  style={{ background: BRAND_GRADIENT }}
                >
                  Resume Draft
                </button>
                <button
                  type="button"
                  onClick={handleStartFresh}
                  className="min-h-[44px] flex-1 py-2.5 rounded-xl border border-arv-line dark:border-white/15 font-medium text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  Start Fresh
                </button>
              </div>
            </Modal>
          )}

          {showUnsavedModal && (
            <Modal onClose={cancelDiscard} labelledBy="unsaved-modal-title">
              <h3 id="unsaved-modal-title" className="text-lg font-bold mb-1.5">
                Unsaved changes
              </h3>
              <p className="text-sm text-arv-ink-secondary dark:text-arv-ink mb-5">
                Leaving now will discard changes made since your last draft save.
              </p>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={confirmDiscard}
                  className="min-h-[44px] flex-1 py-2.5 rounded-xl bg-[var(--arv-error)] hover:bg-[var(--arv-error)] text-onmedia font-semibold text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  Discard
                </button>
                <button
                  type="button"
                  onClick={cancelDiscard}
                  className="min-h-[44px] flex-1 py-2.5 rounded-xl border border-arv-line dark:border-white/15 font-medium text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  Keep Editing
                </button>
              </div>
            </Modal>
          )}

          {showTemplates && (
            <Modal onClose={() => { setShowTemplates(false); setPendingDeleteTemplateId(null); }} labelledBy="templates-modal-title">
              <div className="flex items-center justify-between mb-3">
                <h3 id="templates-modal-title" className="text-lg font-bold">
                  Saved Templates
                </h3>
                <button
                  type="button"
                  onClick={() => setShowTemplates(false)}
                  aria-label="Close templates"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-arv-ink-muted hover:text-arv-ink dark:hover:text-onmedia focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="max-h-64 overflow-y-auto space-y-2">
                {templates.length === 0 && (
                  <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary py-4 text-center">
                    No templates saved yet.
                  </p>
                )}
                {templates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="flex items-center justify-between p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/10"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold truncate">{tpl.name}</p>
                      <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary capitalize">
                        {tpl.postType}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {pendingDeleteTemplateId === tpl.id ? (
                        <>
                          <button
                            type="button"
                            onClick={() => deleteTemplate(tpl.id)}
                            className="min-h-[44px] px-3 py-2 text-xs font-semibold text-onmedia rounded-xl bg-[var(--arv-error)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDeleteTemplateId(null)}
                            className="min-h-[44px] px-3 py-2 text-xs font-semibold rounded-xl border border-arv-line dark:border-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              loadTemplate(tpl.id);
                              setShowTemplates(false);
                            }}
                            className="min-h-[44px] px-4 py-2 text-xs font-semibold text-onmedia rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                            style={{ background: BRAND_GRADIENT }}
                          >
                            Use
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDeleteTemplateId(tpl.id)}
                            aria-label={`Delete template ${tpl.name}`}
                            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                          >
                            <Trash2 className="w-4 h-4" aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </Modal>
          )}

          {showVersions && (
            <Modal onClose={() => setShowVersions(false)} labelledBy="versions-modal-title">
              <div className="flex items-center justify-between mb-3">
                <h3 id="versions-modal-title" className="text-lg font-bold">
                  Version History
                </h3>
                <button
                  type="button"
                  onClick={() => setShowVersions(false)}
                  aria-label="Close version history"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-arv-ink-muted hover:text-arv-ink dark:hover:text-onmedia focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="max-h-64 overflow-y-auto space-y-2">
                {versions.length === 0 && (
                  <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary py-4 text-center">
                    No previous versions recorded.
                  </p>
                )}
                {versions.map((ver) => (
                  <div
                    key={ver.id}
                    className="flex items-center justify-between gap-3 p-3 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/10"
                  >
                    <div className="min-w-0">
                      <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums">
                        {new Date(ver.timestamp).toLocaleString()}
                      </p>
                      <p className="text-sm truncate">{ver.data?.content?.slice(0, 50) || 'Untitled'}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => restoreVersion(ver)}
                      className="min-h-[44px] px-4 py-2 text-xs font-semibold text-onmedia rounded-xl shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      style={{ background: BRAND_GRADIENT }}
                    >
                      Restore
                    </button>
                  </div>
                ))}
              </div>
            </Modal>
          )}
        </AnimatePresence>
      </StateContext.Provider>
    </ServicesContext.Provider>
  );
}

function StepIndicator() {
  const { state, dispatch } = useCreatePostState();
  const { autoSaveStatus, lastSavedAt } = useCreatePostServices();
  const steps = [
    { num: 1, label: 'Format' },
    { num: 2, label: 'Compose' },
    { num: 3, label: 'Publish' },
  ];

  return (
    <div className="sticky top-0 z-20 px-4 py-2.5 bg-arv-canvas dark:bg-arv-surface-inset border-b border-[color-mix(in_srgb,var(--arv-border-subtle)_85%,transparent)] dark:border-white/[0.08]">
      <div className="max-w-5xl mx-auto flex items-center justify-between gap-4">
        <div className="relative flex items-center justify-between w-full max-w-xs mx-auto sm:mx-0">
          <div className="absolute top-1/2 left-4 right-4 h-0.5 bg-arv-surface-secondary dark:bg-white/[0.12] -translate-y-1/2 rounded-full" />
          <div
            className="absolute top-1/2 left-4 h-0.5 -translate-y-1/2 rounded-full transition-all duration-300"
            style={{
              background: BRAND_GRADIENT,
              width: `calc(${((state.step - 1) / 2) * 100}% - 16px)`,
            }}
          />
          {steps.map((step) => {
            const isActive = state.step >= step.num;
            const isCurrent = state.step === step.num;
            return (
              <button
                key={step.num}
                type="button"
                onClick={() => {
                  if (step.num <= state.step) dispatch({ type: 'SET_STEP', payload: step.num });
                }}
                disabled={step.num > state.step}
                aria-current={isCurrent ? 'step' : undefined}
                className="relative z-10 min-h-[44px] flex items-center gap-1.5 px-2 py-1 rounded-full bg-arv-canvas dark:bg-arv-surface-inset disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                aria-label={`Step ${step.num}: ${step.label}`}
              >
                <span
                  className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold tabular-nums ${
                    isCurrent
                      ? 'text-onmedia shadow-md'
                      : isActive
                      ? 'bg-arvdoul-indigo/12 dark:bg-[var(--arv-surface-selected)] text-arvdoul-indigo dark:text-arv-ink'
                      : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_90%,transparent)] dark:bg-arv-surface-inset text-arv-ink-secondary dark:text-arv-ink'
                  }`}
                  style={isCurrent ? { background: BRAND_GRADIENT } : {}}
                >
                  {step.num}
                </span>
                <span
                  className={`text-xs font-medium whitespace-nowrap ${
                    isCurrent
                      ? 'text-arv-ink dark:text-arv-ink font-semibold'
                      : 'text-arv-ink-secondary dark:text-arv-ink-secondary'
                  }`}
                >
                  {step.label}
                </span>
              </button>
            );
          })}
        </div>

        <div className="hidden sm:flex items-center gap-2 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums shrink-0" aria-live="polite">
          {autoSaveStatus === 'saving' && (
            <>
              <LoadingSpinner size="xs" />
              <span>Saving draft...</span>
            </>
          )}
          {autoSaveStatus === 'saved' && lastSavedAt && (
            <>
              <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-success)]" />
              <span>Saved {new Date(lastSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            </>
          )}
          {autoSaveStatus === 'error' && (
            <>
              <AlertCircle className="w-3.5 h-3.5 text-[var(--arv-error)]" />
              <span>Autosave paused</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const LauncherGrid = React.memo(() => {
  const navigate = useNavigate();
  const { hasTopAppBar } = useLayoutChrome();
  const {
    selectPostType,
    startAdPost,
    resumeLatestDraft,
    offlineQueueItems,
    retryOfflineItem,
    deleteOfflineItem,
    loadTemplates,
    loadVersions,
    loadDraft,
    deleteDraft,
    duplicateDraft,
    saveDraftAsTemplate,
  } = useCreatePostServices();
  const { draftsList } = useCreatePostState();

  const draftCounts = useMemo(() => {
    const counts = {};
    draftsList.forEach((d) => {
      counts[d.postType] = (counts[d.postType] || 0) + 1;
    });
    return counts;
  }, [draftsList]);

  const scheduledDrafts = useMemo(
    () =>
      draftsList
        .filter((d) => d.data?.scheduledTime)
        .sort((a, b) => new Date(a.data.scheduledTime) - new Date(b.data.scheduledTime)),
    [draftsList]
  );

  const [draftsOpen, setDraftsOpen] = useState(true);
  const [draftSearch, setDraftSearch] = useState('');
  const [draftFormat, setDraftFormat] = useState('all');
  const [draftSort, setDraftSort] = useState('recent');
  const [pendingDeleteDraftId, setPendingDeleteDraftId] = useState(null);
  const [queueOpen, setQueueOpen] = useState(true);
  const [activeSidePanel, setActiveSidePanel] = useState(null); // 'analytics' | 'schedule' | null
  const totalScheduled = scheduledDrafts.length;
  const draftFormats = useMemo(
    () => [...new Set(draftsList.map((draft) => draft.postType).filter(Boolean))].sort(),
    [draftsList]
  );
  const visibleDrafts = useMemo(() => {
    const needle = draftSearch.trim().toLowerCase();
    const filtered = draftsList.filter((draft) => {
      if (draftFormat !== 'all' && draft.postType !== draftFormat) return false;
      if (!needle) return true;
      const haystack = [
        draft.postType,
        draft.data?.content,
        draft.data?.typeData?.link?.title,
        draft.data?.typeData?.event?.title,
        draft.data?.typeData?.audio?.title,
        Array.isArray(draft.data?.typeData?.poll?.options)
          ? draft.data.typeData.poll.options
              .map((option) => (typeof option === 'string' ? option : option?.text || ''))
              .join(' ')
          : '',
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(needle);
    });
    return [...filtered].sort((a, b) => (
      draftSort === 'oldest'
        ? (a.updatedAt || 0) - (b.updatedAt || 0)
        : (b.updatedAt || 0) - (a.updatedAt || 0)
    ));
  }, [draftsList, draftSearch, draftFormat, draftSort]);
  const hasDraftFilters = draftSearch.trim().length > 0 || draftFormat !== 'all' || draftSort !== 'recent';

  const secondaryWorkspace = (
    <div className="space-y-3.5">
      {/* Promoted / Sponsored Campaign Quick-Launch */}
      <div className={`${SURFACE_GLASS_CLASS} p-3.5 sm:p-4 relative overflow-hidden`}>
        <div className="absolute top-0 inset-x-0 h-[2px]" style={{ background: BRAND_GRADIENT }} />
        <div className="flex flex-col gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <span
              className="w-8 h-8 rounded-xl flex items-center justify-center text-onmedia shrink-0 shadow-sm"
              style={{ background: BRAND_GRADIENT }}
            >
              <Megaphone className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 flex-wrap">
                <h2 className="text-sm font-bold text-arv-ink dark:text-arv-ink leading-snug">
                  Sponsored &amp; Promoted Post
                </h2>
                <span aria-hidden="true" className="text-xs text-arv-ink-muted">·</span>
                <span className="text-xs font-semibold text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] whitespace-nowrap">
                  Ads Studio
                </span>
              </div>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary mt-0.5 leading-relaxed">
                Launch a tracked commercial post with audience targeting, CTA button, and budget controls.
              </p>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {[
              { id: 'image', label: 'Photo Ad' },
              { id: 'video', label: 'Video Ad' },
              { id: 'text', label: 'Text Ad' },
            ].map((adFormat) => (
              <button
                key={adFormat.id}
                type="button"
                onClick={() => startAdPost(adFormat.id)}
                onPointerEnter={() => preloadEditor(adFormat.id)}
                className="min-h-[44px] px-2.5 py-2 rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] dark:border-white/[0.08] bg-arv-canvas-elevated dark:bg-arv-surface-raised hover:border-arvdoul-indigo/40 dark:hover:border-[color-mix(in_srgb,var(--arv-brand-electric)_40%,transparent)] text-xs font-semibold text-arv-ink dark:text-arv-ink transition-all cursor-pointer whitespace-nowrap truncate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                {adFormat.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Resume Latest Draft */}
      {draftsList.length > 0 && (
        <div className={`${SURFACE_GLASS_CLASS} p-3.5 sm:p-4 flex items-center justify-between gap-3`}>
          <div className="flex items-center gap-3 min-w-0">
            <span
              className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]"
              style={{ backgroundColor: brandRgba(0.12) }}
            >
              <RotateCcw className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-arv-ink dark:text-arv-ink truncate">
                Continue Draft
              </p>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary truncate tabular-nums">
                <span className="capitalize">{draftsList[0].postType}</span>
                <span aria-hidden="true"> · </span>
                {new Date(draftsList[0].updatedAt).toLocaleDateString()}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={resumeLatestDraft}
            className="min-h-[44px] px-4 py-2 rounded-xl text-onmedia text-xs font-semibold shrink-0 hover:opacity-95 transition-opacity whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            style={{ background: BRAND_GRADIENT }}
          >
            Continue
          </button>
        </div>
      )}

      {/* Expandable Drafts List */}
      {draftsList.length > 0 && (
        <div className={`${SURFACE_GLASS_CLASS} p-3.5 sm:p-4`}>
          <button
            type="button"
            aria-expanded={draftsOpen}
            onClick={() => setDraftsOpen((v) => !v)}
            className="w-full min-h-[44px] flex items-center justify-between text-left rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <span className="text-sm font-semibold text-arv-ink dark:text-arv-ink tabular-nums">
              Saved Drafts ({visibleDrafts.length === draftsList.length ? draftsList.length : `${visibleDrafts.length}/${draftsList.length}`})
            </span>
            <ChevronDown
              aria-hidden="true"
              className={`w-4 h-4 text-arv-ink-muted transition-transform ${
                draftsOpen ? 'rotate-180' : ''
              }`}
            />
          </button>
          {draftsOpen && (
            <div className="mt-2 grid grid-cols-1 sm:grid-cols-[1fr_auto_auto_auto] gap-2">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-arv-ink-muted" aria-hidden="true" />
                <input
                  type="search"
                  value={draftSearch}
                  onChange={(e) => setDraftSearch(e.target.value)}
                  aria-label="Search saved drafts"
                  placeholder="Search drafts…"
                  className="w-full min-h-[40px] pl-9 pr-3 rounded-xl border border-arv-line bg-arv-surface-inset text-xs font-medium text-arv-ink outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                />
              </div>
              <select
                value={draftFormat}
                onChange={(e) => setDraftFormat(e.target.value)}
                aria-label="Filter drafts by format"
                className="min-h-[40px] px-3 rounded-xl border border-arv-line bg-arv-surface-inset text-xs font-semibold text-arv-ink outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <option value="all">All formats</option>
                {draftFormats.map((format) => (
                  <option key={format} value={format}>{format}</option>
                ))}
              </select>
              <select
                value={draftSort}
                onChange={(e) => setDraftSort(e.target.value)}
                aria-label="Sort saved drafts"
                className="min-h-[40px] px-3 rounded-xl border border-arv-line bg-arv-surface-inset text-xs font-semibold text-arv-ink outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <option value="recent">Newest first</option>
                <option value="oldest">Oldest first</option>
              </select>
              {hasDraftFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setDraftSearch('');
                    setDraftFormat('all');
                    setDraftSort('recent');
                  }}
                  className="min-h-[40px] px-3 rounded-xl border border-arv-line bg-arv-surface-inset text-xs font-semibold text-arv-ink inline-flex items-center justify-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                  Clear
                </button>
              )}
            </div>
          )}
          {draftsOpen && visibleDrafts.length === 0 && (
            <p className="mt-2 text-xs text-arv-ink-muted" role="status">
              No drafts match those filters.
            </p>
          )}
          <AnimatePresence>
            {draftsOpen && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="overflow-hidden"
              >
                <div className="mt-2.5 h-56 w-full">
                  <Suspense
                    fallback={
                      <div className="h-full flex items-center justify-center">
                        <LoadingSpinner size="sm" />
                      </div>
                    }
                  >
                    <LazyVirtuoso
                      data={visibleDrafts}
                      itemContent={(_index, draft) => (
                        <div className="flex items-center justify-between gap-2.5 p-2.5 rounded-xl bg-arv-surface-inset dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)] dark:border-white/[0.08] mb-2">
                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums">
                              <span className="font-semibold capitalize text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]">
                                {draft.postType}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{new Date(draft.updatedAt).toLocaleDateString()}</span>
                              {draft.data?.scheduledTime && (
                                <span className="rounded-full bg-[color-mix(in_srgb,var(--arv-info)_14%,transparent)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--arv-info)]">
                                  Scheduled
                                </span>
                              )}
                            </div>
                            <p className="text-sm text-arv-ink dark:text-arv-ink truncate mt-0.5">
                              {String(draft.data?.content || '').slice(0, 60) || draft.data?.typeData?.event?.title || draft.data?.typeData?.link?.title || draft.data?.typeData?.audio?.title || 'Untitled draft'}
                            </p>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => loadVersions(draft.id)}
                              aria-label={`View version history for ${draft.postType} draft`}
                              className="min-h-[44px] px-2.5 py-1.5 text-xs font-medium rounded-lg border border-arv-line dark:border-white/[0.1] bg-white dark:bg-arv-surface-raised text-arv-ink dark:text-arv-ink hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_60%,transparent)] dark:hover:bg-[var(--arv-surface-selected)] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                            >
                              History
                            </button>
                            <button
                              type="button"
                              onClick={() => saveDraftAsTemplate(draft.id)}
                              aria-label="Save draft as template"
                              className="min-h-[44px] min-w-[36px] rounded-lg border border-arv-line bg-arv-surface-inset text-arv-ink-secondary hover:text-arv-ink flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                            >
                              <LayoutTemplate className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => duplicateDraft(draft.id)}
                              aria-label="Duplicate draft"
                              className="min-h-[44px] min-w-[36px] rounded-lg border border-arv-line bg-arv-surface-inset text-arv-ink-secondary hover:text-arv-ink flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                            >
                              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                            {pendingDeleteDraftId === draft.id ? (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => { deleteDraft(draft.id); setPendingDeleteDraftId(null); }}
                                  className="min-h-[44px] px-2.5 rounded-lg bg-[var(--arv-error)] text-onmedia text-[11px] font-bold cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                                >
                                  Delete
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPendingDeleteDraftId(null)}
                                  className="min-h-[44px] px-2 rounded-lg text-[11px] font-semibold text-arv-ink-muted hover:text-arv-ink cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setPendingDeleteDraftId(draft.id)}
                                aria-label="Delete draft"
                                className="min-h-[44px] min-w-[36px] rounded-lg border border-arv-line bg-arv-surface-inset text-[var(--arv-error)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => loadDraft(draft.id)}
                              className="min-h-[44px] px-3 py-1.5 text-xs font-semibold rounded-lg text-onmedia whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                              style={{ background: BRAND_GRADIENT }}
                            >
                              Open
                            </button>
                          </div>
                        </div>
                      )}
                    />
                  </Suspense>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {/* Offline Queue */}
      {offlineQueueItems.length > 0 && (
        <div className={`${SURFACE_GLASS_CLASS} p-3.5 sm:p-4`}>
          <button
            type="button"
            aria-expanded={queueOpen}
            onClick={() => setQueueOpen((v) => !v)}
            className="w-full min-h-[44px] flex items-center justify-between text-left rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <span className="text-sm font-semibold text-[var(--arv-warning)] dark:text-[var(--arv-warning)] tabular-nums">
              Offline Queue ({offlineQueueItems.length})
            </span>
            <ChevronDown
              aria-hidden="true"
              className={`w-4 h-4 text-arv-ink-muted transition-transform ${
                queueOpen ? 'rotate-180' : ''
              }`}
            />
          </button>
          <AnimatePresence>
            {queueOpen && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="overflow-hidden"
              >
                <div className="mt-2.5 space-y-2 max-h-56 overflow-y-auto">
                  {offlineQueueItems.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2.5 p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)]"
                    >
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-semibold capitalize text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
                          {item.postType}
                        </p>
                        <p className="text-xs text-arv-ink-secondary dark:text-arv-ink truncate tabular-nums">
                          {new Date(item.createdAt).toLocaleString()}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => retryOfflineItem(item.id)}
                          className="min-h-[44px] px-3 py-1.5 text-xs font-semibold rounded-lg text-onmedia whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                          style={{ background: BRAND_GRADIENT }}
                        >
                          Retry
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteOfflineItem(item.id)}
                          className="min-h-[44px] px-3 py-1.5 text-xs font-semibold rounded-lg bg-[var(--arv-error)] text-onmedia hover:bg-[var(--arv-error)] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}
    </div>
  );

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-3 sm:py-5 space-y-4">
      {/* Studio Action Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {!hasTopAppBar && (
            <button
              type="button"
              onClick={() => (typeof window !== 'undefined' && window.history.length > 1 ? navigate(-1) : navigate('/home', { replace: true }))}
              aria-label="Go back"
              className="min-h-[44px] min-w-[44px] -ml-1.5 rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/12 bg-white dark:bg-arv-surface-raised flex items-center justify-center text-arv-ink dark:text-arv-ink hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-raised transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}
          {!hasTopAppBar && (
            <div className="min-w-0">
              <h1 className="text-lg sm:text-xl font-bold tracking-tight text-arv-ink dark:text-arv-ink truncate text-balance">
                Create Post
              </h1>
              <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary truncate">
                Choose a format to compose for your feed or community
              </p>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={loadTemplates}
            className="min-h-[44px] px-3 py-2 rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] dark:border-white/[0.09] bg-white dark:bg-arv-surface-inset text-xs font-semibold text-arv-ink dark:text-arv-ink hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-inset transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <LayoutTemplate className="w-4 h-4 text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]" />
            <span>Templates</span>
          </button>
          <button
            type="button"
            onClick={() =>
              setActiveSidePanel((cur) => (cur === 'schedule' ? null : 'schedule'))
            }
            aria-pressed={activeSidePanel === 'schedule'}
            style={
              activeSidePanel === 'schedule'
                ? { backgroundColor: brandRgba(0.12), borderColor: brandRgba(0.38) }
                : undefined
            }
            className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs font-semibold transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
              activeSidePanel === 'schedule'
                ? 'text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]'
                : 'border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] dark:border-white/[0.09] bg-white dark:bg-arv-surface-inset text-arv-ink dark:text-arv-ink hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-inset'
            }`}
          >
            <Calendar className="w-4 h-4" />
            <span className="tabular-nums">
              Scheduled{totalScheduled > 0 ? ` (${totalScheduled})` : ''}
            </span>
          </button>
          <button
            type="button"
            onClick={() =>
              setActiveSidePanel((cur) => (cur === 'analytics' ? null : 'analytics'))
            }
            aria-pressed={activeSidePanel === 'analytics'}
            style={
              activeSidePanel === 'analytics'
                ? { backgroundColor: brandRgba(0.12), borderColor: brandRgba(0.38) }
                : undefined
            }
            className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs font-semibold transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
              activeSidePanel === 'analytics'
                ? 'text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]'
                : 'border-[color-mix(in_srgb,var(--arv-border-subtle)_90%,transparent)] dark:border-white/[0.09] bg-white dark:bg-arv-surface-inset text-arv-ink dark:text-arv-ink hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-inset'
            }`}
          >
            <BarChart2 className="w-4 h-4" />
            <span>Insights</span>
          </button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-12 items-start">
        <div className="lg:col-span-7 space-y-4">
          {/* Sleek Compact 3x3 Post Format Grid */}
          <div className="grid grid-cols-3 gap-2">
            {POST_TYPES.map((type) => {
              const draftCount = draftCounts[type.id] || 0;
              return (
                <button
                  key={type.id}
                  type="button"
                  onClick={() => selectPostType(type.id)}
                  onPointerDown={() => preloadEditor(type.id)}
                  onPointerEnter={() => preloadEditor(type.id)}
                  onFocus={() => preloadEditor(type.id)}
                  className={`${SURFACE_GLASS_CLASS} group relative flex flex-col sm:flex-row items-center justify-center sm:justify-start gap-1 sm:gap-2 px-2 py-2 sm:px-2.5 sm:py-2 min-h-[54px] sm:min-h-[52px] rounded-xl text-center sm:text-left hover:border-arvdoul-indigo/40 dark:hover:border-[color-mix(in_srgb,var(--arv-brand-electric)_40%,transparent)] hover:-translate-y-0.5 active:scale-[0.98] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple cursor-pointer`}
                  aria-label={`Create ${type.label}`}
                >
                  <type.icon className="w-6 h-6 sm:w-7 sm:h-7 shrink-0 transition-transform duration-150 group-hover:scale-105" />
                  {draftCount > 0 && (
                    <span
                      className="absolute top-1.5 right-2 text-[10px] font-bold text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] tabular-nums leading-none"
                      title={`${draftCount} draft${draftCount === 1 ? '' : 's'}`}
                    >
                      {draftCount}
                    </span>
                  )}
                  <div className="min-w-0 w-full sm:flex-1">
                    <span className="block text-[11px] sm:text-xs font-semibold text-arv-ink dark:text-arv-ink leading-tight truncate">
                      {type.label}
                    </span>
                    <span className="hidden sm:block text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary leading-tight truncate mt-0.5">
                      {type.subtitle}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {activeSidePanel ? secondaryWorkspace : null}
        </div>

        {/* Right Column: Insights/Schedule drawer when active, or Ads & Drafts Studio by default */}
        <div className="lg:col-span-5">
          {activeSidePanel ? (
            <Suspense
              fallback={
                <div className={`${SURFACE_GLASS_CLASS} p-8 flex items-center justify-center`}>
                  <LoadingSpinner size="sm" />
                </div>
              }
            >
              <CreatorInsightsDrawer
                activeTab={activeSidePanel}
                scheduledDrafts={scheduledDrafts}
                onEditScheduledDraft={(draft) => loadDraft(draft.id)}
                onClose={() => setActiveSidePanel(null)}
              />
            </Suspense>
          ) : (
            secondaryWorkspace
          )}
        </div>
      </div>
    </div>
  );
});

function CreatorShell({ children }) {
  const { goBackToLauncher } = useCreatePostServices();
  const { state } = useCreatePostState();
  const { hasTopAppBar } = useLayoutChrome();
  const typeLabel =
    POST_TYPES.find((t) => t.id === state.postType)?.label || 'Post';

  return (
    <div className="flex flex-col min-h-full bg-arv-canvas dark:bg-arv-canvas">
      {!hasTopAppBar && (
        <div className="h-14 px-4 sm:px-6 bg-white dark:bg-arv-surface-inset border-b border-[color-mix(in_srgb,var(--arv-border-subtle)_85%,transparent)] dark:border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={goBackToLauncher}
              aria-label="Back to post formats"
              className="min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center rounded-xl text-arv-ink dark:text-arv-ink hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <span className="font-semibold text-sm sm:text-base text-arv-ink dark:text-arv-ink truncate">
              {state.editPostId ? `Edit ${typeLabel}` : `Create ${typeLabel}`}
            </span>
          </div>
        </div>
      )}
      {children}
    </div>
  );
}

function EnhancedStep3View() {
  return <ComposerControlCenter />;
}

function CreatePostShell({ children }) {
  const { state, dispatch } = useCreatePostState();
  const { goBackToLauncher, publishPost, saveDraft } = useCreatePostServices();
  const { hasTopAppBar } = useLayoutChrome();
  const ready = canProceedForState(state);

  return (
    <div className="flex flex-col flex-1">
      {state.step > 1 && <StepIndicator />}
      <div className={hasTopAppBar ? 'flex-1 px-3 sm:px-6 pb-8' : 'flex-1 px-3 sm:px-6 pb-24 lg:pb-6'}>
        {children}
      </div>
      {!hasTopAppBar && (
        <div className="sticky bottom-[calc(76px+env(safe-area-inset-bottom,0px))] lg:bottom-0 z-20 flex justify-between items-center gap-2.5 px-4 sm:px-6 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-arv-canvas dark:bg-arv-surface-inset border-t border-[color-mix(in_srgb,var(--arv-border-subtle)_85%,transparent)] dark:border-white/[0.08]">
          {state.loading && (
            <div
              role="progressbar"
              aria-label="Publishing post"
              className="absolute top-0 inset-x-0 h-[2px]"
              style={{ background: BRAND_GRADIENT }}
            />
          )}
          <button
            type="button"
            onClick={() => {
              if (state.step <= 1) goBackToLauncher();
              else dispatch({ type: 'SET_STEP', payload: state.step - 1 });
            }}
            className="min-h-[44px] px-3.5 sm:px-4 py-2 rounded-xl border border-arv-line dark:border-white/[0.1] bg-white dark:bg-arv-surface-raised text-arv-ink dark:text-arv-ink text-xs sm:text-sm font-semibold hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-raised transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            {state.step === 3 ? 'Back to Edit' : 'Back'}
          </button>

          {state.step === 2 ? (
            <div className="flex items-center gap-2">
              {!state.editPostId && (
                <button
                  type="button"
                  onClick={saveDraft}
                  aria-label="Save Draft"
                  className="inline-flex min-h-[44px] px-3 sm:px-4 py-2 rounded-xl border border-arv-line dark:border-white/[0.1] bg-white dark:bg-arv-surface-raised text-xs font-semibold text-arv-ink dark:text-arv-ink hover:bg-[var(--arv-surface-hover)] dark:hover:bg-arv-surface-raised transition-colors items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Save Draft</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => publishPost()}
                disabled={state.loading || !ready}
                className="min-h-[44px] px-4 sm:px-5 py-2 rounded-xl font-semibold text-onmedia text-xs sm:text-sm bg-[var(--arv-success)] hover:bg-[var(--arv-success)] transition-colors flex items-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                {state.loading ? (
                  <>
                    <LoadingSpinner size="xs" color="white" />
                    <span>Publishing...</span>
                  </>
                ) : (
                  <span>{state.editPostId ? 'Save Changes' : 'Publish'}</span>
                )}
              </button>
              <button
                type="button"
                onClick={() => dispatch({ type: 'SET_STEP', payload: 3 })}
                disabled={!ready}
                className="min-h-[44px] px-4 sm:px-5 py-2 rounded-xl font-semibold text-onmedia text-xs sm:text-sm transition-opacity flex items-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                style={ready ? { background: BRAND_GRADIENT } : { backgroundColor: '#64748b' }}
              >
                <span>Options</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              {!state.editPostId && (
                <button
                  type="button"
                  onClick={saveDraft}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-arv-line dark:border-white/12 bg-white dark:bg-arv-surface-raised text-xs sm:text-sm font-semibold text-arv-ink dark:text-arv-ink hover:bg-[var(--arv-surface-hover)] dark:hover:bg-[var(--arv-surface-selected)] transition-colors flex items-center gap-1.5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save Draft</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => publishPost()}
                disabled={state.loading || !ready}
                className="min-h-[44px] px-6 py-2 rounded-xl font-semibold text-onmedia text-sm shadow-lg hover:opacity-95 transition-opacity flex items-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                style={{ background: BRAND_GRADIENT }}
              >
                {state.loading ? (
                  <>
                    <LoadingSpinner size="xs" color="white" />
                    <span>Publishing...</span>
                  </>
                ) : (
                  <span>
                    {state.editPostId
                      ? 'Save Changes'
                      : state.scheduledTime
                      ? 'Schedule Post'
                      : 'Publish Post'}
                  </span>
                )}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CreatePostContent() {
  const { state } = useCreatePostState();
  const ready = canProceedForState(state);

  useEffect(() => {
    if (state.step === 2) {
      import('./CreatePost/sections/ComposerControlCenter.jsx').catch((err) => {
        __log.warn('[CreatePost] Control center preload note:', err?.message);
      });
      import('./CreatePost/postPublishPipeline.js').catch((err) => {
        __log.warn('[CreatePost] Publish pipeline preload note:', err?.message);
      });
    }
  }, [state.step]);

  const step2Content = useMemo(() => {
    if (!state.postType) return null;
    switch (state.postType) {
      case 'text':
        return <CreateText />;
      case 'image':
        return <CreateImage />;
      case 'video':
        return <CreateVideo />;
      case 'poll':
        return <CreatePoll />;
      case 'question':
        return <CreateQuestion />;
      case 'link':
        return <CreateLink />;
      case 'audio':
        return <CreateAudio />;
      case 'event':
        return <CreateEvent />;
      default:
        return null;
    }
  }, [state.postType]);

  if (state.step === 1 || !state.postType) {
    return (
      <div className="min-h-full bg-arv-canvas dark:bg-arv-canvas">
        <ErrorBoundary fallback={<div className="p-4 text-[var(--arv-error)]">Launcher failed to render</div>}>
          <LauncherGrid />
        </ErrorBoundary>
      </div>
    );
  }

  return (
    <Suspense fallback={<DelayedEditorFallback />}>
      <ErrorBoundary fallback={<div className="p-4 text-[var(--arv-error)]">Failed to load editor.</div>}>
        <CreatorShell>
          <CreatePostShell>
            {state.step === 2 ? (
              <div className="max-w-5xl mx-auto pt-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 px-1">
                  <div className="flex items-center gap-2.5">
                    <span className="w-7 h-7 rounded-lg bg-arvdoul-indigo/10 dark:bg-[var(--arv-surface-selected)] text-arvdoul-indigo dark:text-arv-ink flex items-center justify-center font-bold text-xs tabular-nums">
                      01
                    </span>
                    <div>
                      <h2 className="text-sm font-semibold text-arv-ink dark:text-arv-ink">
                        Content Studio
                      </h2>
                      <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
                        Compose media and copy, then continue to Control Center (Sections 02–10)
                      </p>
                    </div>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                      ready
                        ? 'bg-[color-mix(in_srgb,var(--arv-success)_12%,transparent)] text-[var(--arv-success)] dark:text-[var(--arv-success)] border-[color-mix(in_srgb,var(--arv-success)_25%,transparent)]'
                        : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_70%,transparent)] dark:bg-arv-surface-inset text-arv-ink-secondary dark:text-arv-ink border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)] dark:border-white/10'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        ready ? 'bg-[var(--arv-success)]' : 'bg-arv-surface-secondary'
                      }`}
                    />
                    <span>{ready ? 'Ready to publish' : 'Add content to continue'}</span>
                  </span>
                </div>
                {step2Content}
              </div>
            ) : (
              <EnhancedStep3View />
            )}
          </CreatePostShell>
        </CreatorShell>
      </ErrorBoundary>
    </Suspense>
  );
}

export default function CreatePostEntry() {
  return (
    <CreatePostProvider>
      <EditPostLoader />
      <CreatePostContent />
    </CreatePostProvider>
  );
}
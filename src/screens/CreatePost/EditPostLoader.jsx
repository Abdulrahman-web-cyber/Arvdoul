// src/screens/CreatePost/EditPostLoader.jsx
import { logger as __log } from '../../utils/Logger.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AlertCircle } from 'lucide-react';
import { useCreatePostState } from './CreatePostContext.jsx';
import { POST_TYPES } from './createPostConstants.js';
import LoadingSpinner from '../../components/Shared/LoadingSpinner.jsx';

export default function EditPostLoader() {
  const [searchParams] = useSearchParams();
  const { postId: routePostId } = useParams();
  const { state, dispatch } = useCreatePostState();
  const editId = searchParams.get('edit') || routePostId || null;
  const quoteSnippet = searchParams.get('quote');
  const location = useLocation();
  const navigate = useNavigate();

  const stateRef = useRef(state);
  stateRef.current = state;
  const lastLocationKeyRef = useRef(null);
  const lastEditIdRef = useRef(null);
  const loadedTypeKeyRef = useRef(null);
  const loadedQuoteKeyRef = useRef(null);
  const ownedHandoffUrlRef = useRef(null);

  const [loadingEdit, setLoadingEdit] = useState(false);
  const [editError, setEditError] = useState(null);

  useEffect(() => {
    return () => {
      if (ownedHandoffUrlRef.current) {
        URL.revokeObjectURL(ownedHandoffUrlRef.current);
        ownedHandoffUrlRef.current = null;
      }
    };
  }, []);

  // Consume navigation state handoffs (video export, audio export, sound selection, thumbnail return, prefill text)
  useEffect(() => {
    const file = location.state?.videoFile;
    const url = location.state?.videoUrl;
    const thumbnailFile = location.state?.thumbnailFile;
    const thumbnailUrl = location.state?.thumbnailUrl;
    const audioFile = location.state?.audioFile;
    const audioDataUrl = location.state?.audioDataUrl;
    const audioBlob = location.state?.audioBlob;
    const selectedAudio = location.state?.selectedAudio;
    const prefillContent = location.state?.prefillContent;
    const title = location.state?.title;
    const mediaType = location.state?.mediaType;
    const prefillType = location.state?.prefillType;
    const draftId = location.state?.draftId;
    const mediaId = location.state?.mediaId;

    const handoffKey = `${location.key || ''}:${draftId || ''}:${mediaId || ''}:${Boolean(file)}:${Boolean(url)}:${Boolean(
      thumbnailFile || thumbnailUrl
    )}:${Boolean(audioFile)}:${Boolean(audioDataUrl)}:${Boolean(audioBlob)}:${
      selectedAudio?.id || ''
    }:${Boolean(prefillContent)}`;

    if (
      !file &&
      !url &&
      !thumbnailFile &&
      !thumbnailUrl &&
      !audioFile &&
      !audioDataUrl &&
      !audioBlob &&
      !selectedAudio &&
      !prefillContent
    ) {
      return;
    }
    if (lastLocationKeyRef.current === handoffKey) return;
    lastLocationKeyRef.current = handoffKey;

    if (thumbnailFile || thumbnailUrl) {
      const currentItems = Array.isArray(stateRef.current?.mediaItems) ? stateRef.current.mediaItems : [];
      if (currentItems.length > 0) {
        const targetVideo = currentItems.find((m) => m.type === 'video') || currentItems[0];
        dispatch({
          type: 'UPDATE_MEDIA_ITEM',
          payload: {
            id: targetVideo.id,
            updates: {
              thumbnailFile: thumbnailFile || null,
              thumbnail: thumbnailUrl || targetVideo.thumbnail || null,
              thumbnailUrl: thumbnailUrl || targetVideo.thumbnailUrl || null,
            },
          },
        });
      }
      dispatch({ type: 'SET_POST_TYPE', payload: prefillType || 'video' });
      dispatch({ type: 'SET_STEP', payload: 2 });
      return;
    }

    if (file || url) {
      const exportDuration = Number(location.state?.duration) || 0;
      const exportSubType = location.state?.subType || 'spark';
      dispatch({
        type: 'SET_MEDIA_ITEMS',
        payload: [
          {
            id: 'video-export',
            type: mediaType === 'photo' ? 'image' : 'video',
            file: file || null,
            url: file ? '' : url,
            preview: url || '',
            name: title || 'video',
            alt: '',
            duration: exportDuration,
          },
        ],
      });
      if (mediaType !== 'photo' && mediaType !== 'audio') {
        dispatch({
          type: 'SET_TYPE_DATA',
          payload: {
            video: {
              file: file || null,
              url: file ? '' : url || '',
              duration: exportDuration,
              subType: exportSubType,
            },
          },
        });
      }
      if (title) dispatch({ type: 'SET_CONTENT', payload: `${title} ` });
      dispatch({
        type: 'SET_POST_TYPE',
        payload: mediaType === 'audio' || mediaType === 'photo' ? mediaType : 'video',
      });
      dispatch({ type: 'SET_STEP', payload: 2 });
      return;
    }

    if (selectedAudio) {
      const audioUrl = selectedAudio.audioUrl || selectedAudio.url || '';
      if (audioUrl) {
        dispatch({
          type: 'SET_TYPE_DATA',
          payload: {
            audio: {
              url: audioUrl,
              previewUrl: audioUrl,
              title: selectedAudio.title || 'Untitled Audio',
              artist: selectedAudio.artist || selectedAudio.creatorName || '',
              genre: selectedAudio.genre || '',
              coverUrl: selectedAudio.coverUrl || selectedAudio.thumbnail || '',
              sourceSoundId: selectedAudio.id || null,
            },
          },
        });
        dispatch({
          type: 'SET_MEDIA_ITEMS',
          payload: [
            {
              id: 'audio-main',
              type: 'audio',
              file: null,
              url: audioUrl,
              preview: audioUrl,
              name: selectedAudio.title || 'audio',
              alt: selectedAudio.title || 'Audio track',
            },
          ],
        });
        dispatch({ type: 'SET_CONTENT_READY', payload: true });
        if (selectedAudio.title) {
          dispatch({ type: 'SET_CONTENT', payload: `${selectedAudio.title} ` });
        }
        dispatch({ type: 'SET_POST_TYPE', payload: 'audio' });
        dispatch({ type: 'SET_STEP', payload: 2 });
        return;
      }
    }

    if (audioFile || audioDataUrl || audioBlob) {
      if (draftId) return;
      let active = true;
      (async () => {
        let resolvedFile = audioFile || null;
        if (!resolvedFile && audioBlob) {
          resolvedFile = new File([audioBlob], `${title || 'audio_mix'}.wav`, {
            type: audioBlob.type || 'audio/wav',
          });
        } else if (!resolvedFile && audioDataUrl) {
          try {
            const { mediaUrlToFile } = await import('./postMediaPipeline.js');
            resolvedFile = await mediaUrlToFile(
              audioDataUrl,
              `${title || 'audio_mix'}.wav`,
              'audio/wav'
            );
          } catch (err) {
            __log.warn('[EditPostLoader] Could not decode audioDataUrl:', err?.message);
          }
        }
        if (!active) return;
        if (ownedHandoffUrlRef.current) {
          URL.revokeObjectURL(ownedHandoffUrlRef.current);
          ownedHandoffUrlRef.current = null;
        }
        const localUrl = resolvedFile ? URL.createObjectURL(resolvedFile) : audioDataUrl || '';
        if (resolvedFile && localUrl.startsWith('blob:')) {
          ownedHandoffUrlRef.current = localUrl;
        }
        dispatch({
          type: 'SET_TYPE_DATA',
          payload: {
            audio: {
              url: '',
              previewUrl: localUrl,
              file: resolvedFile,
              title: title || 'Audio Mix',
              artist: '',
            },
          },
        });
        dispatch({
          type: 'SET_MEDIA_ITEMS',
          payload: resolvedFile
            ? [
                {
                  id: 'audio-main',
                  type: 'audio',
                  file: resolvedFile,
                  preview: localUrl,
                  url: '',
                  name: title || resolvedFile.name || 'audio_mix',
                  alt: title || 'Audio Mix',
                },
              ]
            : [],
        });
        dispatch({ type: 'SET_CONTENT_READY', payload: Boolean(resolvedFile || localUrl) });
        if (title && !stateRef.current?.content) dispatch({ type: 'SET_CONTENT', payload: `${title} ` });
        dispatch({ type: 'SET_POST_TYPE', payload: 'audio' });
        dispatch({ type: 'SET_STEP', payload: 2 });
      })();
      return () => {
        active = false;
      };
    }

    if (typeof prefillContent === 'string' && prefillContent.trim()) {
      dispatch({ type: 'SET_CONTENT', payload: prefillContent });
      dispatch({ type: 'SET_POST_TYPE', payload: prefillType || 'text' });
      dispatch({ type: 'SET_STEP', payload: 2 });
    }
  }, [location.key, location.state, dispatch]);

  // Quote Post snippet
  useEffect(() => {
    if (!quoteSnippet || loadedQuoteKeyRef.current === quoteSnippet) return;
    loadedQuoteKeyRef.current = quoteSnippet;
    const quoted = quoteSnippet
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
    dispatch({
      type: 'LOAD_DRAFT',
      payload: {
        postType: 'text',
        step: 2,
        content: `${quoted}\n\n`,
        contentJSON: null,
        mediaItems: [],
        visibility: 'public',
        isDraftLoaded: true,
        isDirty: false,
      },
    });
  }, [quoteSnippet, dispatch]);

  // Query param ?type= deep-link
  useEffect(() => {
    const requestedType = searchParams.get('type');
    if (!requestedType || editId) return;
    const typeKey = `${location.key || ''}:${requestedType}`;
    if (loadedTypeKeyRef.current === typeKey) return;
    if (!POST_TYPES.some((t) => t.id === requestedType)) return;
    loadedTypeKeyRef.current = typeKey;
    if (requestedType === 'vibe') {
      navigate('/create-story', { replace: true });
      return;
    }
    dispatch({ type: 'SET_POST_TYPE', payload: requestedType });
    dispatch({ type: 'SET_STEP', payload: 2 });
  }, [searchParams, location.key, editId, dispatch, navigate]);

  // Load existing post for /edit/:postId or ?edit=<id> across all 8 types
  const fetchPostForEdit = useCallback(async () => {
    if (!editId) return;
    setLoadingEdit(true);
    setEditError(null);
    try {
      const { getFirestoreService } = await import('../../services/firestoreService.js');
      const res = await getFirestoreService().getPost(editId);
      if (!res?.success || !res.post) {
        throw new Error(res?.error || 'Could not find that post to edit.');
      }
      const p = res.post;
      const postType = p.type || 'text';
      const hydratedMedia = (Array.isArray(p.media) ? p.media : []).map((m, i) => ({
        id: m.id || `edit_${i}`,
        type: m.type === 'video' ? 'video' : m.type === 'audio' ? 'audio' : 'image',
        url: m.url || '',
        preview: m.url || '',
        thumbnail: m.thumbnail || null,
        thumbnailUrl: m.thumbnail || null,
        storagePath: m.storagePath || null,
        file: null,
        name: m.name || '',
        alt: m.alt || '',
        duration: m.duration || 0,
        size: m.size || 0,
      }));

      const rawScheduled = p.scheduledTime?.toDate
        ? p.scheduledTime.toDate().toISOString()
        : p.scheduledTime || null;
      const rawClosesAt = p.poll?.closesAt?.toDate
        ? p.poll.closesAt.toDate().toISOString()
        : p.poll?.closesAt || null;

      dispatch({
        type: 'LOAD_DRAFT',
        payload: {
          postType,
          content: p.content || '',
          contentJSON: p.contentJSON || null,
          mediaItems: hydratedMedia,
          visibility: p.visibility || 'public',
          location: p.location || null,
          hashtags: Array.isArray(p.hashtags) ? p.hashtags : [],
          scheduledTime: rawScheduled,
          pollClosesAt: rawClosesAt,
          typeData: {
            poll: {
              options: Array.isArray(p.poll?.options)
                ? p.poll.options.map((o) => (typeof o === 'string' ? o : o?.text || ''))
                : [],
              allowMultiple: !!p.poll?.allowMultiple,
            },
            event: {
              id: p.event?.id || null,
              date: p.event?.date?.toDate
                ? p.event.date.toDate().toISOString()
                : p.event?.date || null,
              location: p.event?.location || '',
              locationData: p.event?.locationData || null,
              description: p.event?.description || '',
              coverImage: p.event?.coverImage || '',
              rsvpEnabled: p.event?.rsvpEnabled !== false,
              capacity: p.event?.capacity ?? null,
              timezone: p.event?.timezone || null,
            },
            link: {
              url: p.link?.url || '',
              title: p.link?.title || '',
              description: p.link?.description || p.link?.metadata?.description || '',
              image: p.link?.image || p.link?.thumbnail || p.link?.metadata?.image || '',
              domain: p.link?.domain || p.link?.metadata?.domain || '',
              metadata: p.link?.metadata || null,
              thumbnail: p.link?.thumbnail || p.link?.image || '',
            },
            audio: {
              file: null,
              url: p.audio?.url || '',
              previewUrl: p.audio?.url || null,
              coverUrl: p.audio?.coverUrl || null,
              coverFile: null,
              title: p.audio?.title || '',
              artist: p.audio?.artist || '',
              genre: p.audio?.genre || '',
              sourceSoundId: p.audio?.sourceSoundId || null,
              duration: p.audio?.duration || 0,
            },
            video: {
              file: null,
              url: p.video?.url || p.videoUrl || '',
              duration: p.duration || p.video?.duration || 0,
              subType: p.subType || 'spark',
              allowDownload: p.allowDownload ?? true,
              duetEnabled: p.duetEnabled ?? true,
              stitchEnabled: p.stitchEnabled ?? true,
              chapters: Array.isArray(p.chapters) ? p.chapters : [],
            },
          },
          identityMeta: p.identityMeta || undefined,
          distributionSettings: p.distributionSettings || undefined,
          engagementControls: p.engagementControls || undefined,
          commercialSettings: p.commercialDisclosure || p.partnership ? {
            disclosureType: p.commercialDisclosure?.type || 'none',
            affiliateLinkId: p.commercialDisclosure?.affiliateLinkId || null,
            affiliateUrl: p.commercialDisclosure?.affiliateUrl || '',
            affiliateLabel: p.commercialDisclosure?.affiliateLabel || '',
            promoCode: p.commercialDisclosure?.promoCode || '',
            productTag: p.commercialDisclosure?.productTag || '',
            ctaLabel: p.commercialDisclosure?.ctaLabel || 'Learn More',
            ctaUrl: p.commercialDisclosure?.ctaUrl || '',
            brandPartnerId: p.partnership?.brandPartnerId || '',
            brandPartnerName: p.partnership?.brandPartnerName || '',
            brandPartnerHandle: p.partnership?.brandPartnerHandle || '',
            partnershipId: p.partnership?.partnershipId || null,
            adAuthorizationId: p.partnership?.adAuthorizationId || null,
            adAuthorizationCode: p.partnership?.adAuthorizationCode || '',
            allowPartnerPromotion: Boolean(p.partnership?.allowPartnerPromotion),
          } : undefined,
          creatorPrograms: p.creatorPrograms || undefined,
          safetyAccessibility: p.safetyAccessibility || undefined,
          lifecycleSettings: p.lifecycleSettings || undefined,
          draftId: null,
          step: 2,
          isDraftLoaded: true,
          isDirty: false,
          editPostId: editId,
        },
      });
    } catch (err) {
      __log.warn('[EditPostLoader] Failed loading post:', err?.message);
      setEditError(err?.message || 'Failed to load post for editing.');
    } finally {
      setLoadingEdit(false);
    }
  }, [editId, dispatch]);

  useEffect(() => {
    if (!editId) {
      lastEditIdRef.current = null;
      return;
    }
    if (lastEditIdRef.current === editId) return;
    lastEditIdRef.current = editId;
    fetchPostForEdit();
  }, [editId, fetchPostForEdit]);

  if (!loadingEdit && !editError) return null;

  return (
    <div className="max-w-3xl mx-auto px-4 pt-3">
      {loadingEdit && (
        <div className="p-4 rounded-2xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08] bg-white dark:bg-arv-surface-inset flex items-center gap-3 text-sm text-arv-ink dark:text-arv-ink">
          <LoadingSpinner size="sm" />
          <span>Loading post for editing...</span>
        </div>
      )}
      {editError && (
        <div className="p-4 rounded-2xl border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] flex items-center justify-between gap-3 text-sm text-[var(--arv-error)] dark:text-[var(--arv-error)]">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="truncate">{editError}</span>
          </div>
          <button
            type="button"
            onClick={fetchPostForEdit}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--arv-error)] text-onmedia text-xs font-semibold hover:bg-[var(--arv-error)] transition-colors shrink-0"
          >
            Retry
          </button>
        </div>
      )}
    </div>
  );
}

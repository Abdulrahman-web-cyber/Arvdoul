// src/screens/CreatePost/CreateVideo.jsx
import { logger as __log } from '../../utils/Logger.js';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useDropzone } from 'react-dropzone';
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, useSortable, horizontalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { toast } from 'sonner';
import { v4 as uuidv4 } from 'uuid';
import { AlertCircle, CheckCircle2, Edit3, GripVertical, Palette, Plus, Save, Scissors, Upload, Video, WifiOff, X } from 'lucide-react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import LinkExtension from '@tiptap/extension-link';
import CharacterCount from '@tiptap/extension-character-count';
import 'tippy.js/dist/tippy.css';
import LoadingSpinner from '../../components/Shared/LoadingSpinner';
import { LazyImage } from '../../components/Shared/LazyImage';
import { useAuth } from '../../context/AuthContext';
import { getAuthService } from '../../services/authService';
import { BRAND_GRADIENT, brandRgba, tokens } from '../../design-system/tokens.js';
import { useCreatePostState, useCreatePostServices } from './CreatePostContext.jsx';
import {
  UserMention,
  HashtagMention,
  createMentionSuggestion,
  createHashtagSuggestion,
} from './tiptapShared.js';
import {
  MEDIA_LIMITS,
  MAX_FILE_SIZE_BYTES,
  SURFACE_GLASS_CLASS,
  SURFACE_WELL_CLASS,
  MAX_CAPTION_LENGTH,
  MAX_ALT_TEXT_LENGTH,
} from './createPostConstants.js';
import {
  generateVideoThumbnailBlob,
  uploadSingleMediaAsset,
  deleteUploadedStorageAsset,
  extractStoragePathFromUrl,
} from './postMediaPipeline.js';
import videoConfig from '../../shared/videoConfig.cjs';

const {
  validateSparkDuration,
  validateSparkFileSize,
  validateSparkMimeOrExtension,
} = videoConfig;

const MAX_VIDEOS = MEDIA_LIMITS.maxVideos;

function readVideoDuration(file) {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    let settled = false;
    const done = (dur) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(objectUrl);
      resolve(Number.isFinite(dur) ? dur : 0);
    };
    const timer = setTimeout(() => done(0), 6000);
    video.onloadedmetadata = () => done(video.duration || 0);
    video.onerror = () => done(0);
    video.src = objectUrl;
  });
}

// ── Sortable Thumbnail Item ──────────────────────────────────────────────────
const SortableThumbnail = React.memo(
  ({ media, index, isSelected, onSelect, onRemove, onEdit, isDark }) => {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
      id: media.id,
    });

    const style = {
      transform: CSS.Transform.toString(transform),
      transition,
      zIndex: isDragging ? 50 : undefined,
    };

    const isUploading = typeof media.progress === 'number' && media.progress > 0 && media.progress < 100 && !media.error;
    const isError = !!media.error;

    return (
      <div
        ref={setNodeRef}
        style={style}
        className={`relative flex-shrink-0 w-24 h-20 rounded-2xl overflow-hidden transition-all group border ${
          isSelected
            ? 'border-arvdoul-indigo dark:border-[var(--arv-brand-electric)] ring-2 ring-arvdoul-purple'
            : isDark
            ? 'border-white/[0.1] hover:border-white/25'
            : 'border-arv-line hover:border-arv-line'
        } ${isDark ? 'bg-arv-surface-raised' : 'bg-[var(--arv-bg-dark)]'}`}
      >
        <button
          type="button"
          onClick={() => onSelect(media.id)}
          aria-pressed={isSelected}
          aria-label={`Select video ${index + 1}${media.name ? `: ${media.name}` : ''}`}
          className="w-full h-full block focus-visible:ring-2 focus-visible:ring-arvdoul-purple focus:outline-none"
        >
          {media.thumbnailUrl || media.thumbnail ? (
            <LazyImage
              src={media.thumbnailUrl || media.thumbnail}
              alt={media.name || `Video ${index + 1}`}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-arv-ink-muted">
              <Video className="w-7 h-7" />
            </div>
          )}
        </button>

        {isUploading && (
          <div className="absolute inset-0 bg-black/65 flex flex-col items-center justify-center pointer-events-none">
            <svg className="w-9 h-9 -rotate-90" aria-hidden="true">
              <circle
                cx="18"
                cy="18"
                r="14"
                fill="none"
                stroke="rgba(255,255,255,0.28)"
                strokeWidth="3"
              />
              <circle
                cx="18"
                cy="18"
                r="14"
                fill="none"
                stroke={tokens.color.brand.violet}
                strokeWidth="3"
                strokeLinecap="round"
                style={{
                  strokeDasharray: 88,
                  strokeDashoffset: 88 - (88 * media.progress) / 100,
                  transition: 'stroke-dashoffset 0.25s ease',
                }}
              />
            </svg>
            <span className="text-onmedia text-[10px] font-semibold mt-0.5 tabular-nums">
              {Math.round(media.progress)}%
            </span>
          </div>
        )}

        {isError && (
          <div className="absolute inset-0 bg-[color-mix(in_srgb,var(--arv-error)_80%,transparent)] flex items-center justify-center pointer-events-none">
            <AlertCircle className="w-6 h-6 text-onmedia" />
          </div>
        )}

        <span className="absolute top-1.5 left-1.5 bg-black/75 text-onmedia text-[10px] font-bold w-5 h-5 rounded-full flex items-center justify-center border border-white/15 tabular-nums pointer-events-none">
          {index + 1}
        </span>

        {media.duration > 0 && (
          <span className="absolute bottom-1.5 left-1.5 bg-black/75 text-onmedia text-[10px] px-1.5 py-0.5 rounded-md tabular-nums pointer-events-none">
            {Math.floor(media.duration / 60)}:{String(Math.floor(media.duration % 60)).padStart(2, '0')}
          </span>
        )}

        <div className="absolute top-1 right-1 flex gap-1">
          <button
            type="button"
            onClick={() => onEdit(media)}
            className="relative w-7 h-7 bg-black/70 hover:bg-arvdoul-indigo rounded-full text-onmedia flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple after:content-[''] after:absolute after:-inset-2"
            aria-label="Edit video"
          >
            <Edit3 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onRemove(media.id)}
            className="relative w-7 h-7 bg-black/70 hover:bg-[var(--arv-error)] rounded-full text-onmedia flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple after:content-[''] after:absolute after:-inset-2"
            aria-label="Remove video"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Reorder video ${index + 1}`}
          className="absolute bottom-1 right-1 w-6 h-6 bg-black/55 text-onmedia rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-grab active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple after:content-[''] after:absolute after:-inset-2"
        >
          <GripVertical className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }
);

// ── Filmstrip ────────────────────────────────────────────────────────────────
const Filmstrip = React.memo(({ items, selectedId, onSelect, onRemove, onEdit, onReorder, onAddVideo, isDark }) => {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));

  const handleDragEnd = useCallback(
    (event) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      const oldIdx = items.findIndex((m) => m.id === active.id);
      const newIdx = items.findIndex((m) => m.id === over.id);
      if (oldIdx !== -1 && newIdx !== -1) onReorder(oldIdx, newIdx);
    },
    [items, onReorder]
  );

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <SortableContext items={items.map((m) => m.id)} strategy={horizontalListSortingStrategy}>
        <div className="flex gap-2.5 overflow-x-auto pb-1.5 scrollbar-thin">
          {items.map((media, idx) => (
            <SortableThumbnail
              key={media.id}
              media={media}
              index={idx}
              isSelected={media.id === selectedId}
              onSelect={onSelect}
              onRemove={onRemove}
              onEdit={onEdit}
              isDark={isDark}
            />
          ))}
          {items.length < MAX_VIDEOS && (
            <button
              type="button"
              onClick={onAddVideo}
              className={`flex-shrink-0 w-24 h-20 rounded-2xl border-2 border-dashed flex flex-col items-center justify-center gap-1 transition-colors focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                isDark
                  ? 'border-white/[0.15] hover:border-[var(--arv-brand-electric)] bg-[color-mix(in_srgb,var(--arv-surface-raised)_45%,transparent)] text-arv-ink-muted'
                  : 'border-arv-line hover:border-arvdoul-indigo bg-arv-canvas-elevated text-arv-ink-secondary'
              }`}
              aria-label="Add video"
            >
              <Plus className="w-5 h-5 text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]" />
              <span className="text-[11px] font-medium">Add</span>
            </button>
          )}
        </div>
      </SortableContext>
    </DndContext>
  );
});

// ── Empty State ──────────────────────────────────────────────────────────────
const EmptyState = React.memo(({ onUpload }) => (
  <div className="flex flex-col items-center justify-center py-14 px-4 gap-5 text-center">
    <div
      className="w-20 h-20 rounded-3xl flex items-center justify-center border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.1]"
      style={{ background: brandRgba(0.12) }}
    >
      <Video className="w-9 h-9 text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]" />
    </div>
    <div className="space-y-1">
      <h3 className="text-lg font-bold text-arv-ink dark:text-arv-ink">Add your video</h3>
      <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary max-w-xs">
        Drag and drop a clip here or browse from your device.
      </p>
    </div>
    <button
      type="button"
      onClick={onUpload}
      className="min-h-[44px] px-7 py-2.5 rounded-2xl text-onmedia font-semibold text-sm flex items-center gap-2 shadow-lg hover:opacity-95 active:scale-[0.99] transition-all focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
      style={{ background: BRAND_GRADIENT }}
    >
      <Upload className="w-4 h-4" />
      <span>Browse Video</span>
    </button>
    <p className="text-[11px] text-arv-ink-secondary dark:text-arv-ink-secondary">
      MP4, MOV, WebM · Up to {MEDIA_LIMITS.maxFileSizeMB}MB · Max {MAX_VIDEOS} video
    </p>
  </div>
));

// ── Caption Composer (TipTap) ────────────────────────────────────────────────
const CaptionComposer = React.memo(({ value, onChange, maxLength, isDark, searchUsers }) => {
  const mentionSuggestion = useMemo(
    () => (typeof searchUsers === 'function' ? createMentionSuggestion(searchUsers) : null),
    [searchUsers]
  );
  const hashtagSuggestion = useMemo(() => createHashtagSuggestion(), []);

  const extensions = useMemo(
    () => [
      StarterKit.configure({ heading: false, link: false }),
      Placeholder.configure({
        placeholder: "What's happening in this video? Type @ to mention or # for hashtags...",
        emptyEditorClass: 'is-editor-empty',
      }),
      LinkExtension.configure({
        openOnClick: true,
        HTMLAttributes: {
          class: 'text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] underline hover:opacity-80',
          rel: 'noopener noreferrer',
          target: '_blank',
        },
      }),
      ...(mentionSuggestion
        ? [
            UserMention.configure({
              HTMLAttributes: { class: 'text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] font-semibold' },
              suggestion: mentionSuggestion,
              renderLabel({ node }) {
                return `@${node.attrs.label ?? node.attrs.id}`;
              },
              renderText({ node }) {
                return `@${node.attrs.label ?? node.attrs.id}`;
              },
            }),
          ]
        : []),
      HashtagMention.configure({
        char: '#',
        HTMLAttributes: { class: 'text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] font-semibold' },
        suggestion: hashtagSuggestion,
        renderLabel({ node }) {
          return `#${node.attrs.label ?? node.attrs.id}`;
        },
        renderText({ node }) {
          return `#${node.attrs.label ?? node.attrs.id}`;
        },
      }),
      CharacterCount.configure({ limit: maxLength }),
    ],
    [mentionSuggestion, hashtagSuggestion, maxLength]
  );

  const editor = useEditor({
    extensions,
    content: value || '',
    onUpdate: (ctx) => {
      onChange(ctx.editor.getJSON(), ctx.editor.getText());
    },
    editorProps: {
      attributes: {
        class: `prose dark:prose-invert max-w-none focus:outline-none min-h-[72px] text-sm ${
          isDark ? 'text-arv-ink-muted' : 'text-arv-ink'
        }`,
        'aria-label': 'Video caption',
      },
    },
  });

  useEffect(() => {
    if (!editor) return;
    if (typeof value === 'object' && value !== null) {
      if (JSON.stringify(editor.getJSON()) !== JSON.stringify(value)) {
        editor.commands.setContent(value, false);
      }
    } else if (typeof value === 'string' && value !== editor.getText()) {
      editor.commands.setContent(value, false);
    }
  }, [editor, value]);

  const charCount = editor?.storage.characterCount.characters?.() ?? 0;

  return (
    <div
      className={`rounded-2xl border p-3.5 focus-within:ring-2 focus-within:ring-arvdoul-purple transition-shadow ${SURFACE_WELL_CLASS}`}
    >
      <EditorContent editor={editor} />
      <div className="flex items-center justify-between pt-2 mt-1.5 border-t border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)] dark:border-white/[0.08] text-xs text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums">
        <span>
          {charCount} / {maxLength}
        </span>
        <span>{Math.round((charCount / maxLength) * 100)}%</span>
      </div>
    </div>
  );
});

// ── MAIN COMPONENT ───────────────────────────────────────────────────────────
export default function CreateVideo() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { state, dispatch } = useCreatePostState();
  const { saveDraft, isDark, isOffline, services, searchUsers, autoSaveStatus, lastSavedAt } =
    useCreatePostServices();
  const fileInputRef = useRef(null);

  const mediaItems = useMemo(() => state?.mediaItems ?? [], [state?.mediaItems]);
  const [selectedId, setSelectedId] = useState(null);

  const createdBlobUrlsRef = useRef(new Set());
  const uploadControllersRef = useRef(new Map());
  const sessionUploadedPathsRef = useRef(new Set());
  const thumbInFlightRef = useRef(new Set());

  const resolveLiveUid = useCallback(() => {
    try {
      const authService = getAuthService();
      const live = authService?.getCurrentUser?.() || authService?.auth?.currentUser || null;
      return live?.uid || user?.uid || null;
    } catch {
      return user?.uid || null;
    }
  }, [user?.uid]);

  // Keep READY state aligned
  useEffect(() => {
    const ready = mediaItems.length > 0 || (state.content || '').trim().length > 0;
    dispatch({ type: 'SET_CONTENT_READY', payload: ready });
  }, [mediaItems.length, state.content, dispatch]);

  // Extract metadata thumbnail for newly added videos without duplicating blobs
  useEffect(() => {
    let cancelled = false;
    const generateThumbs = async () => {
      for (const media of mediaItems) {
        if (
          media.file &&
          !media.thumbnailUrl &&
          !media.thumbnail &&
          media.type === 'video' &&
          !thumbInFlightRef.current.has(media.id)
        ) {
          thumbInFlightRef.current.add(media.id);
          try {
            const [thumbBlob, duration] = await Promise.all([
              generateVideoThumbnailBlob(media.file),
              media.duration ? Promise.resolve(media.duration) : readVideoDuration(media.file),
            ]);
            if (cancelled) return;
            const thumbUrl = thumbBlob ? URL.createObjectURL(thumbBlob) : null;
            if (thumbUrl) createdBlobUrlsRef.current.add(thumbUrl);
            const thumbFile = thumbBlob
              ? new File([thumbBlob], `spark_thumb_${media.id}.jpg`, { type: 'image/jpeg' })
              : null;
            dispatch({
              type: 'UPDATE_MEDIA_ITEM',
              payload: {
                id: media.id,
                updates: {
                  thumbnailUrl: thumbUrl || media.thumbnailUrl || null,
                  thumbnailFile: thumbFile || media.thumbnailFile || null,
                  duration: duration || media.duration || 0,
                },
              },
            });
          } catch (err) {
            __log.warn('[CreateVideo] Thumbnail extraction failed:', err?.message);
          } finally {
            thumbInFlightRef.current.delete(media.id);
          }
        }
      }
    };
    generateThumbs();
    return () => {
      cancelled = true;
    };
  }, [mediaItems, dispatch]);

  // Keep selectedId synchronized
  useEffect(() => {
    if (mediaItems.length > 0 && (!selectedId || !mediaItems.some((m) => m.id === selectedId))) {
      setSelectedId(mediaItems[0].id);
    } else if (mediaItems.length === 0 && selectedId !== null) {
      setSelectedId(null);
    }
  }, [mediaItems, selectedId]);

  const handleFiles = useCallback(
    async (files) => {
      const remaining = MAX_VIDEOS - mediaItems.length;
      if (remaining <= 0) {
        toast.error(`Maximum ${MAX_VIDEOS} video per post`);
        return;
      }

      const uploaderUid = resolveLiveUid();
      if (!uploaderUid) {
        toast.error('You must be signed in to upload videos');
        return;
      }

      const newItems = [];
      const fileArray = Array.from(files || []).slice(0, remaining);

      for (const file of fileArray) {
        const typeCheck = validateSparkMimeOrExtension(file.type, file.name);
        if (!typeCheck.valid) {
          toast.error(typeCheck.reason);
          continue;
        }
        const sizeCheck = validateSparkFileSize(file.size);
        if (!sizeCheck.valid) {
          toast.error(`${file.name}: ${sizeCheck.reason}`);
          continue;
        }
        const preview = URL.createObjectURL(file);
        createdBlobUrlsRef.current.add(preview);
        const duration = await readVideoDuration(file);
        if (duration > 0) {
          const durCheck = validateSparkDuration(duration);
          if (!durCheck.valid) {
            URL.revokeObjectURL(preview);
            createdBlobUrlsRef.current.delete(preview);
            toast.error(durCheck.reason);
            continue;
          }
        }
        const scheduledMode = Boolean(state?.scheduledTime);
        newItems.push({
          id: uuidv4(),
          file,
          preview,
          thumbnailUrl: null,
          thumbnailFile: null,
          duration,
          type: 'video',
          name: file.name,
          size: file.size,
          progress: scheduledMode ? 0 : 100,
          error: null,
        });
      }

      if (newItems.length === 0) return;
      dispatch({ type: 'ADD_MEDIA_ITEMS', payload: newItems });
      dispatch({
        type: 'SET_TYPE_DATA',
        payload: {
          video: {
            duration: newItems[0].duration || 0,
            subType: state?.typeData?.video?.subType || 'spark',
            allowDownload: state?.typeData?.video?.allowDownload ?? true,
            duetEnabled: state?.typeData?.video?.duetEnabled ?? true,
            stitchEnabled: state?.typeData?.video?.stitchEnabled ?? true,
          },
        },
      });
      if (!selectedId) setSelectedId(newItems[0].id);

      // Scheduled/legacy uploads stage into owner-scoped Storage; live Sparks
      // stream directly to Mux on publish (no duplicate Storage copy).
      if (state?.scheduledTime) {
        for (const item of newItems) {
          const controller = new AbortController();
          uploadControllersRef.current.set(item.id, controller);
          try {
            const res = await uploadSingleMediaAsset({
              file: item.file,
              folder: 'videos',
              uid: uploaderUid,
              signal: controller.signal,
              maxSize: MAX_FILE_SIZE_BYTES,
              visibility: state?.visibility || 'public',
              storageService: services?.storage,
              onProgress: (percent) => {
                dispatch({
                  type: 'UPDATE_MEDIA_PROGRESS',
                  payload: { id: item.id, updates: { progress: percent } },
                });
              },
            });
            if (res.storagePath) {
              sessionUploadedPathsRef.current.add(res.storagePath);
            }
            dispatch({
              type: 'UPDATE_MEDIA_ITEM',
              payload: {
                id: item.id,
                updates: {
                  url: res.downloadURL,
                  storagePath: res.storagePath,
                  progress: 100,
                  error: null,
                },
              },
            });
          } catch (err) {
            if (err?.name === 'AbortError' || controller.signal.aborted) continue;
            toast.error(`Failed to upload ${item.name}`);
            dispatch({
              type: 'UPDATE_MEDIA_PROGRESS',
              payload: { id: item.id, updates: { error: err?.message || 'Upload failed' } },
            });
          } finally {
            uploadControllersRef.current.delete(item.id);
          }
        }
      }
    },
    [mediaItems.length, resolveLiveUid, dispatch, selectedId, services?.storage, state?.scheduledTime, state?.visibility, state?.typeData?.video]
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop: handleFiles,
    accept: { 'video/*': ['.mp4', '.mov', '.webm', '.avi', '.mkv'] },
    multiple: false,
    noClick: true,
    noKeyboard: true,
    maxFiles: MAX_VIDEOS,
    disabled: mediaItems.length >= MAX_VIDEOS,
  });

  const handleFileInputChange = useCallback(
    (e) => {
      handleFiles(e.target.files);
      e.target.value = '';
    },
    [handleFiles]
  );

  const removeMedia = useCallback(
    (id) => {
      const idx = mediaItems.findIndex((m) => m.id === id);
      if (idx === -1) return;
      const media = mediaItems[idx];

      const controller = uploadControllersRef.current.get(id);
      if (controller) {
        controller.abort();
        uploadControllersRef.current.delete(id);
      }

      if (media?.preview && media.preview.startsWith('blob:')) {
        URL.revokeObjectURL(media.preview);
        createdBlobUrlsRef.current.delete(media.preview);
      }
      if (media?.thumbnailUrl && media.thumbnailUrl.startsWith('blob:')) {
        URL.revokeObjectURL(media.thumbnailUrl);
        createdBlobUrlsRef.current.delete(media.thumbnailUrl);
      }

      const pathCandidate = media?.storagePath || extractStoragePathFromUrl(media?.url);
      if (pathCandidate && sessionUploadedPathsRef.current.has(pathCandidate)) {
        sessionUploadedPathsRef.current.delete(pathCandidate);
        deleteUploadedStorageAsset(services?.storage, pathCandidate);
      }

      dispatch({ type: 'REMOVE_MEDIA_ITEM', payload: idx });
      if (id === selectedId) {
        const remainingItems = mediaItems.filter((m) => m.id !== id);
        setSelectedId(remainingItems[Math.min(idx, remainingItems.length - 1)]?.id || null);
      }
    },
    [mediaItems, services?.storage, dispatch, selectedId]
  );

  const handleReorder = useCallback(
    (from, to) => dispatch({ type: 'REORDER_MEDIA', payload: { from, to } }),
    [dispatch]
  );

  const handleEdit = useCallback(
    async (media) => {
      const savedDraftId = await saveDraft?.({ silent: true });
      const resolvedDraftId = typeof savedDraftId === 'string' ? savedDraftId : state?.draftId || null;
      navigate('/video-editor', {
        state: {
          returnTo: '/create-post',
          draftId: resolvedDraftId,
          mediaId: media?.id || null,
          videoFile: media?.file,
          videoUrl: media?.preview || media?.url,
          title: media?.name || 'Video Clip',
        },
      });
    },
    [navigate, saveDraft, state?.draftId]
  );

  const handleOpenThumbnailDesigner = useCallback(
    async (media) => {
      const savedDraftId = await saveDraft?.({ silent: true });
      const resolvedDraftId = typeof savedDraftId === 'string' ? savedDraftId : state?.draftId || null;
      const thumbUrl = media?.thumbnailUrl || media?.thumbnail || null;
      const isRemoteThumb = typeof thumbUrl === 'string' && !thumbUrl.startsWith('blob:');
      const resolvedThumbSource = isRemoteThumb ? thumbUrl : null;
      navigate('/thumbnail-designer', {
        state: {
          returnTo: '/create-post',
          draftId: resolvedDraftId,
          mediaId: media?.id || null,
          videoThumbnailFile: media?.thumbnailFile || null,
          videoThumbnailSource: resolvedThumbSource,
        },
      });
    },
    [navigate, saveDraft, state?.draftId]
  );

  const handleCaptionChange = useCallback(
    (json, text) => {
      dispatch({ type: 'SET_CONTENT_JSON', payload: json });
      dispatch({ type: 'SET_CONTENT', payload: text });
    },
    [dispatch]
  );

  // Abort active uploads and revoke owned blob URLs on unmount only
  useEffect(() => {
    const controllers = uploadControllersRef.current;
    const blobUrls = createdBlobUrlsRef.current;
    return () => {
      for (const c of controllers.values()) {
        c.abort();
      }
      controllers.clear();
      for (const url of blobUrls) {
        URL.revokeObjectURL(url);
      }
      blobUrls.clear();
    };
  }, []);

  // Keyboard delete shortcut guarded against typing in inputs/editor
  useEffect(() => {
    const handler = (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) {
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId && mediaItems.length > 0) {
        e.preventDefault();
        removeMedia(selectedId);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [selectedId, mediaItems.length, removeMedia]);

  const hasMedia = mediaItems.length > 0;
  const activeMedia = selectedId ? mediaItems.find((m) => m.id === selectedId) : mediaItems[0];

  return (
    <div className="max-w-3xl mx-auto w-full py-4 space-y-4">
      {/* Studio Subheader */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold tracking-tight text-arv-ink dark:text-arv-ink">
            Video Studio
          </h2>
          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums">
            {hasMedia ? `${mediaItems.length} / ${MAX_VIDEOS} clip ready` : `Upload up to ${MEDIA_LIMITS.maxFileSizeMB}MB video`}
          </p>
        </div>

        <button
          type="button"
          onClick={saveDraft}
          disabled={autoSaveStatus === 'saving'}
          className="min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold text-onmedia transition-opacity hover:opacity-95 flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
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

      {isOffline && (
        <div className="rounded-xl px-3.5 py-2.5 border border-[color-mix(in_srgb,var(--arv-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-[var(--arv-warning)] dark:text-[var(--arv-warning)] text-xs flex items-center gap-2">
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>You are offline. Video uploads require an active internet connection.</span>
        </div>
      )}

      {/* Drop Zone / Video Surface */}
      <div
        {...getRootProps()}
        className={`${SURFACE_GLASS_CLASS} p-4 sm:p-5 space-y-4 ${
          isDragActive ? 'ring-2 ring-arvdoul-purple' : ''
        }`}
      >
        <input aria-label="Drop video file" {...getInputProps()} />
        {!hasMedia ? (
          <EmptyState onUpload={() => fileInputRef.current?.click()} />
        ) : (
          <>
            <div className="relative w-full aspect-video rounded-2xl overflow-hidden bg-arv-surface-inset border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08]">
              {activeMedia && (
                <video
                  src={activeMedia.preview || activeMedia.url}
                  controls
                  className="w-full h-full object-contain dark:[color-scheme:dark]"
                  poster={activeMedia.thumbnailUrl || activeMedia.thumbnail || undefined}
                />
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => handleEdit(activeMedia)}
                className="min-h-[44px] px-3.5 py-2 text-xs font-semibold rounded-xl border border-arv-line dark:border-white/[0.1] bg-white dark:bg-arv-surface-raised text-arv-ink dark:text-arv-ink hover:bg-white dark:hover:bg-arv-surface-raised transition-colors flex items-center gap-1.5 focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <Scissors className="w-3.5 h-3.5 text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)]" />
                <span>Open in Studio Editor</span>
              </button>
              <button
                type="button"
                onClick={() => handleOpenThumbnailDesigner(activeMedia)}
                className="min-h-[44px] px-3.5 py-2 text-xs font-semibold rounded-xl border border-arv-line dark:border-white/[0.1] bg-white dark:bg-arv-surface-raised text-arv-ink dark:text-arv-ink hover:bg-white dark:hover:bg-arv-surface-raised transition-colors flex items-center gap-1.5 focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
              >
                <Palette className="w-3.5 h-3.5 text-arvdoul-blue dark:text-[var(--arv-brand-soft-violet)]" />
                <span>Design Thumbnail</span>
              </button>
            </div>

            <Filmstrip
              items={mediaItems}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onRemove={removeMedia}
              onEdit={handleEdit}
              onReorder={handleReorder}
              onAddVideo={() => fileInputRef.current?.click()}
              isDark={isDark}
            />

            <CaptionComposer
              value={state.contentJSON || state.content || ''}
              onChange={handleCaptionChange}
              maxLength={MAX_CAPTION_LENGTH}
              isDark={isDark}
              searchUsers={searchUsers}
            />

            {activeMedia && (
              <div className={`rounded-2xl border p-3.5 space-y-2 ${SURFACE_WELL_CLASS}`}>
                <label
                  htmlFor="video-alt-text"
                  className="text-xs font-semibold text-arv-ink dark:text-arv-ink"
                >
                  Video description (alt text)
                </label>
                <textarea
                  id="video-alt-text"
                  value={activeMedia.alt || ''}
                  maxLength={MAX_ALT_TEXT_LENGTH}
                  onChange={(e) =>
                    dispatch({
                      type: 'UPDATE_MEDIA_ITEM',
                      payload: {
                        id: activeMedia.id,
                        updates: { alt: e.target.value.slice(0, MAX_ALT_TEXT_LENGTH) },
                      },
                    })
                  }
                  aria-describedby="video-alt-text-help"
                  placeholder="Describe what happens in this clip for people who cannot see it."
                  rows={2}
                  className="w-full resize-none rounded-xl border border-arv-line dark:border-white/15 bg-white dark:bg-arv-surface-raised px-3 py-2.5 text-sm text-arv-ink dark:text-arv-ink placeholder:text-arv-ink-muted focus:outline-none focus:ring-2 focus:ring-arvdoul-purple"
                />
                <div className="flex items-start justify-between gap-3">
                  <p id="video-alt-text-help" className="text-[11px] text-arv-ink-muted">
                    Alt text is stored with the video and read by assistive technology.
                  </p>
                  <span className="text-[11px] tabular-nums text-arv-ink-muted shrink-0">
                    {(activeMedia.alt || '').length}/{MAX_ALT_TEXT_LENGTH}
                  </span>
                </div>
              </div>
            )}

            {/* Spark Format & Remix Controls */}
            <div
              className={`rounded-2xl border p-3.5 space-y-3 ${SURFACE_WELL_CLASS}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-arv-ink dark:text-arv-ink">
                  Spark Format
                </span>
                <div className="inline-flex rounded-xl p-0.5 bg-arv-surface-inset dark:bg-arv-surface-raised border border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)] dark:border-white/[0.08]">
                  {[
                    { id: 'spark', label: 'Spark' },
                    { id: 'video', label: 'Long Video' },
                  ].map((fmt) => {
                    const rawFmt = state?.typeData?.video?.subType;
                    const currentFmt = rawFmt === 'reel' ? 'spark' : (rawFmt || 'spark');
                    const activeFmt = currentFmt === fmt.id;
                    return (
                      <button
                        key={fmt.id}
                        type="button"
                        aria-pressed={activeFmt}
                        onClick={() =>
                          dispatch({
                            type: 'SET_TYPE_DATA',
                            payload: { video: { subType: fmt.id } },
                          })
                        }
                        className={`min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple ${
                          activeFmt
                            ? 'text-onmedia shadow-sm'
                            : 'text-arv-ink-secondary dark:text-arv-ink hover:text-arv-ink dark:hover:text-arv-ink-muted'
                        }`}
                        style={activeFmt ? { background: BRAND_GRADIENT } : undefined}
                      >
                        {fmt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap gap-2 pt-1 border-t border-[color-mix(in_srgb,var(--arv-border-subtle)_60%,transparent)] dark:border-white/[0.08]">
                {[
                  { key: 'allowDownload', label: 'Allow downloads' },
                  { key: 'duetEnabled', label: 'Allow Duet' },
                  { key: 'stitchEnabled', label: 'Allow Stitch' },
                ].map((opt) => {
                  const checked = state?.typeData?.video?.[opt.key] ?? true;
                  return (
                    <label
                      key={opt.key}
                      className="inline-flex min-h-[44px] items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium cursor-pointer border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08] bg-white dark:bg-arv-surface-raised text-arv-ink dark:text-arv-ink focus-within:ring-2 focus-within:ring-arvdoul-purple"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          dispatch({
                            type: 'SET_TYPE_DATA',
                            payload: { video: { [opt.key]: e.target.checked } },
                          })
                        }
                        className="rounded border-arv-line dark:border-white/20 accent-arvdoul-indigo dark:accent-[var(--arv-brand-electric)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                      />
                      <span>{opt.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          </>
        )}

        <div
          aria-live="polite"
          className="flex items-center justify-end gap-1.5 text-xs text-arv-ink-secondary dark:text-arv-ink-secondary tabular-nums"
        >
          {autoSaveStatus === 'saving' && (
            <>
              <LoadingSpinner size="xs" />
              <span>Saving draft...</span>
            </>
          )}
          {autoSaveStatus === 'saved' && lastSavedAt && (
            <>
              <CheckCircle2 className="w-3.5 h-3.5 text-[var(--arv-success)]" />
              <span>
                Saved {new Date(lastSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            </>
          )}
        </div>
      </div>

      <input
        ref={fileInputRef}
        id="video-studio-file-input"
        type="file"
        accept="video/*"
        className="hidden"
        onChange={handleFileInputChange}
      />
    </div>
  );
}
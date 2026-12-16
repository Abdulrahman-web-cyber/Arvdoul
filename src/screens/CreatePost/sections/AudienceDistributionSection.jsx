// src/screens/CreatePost/sections/AudienceDistributionSection.jsx
import { logger as __log } from '../../../utils/Logger.js';
import { useState, useRef, useEffect } from 'react';
import { X } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext.jsx';
import { useCreatePostServices, useCreatePostState } from '../CreatePostContext.jsx';
import { INPUT_CLASS, SURFACE_GLASS_CLASS, VISIBILITY_OPTIONS } from '../createPostConstants.js';
import { BRAND_GRADIENT } from '../../../design-system/tokens.js';
import { LocationPanel } from '../ComposerPanels.jsx';
import { LazyImage } from '../../../components/Shared/LazyImage.jsx';
import { normalizeHandle } from '../../../utils/entityParser.js';

const CATEGORIES = [
  'general',
  'tech',
  'creator_economy',
  'music',
  'film_video',
  'business',
  'education',
  'lifestyle',
  'sports',
  'news',
];

export default function AudienceDistributionSection() {
  const { user } = useAuth();
  const { state, dispatch } = useCreatePostState();
  const services = useCreatePostServices();
  const searchUsers = services?.searchUsers;
  const [mentionInput, setMentionInput] = useState('');
  const [mentionSuggestions, setMentionSuggestions] = useState([]);
  const [searchingMentions, setSearchingMentions] = useState(false);
  const searchTimerRef = useRef(null);
  const searchSeqRef = useRef(0);
  const dist = state.distributionSettings || {};

  useEffect(() => {
    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, []);

  const toggleDist = (key) => {
    dispatch({
      type: 'SET_DISTRIBUTION_SETTINGS',
      payload: { [key]: dist[key] === false ? true : !dist[key] },
    });
  };

  const addMentionHandle = (rawHandle) => {
    const clean = normalizeHandle(rawHandle);
    if (!clean) return;
    const current = Array.isArray(dist.mentions) ? dist.mentions : [];
    if (!current.includes(clean)) {
      dispatch({
        type: 'SET_DISTRIBUTION_SETTINGS',
        payload: { mentions: [...current, clean].slice(0, 20) },
      });
    }
    setMentionInput('');
    setMentionSuggestions([]);
  };

  const addMention = () => addMentionHandle(mentionInput);

  const handleMentionInputChange = (val) => {
    setMentionInput(val);
    const cleaned = val.trim().replace(/^@+/, '');
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    if (!cleaned || cleaned.length < 2 || typeof searchUsers !== 'function') {
      setMentionSuggestions([]);
      setSearchingMentions(false);
      return;
    }
    const seq = ++searchSeqRef.current;
    setSearchingMentions(true);
    searchTimerRef.current = setTimeout(async () => {
      try {
        const users = await searchUsers(cleaned);
        if (searchSeqRef.current !== seq) return;
        const current = Array.isArray(dist.mentions) ? dist.mentions : [];
        const filtered = (Array.isArray(users) ? users : []).filter((u) => {
          const handle = normalizeHandle(u?.username || '');
          return Boolean(handle) && u?.uid !== user?.uid && !current.includes(handle);
        });
        setMentionSuggestions(filtered.slice(0, 6));
      } catch (err) {
        if (searchSeqRef.current === seq) {
          __log.warn('[AudienceDistributionSection] Mention search failed:', err?.message);
          setMentionSuggestions([]);
        }
      } finally {
        if (searchSeqRef.current === seq) setSearchingMentions(false);
      }
    }, 220);
  };

  const removeMention = (m) => {
    const current = Array.isArray(dist.mentions) ? dist.mentions : [];
    dispatch({
      type: 'SET_DISTRIBUTION_SETTINGS',
      payload: { mentions: current.filter((x) => x !== m) },
    });
  };

  return (
    <section
      id="composer-section-audience"
      aria-labelledby="heading-audience"
      className={`${SURFACE_GLASS_CLASS} p-4 sm:p-5 space-y-4`}
    >
      <div className="flex items-center gap-2.5">
        <span className="w-8 h-8 rounded-xl bg-arvdoul-indigo/10 dark:bg-[#818CF8]/14 text-arvdoul-indigo dark:text-[#A5B4FC] flex items-center justify-center font-bold text-xs tabular-nums">
          03
        </span>
        <div>
          <h3 id="heading-audience" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Audience &amp; Distribution
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Visibility, feed recommendation eligibility, sharing rights, and location
          </p>
        </div>
      </div>

      <div>
        <span className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-2">
          Who can see this post
        </span>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {VISIBILITY_OPTIONS.map((opt) => {
            const isSelected = state.visibility === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => dispatch({ type: 'SET_VISIBILITY', payload: opt.value })}
                style={isSelected ? { background: BRAND_GRADIENT } : undefined}
                className={`min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold transition-all border ${
                  isSelected
                    ? 'text-white border-transparent shadow-sm'
                    : 'bg-slate-50 dark:bg-[#0F1B44] text-slate-700 dark:text-slate-200 border-slate-200 dark:border-white/[0.08]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {[
          { key: 'allowDiscovery', label: 'Eligible for Explore & For You feeds' },
          { key: 'allowReposts', label: 'Allow reposts & quote posts' },
          { key: 'allowRemixes', label: 'Allow audio/video remixes & stitches' },
          { key: 'allowDownloads', label: 'Allow media downloads' },
        ].map((item) => {
          const checked = dist[item.key] !== false;
          return (
            <label
              key={item.key}
              className="flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-200/80 dark:border-white/[0.08] bg-slate-50/75 dark:bg-[#0F1B44] cursor-pointer"
            >
              <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
                {item.label}
              </span>
              <input
                type="checkbox"
                checked={checked}
                onChange={() => toggleDist(item.key)}
                className="w-4 h-4 accent-arvdoul-indigo dark:accent-[#818CF8] rounded"
              />
            </label>
          );
        })}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label
            htmlFor="dist-category"
            className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5"
          >
            Topic / Category
          </label>
          <select
            id="dist-category"
            value={dist.category || 'general'}
            onChange={(e) =>
              dispatch({ type: 'SET_DISTRIBUTION_SETTINGS', payload: { category: e.target.value } })
            }
            className={INPUT_CLASS}
          >
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c.replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase())}
              </option>
            ))}
          </select>
        </div>

        <div className="relative">
          <label
            htmlFor="dist-mention-input"
            className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5"
          >
            Tag / Mention People
          </label>
          <div className="flex gap-2">
            <input
              id="dist-mention-input"
              type="text"
              value={mentionInput}
              onChange={(e) => handleMentionInputChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (mentionSuggestions.length > 0) {
                    addMentionHandle(mentionSuggestions[0].username);
                  } else {
                    addMention();
                  }
                }
              }}
              placeholder="Search @username or handle"
              className={INPUT_CLASS}
            />
            <button
              type="button"
              onClick={addMention}
              className="min-h-[44px] px-3.5 rounded-xl border border-slate-200 dark:border-white/15 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#132252]"
            >
              Add
            </button>
          </div>
          {(searchingMentions || mentionSuggestions.length > 0) && (
            <div className="mt-1.5 rounded-xl border border-slate-200 dark:border-white/[0.09] bg-white dark:bg-[#0D1638] shadow-lg overflow-hidden z-20">
              {searchingMentions && mentionSuggestions.length === 0 ? (
                <div className="px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
                  Searching creators...
                </div>
              ) : (
                mentionSuggestions.map((candidate) => (
                  <button
                    key={candidate.uid || candidate.id || candidate.username}
                    type="button"
                    onClick={() => addMentionHandle(candidate.username)}
                    className="w-full px-3 py-2 flex items-center gap-2.5 text-left hover:bg-slate-50 dark:hover:bg-[#132252] transition-colors"
                  >
                    <LazyImage
                      src={candidate.photoURL || '/assets/default-profile.png'}
                      alt={candidate.displayName || candidate.username}
                      className="w-7 h-7 rounded-full object-cover shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {candidate.displayName || candidate.username}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        @{candidate.username}
                      </p>
                    </div>
                  </button>
                ))
              )}
            </div>
          )}
          {Array.isArray(dist.mentions) && dist.mentions.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-2">
              {dist.mentions.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => removeMention(m)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#0F1B44] text-xs text-slate-700 dark:text-slate-200"
                >
                  <span>@{m}</span>
                  <X className="w-3 h-3" />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <LocationPanel defaultOpen={true} />
    </section>
  );
}

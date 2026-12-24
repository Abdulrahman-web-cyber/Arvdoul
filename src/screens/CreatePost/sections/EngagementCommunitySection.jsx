// src/screens/CreatePost/sections/EngagementCommunitySection.jsx
import { useCreatePostState } from '../CreatePostContext.jsx';
import { COMMENT_MODES, SURFACE_GLASS_CLASS } from '../createPostConstants.js';
import { BRAND_GRADIENT } from '../../../design-system/tokens.js';

export default function EngagementCommunitySection() {
  const { state, dispatch } = useCreatePostState();
  const eng = state.engagementControls || {};

  const setCommentMode = (mode) => {
    dispatch({
      type: 'SET_ENGAGEMENT_CONTROLS',
      payload: {
        commentMode: mode,
        enableComments: mode !== 'off',
      },
    });
  };

  const toggleControl = (key) => {
    dispatch({
      type: 'SET_ENGAGEMENT_CONTROLS',
      payload: { [key]: eng[key] === false ? true : !eng[key] },
    });
  };

  return (
    <section
      id="composer-section-engagement"
      aria-labelledby="heading-engagement"
      className={`${SURFACE_GLASS_CLASS} p-4 sm:p-5 space-y-4`}
    >
      <div className="flex items-center gap-2.5">
        <span className="w-8 h-8 rounded-xl bg-arvdoul-indigo/10 dark:bg-[color-mix(in_srgb,var(--arv-brand-electric)_14%,transparent)] text-arvdoul-indigo dark:text-[var(--arv-brand-soft-violet)] flex items-center justify-center font-bold text-xs tabular-nums">
          04
        </span>
        <div>
          <h3 id="heading-engagement" className="text-sm font-semibold text-arv-ink dark:text-arv-ink">
            Engagement &amp; Community Controls
          </h3>
          <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
            Comment permissions, reactions, virtual gifts, saves, and shares
          </p>
        </div>
      </div>

      <div>
        <span className="block text-xs font-medium text-arv-ink-secondary dark:text-arv-ink mb-2">
          Comment access
        </span>
        <div className="grid grid-cols-3 gap-2">
          {COMMENT_MODES.map((m) => {
            const active = (eng.commentMode || 'everyone') === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setCommentMode(m.id)}
                style={active ? { background: BRAND_GRADIENT } : undefined}
                className={`min-h-[44px] px-2.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                  active
                    ? 'text-onmedia border-transparent shadow-sm'
                    : 'bg-arv-canvas-elevated dark:bg-arv-surface-raised text-arv-ink dark:text-arv-ink border-arv-line dark:border-white/[0.08]'
                }`}
              >
                {m.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {[
          { key: 'enableReactions', label: 'Enable reactions & likes' },
          { key: 'enableGifts', label: 'Allow virtual gifts on post' },
          { key: 'enableSaves', label: 'Allow bookmarking & saves' },
          { key: 'enableShares', label: 'Allow external & DM sharing' },
        ].map((item) => (
          <label
            key={item.key}
            className="flex items-center justify-between gap-3 p-3 rounded-xl border border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] dark:border-white/[0.08] bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_75%,transparent)] dark:bg-arv-surface-raised cursor-pointer"
          >
            <span className="text-xs font-medium text-arv-ink dark:text-arv-ink">
              {item.label}
            </span>
            <input
              type="checkbox"
              checked={eng[item.key] !== false}
              onChange={() => toggleControl(item.key)}
              className="w-4 h-4 accent-arvdoul-indigo dark:accent-[var(--arv-brand-electric)] rounded"
            />
          </label>
        ))}
      </div>
    </section>
  );
}

// src/components/messaging/EmojiDrawer.jsx
// Instant, Arvdoul-DNA emoji drawer (zero lazy bundle delay, obsidian glass / light surface,
// brand-gradient active tabs, search, recents, quick vibe strip, keep-open toggle, and backspace).

import { useMemo, useState, useRef } from 'react';
import {
  Search,
  X,
  Delete,
  Clock,
  Smile,
  Hand,
  Heart,
  PawPrint,
  Utensils,
  Trophy,
  Sparkles,
  Hash,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';

const CATEGORIES = [
  { id: 'recent', label: 'Recent', Icon: Clock },
  { id: 'smileys', label: 'Smileys', Icon: Smile },
  { id: 'gestures', label: 'Gestures', Icon: Hand },
  { id: 'hearts', label: 'Hearts & Vibe', Icon: Heart },
  { id: 'animals', label: 'Animals', Icon: PawPrint },
  { id: 'food', label: 'Food', Icon: Utensils },
  { id: 'activities', label: 'Activities', Icon: Trophy },
  { id: 'objects', label: 'Objects', Icon: Sparkles },
  { id: 'symbols', label: 'Symbols', Icon: Hash },
];

const QUICK_VIBE_ROW = ['❤️', '😂', '🔥', '👍', '🙌', '💜', '✨', '🎉'];

// Curated [emoji, keywords] catalog for instant zero-dependency keyword search.
const EMOJI_CATALOG = {
  smileys: [
    ['😀', 'grin happy smile'], ['😃', 'happy smile joy'], ['😄', 'laugh grin happy'],
    ['😁', 'beam teeth smile'], ['😆', 'laugh xd squint'], ['😅', 'sweat nervous laugh'],
    ['🤣', 'rofl laugh rolling'], ['😂', 'joy tears laugh crying'], ['🙂', 'slight smile ok'],
    ['🙃', 'upside down silly'], ['😉', 'wink flirt'], ['😊', 'blush happy warm'],
    ['😇', 'angel innocent halo'], ['🥰', 'love hearts adore'], ['😍', 'heart eyes love'],
    ['🤩', 'star struck wow excited'], ['😘', 'kiss love'], ['😗', 'kiss'],
    ['😚', 'kiss blush'], ['😋', 'yum delicious tongue'], ['😛', 'tongue playful'],
    ['😜', 'wink tongue crazy'], ['🤪', 'zany goofy'], ['😝', 'squint tongue'],
    ['🤑', 'money rich cash'], ['🤗', 'hug warm'], ['🤭', 'giggle oops'],
    ['🤫', 'shh quiet secret'], ['🤔', 'think hmm'], ['🫡', 'salute respect'],
    ['🤐', 'zipper quiet'], ['🤨', 'raised eyebrow sus'], ['😐', 'neutral meh'],
    ['😑', 'expressionless blank'], ['😶', 'no mouth silent'], ['😏', 'smirk sly'],
    ['😒', 'unamused side eye'], ['🙄', 'eyeroll'], ['😬', 'grimace awkward'],
    ['😌', 'relieved peaceful'], ['😔', 'pensive sad'], ['😪', 'sleepy tired'],
    ['😴', 'sleep zzz'], ['🤤', 'drool yum'], ['😷', 'mask sick'],
    ['🤒', 'fever sick'], ['🤕', 'bandage hurt'], ['🤢', 'nauseated sick'],
    ['🥵', 'hot sweat'], ['🥶', 'cold freeze'], ['😵', 'dizzy'],
    ['🤯', 'mind blown shocked'], ['🤠', 'cowboy'], ['🥳', 'party celebrate birthday'],
    ['😎', 'cool sunglasses'], ['🤓', 'nerd glasses'], ['🧐', 'monocle inspect'],
    ['😕', 'confused'], ['😟', 'worried'], ['😮', 'open mouth wow'],
    ['😲', 'astonished'], ['😳', 'flushed embarrassed'], ['🥺', 'pleading puppy eyes'],
    ['😢', 'cry tear sad'], ['😭', 'sob cry loud'], ['😱', 'scream shock'],
    ['😖', 'confounded'], ['😣', 'persevere'], ['😞', 'disappointed'],
    ['😤', 'triumph huff'], ['😡', 'angry mad'], ['🤬', 'swear mad'],
    ['😈', 'devil smirk'], ['💀', 'skull dead funny'], ['👻', 'ghost boo'],
    ['🤡', 'clown'], ['🫠', 'melting'], ['🥹', 'holding back tears touched'],
  ],
  gestures: [
    ['👍', 'thumbs up yes good ok'], ['👎', 'thumbs down no bad'], ['👌', 'ok perfect'],
    ['🤌', 'pinched italian chef kiss'], ['✌️', 'peace victory two'], ['🤞', 'crossed fingers luck'],
    ['🤟', 'love you rock'], ['🤘', 'rock metal'], ['🤙', 'call me shaka'],
    ['👈', 'left point'], ['👉', 'right point'], ['👆', 'up point'],
    ['👇', 'down point'], ['☝️', 'one up'], ['👋', 'wave hello bye'],
    ['🤚', 'raised back hand'], ['🖐️', 'hand five stop'], ['✋', 'stop high five'],
    ['👏', 'clap applause bravo'], ['🙌', 'raised hands praise yay'], ['🫶', 'heart hands love'],
    ['👐', 'open hands'], ['🤲', 'palms together'], ['🤝', 'handshake deal agree'],
    ['🙏', 'pray please thanks'], ['✍️', 'write'], ['💅', 'nails slay'],
    ['💪', 'muscle strong flex gym'], ['🦾', 'bionic strong'], ['🦵', 'leg'],
    ['👀', 'eyes look watch'], ['👁️', 'eye'], ['🧠', 'brain smart'],
    ['🗣️', 'speak talk shout'], ['👤', 'person'], ['🫂', 'hug people'],
    ['🕺', 'dance man'], ['💃', 'dance woman'], ['🚶', 'walk'],
    ['🏃', 'run fast'], ['🧘', 'meditate yoga calm'],
  ],
  hearts: [
    ['❤️', 'red heart love'], ['🧡', 'orange heart'], ['💛', 'yellow heart'],
    ['💚', 'green heart'], ['💙', 'blue heart'], ['💜', 'purple heart arvdoul'],
    ['🖤', 'black heart'], ['🤍', 'white heart'], ['🤎', 'brown heart'],
    ['🩷', 'pink heart'], ['🩵', 'light blue heart'], ['❤️‍🔥', 'fire heart passion'],
    ['💔', 'broken heart sad'], ['❣️', 'heart exclamation'], ['💕', 'two hearts love'],
    ['💞', 'revolving hearts'], ['💓', 'heartbeat'], ['💗', 'growing heart'],
    ['💖', 'sparkle heart'], ['💘', 'arrow cupid heart'], ['💝', 'gift ribbon heart'],
    ['💟', 'heart decor'], ['🔥', 'fire lit hot'], ['✨', 'sparkles magic shine'],
    ['🌟', 'glowing star'], ['⭐', 'star'], ['💫', 'dizzy star vibe'],
    ['⚡', 'lightning fast energy'], ['💥', 'boom explosion'], ['💯', 'hundred perfect 100'],
    ['🎉', 'party confetti celebrate'], ['🎊', 'confetti ball'], ['🎈', 'balloon birthday'],
    ['👑', 'crown royal king queen'], ['💎', 'diamond gem luxury'], ['🦋', 'butterfly vibe'],
    ['🌈', 'rainbow'], ['🌙', 'moon night'], ['☀️', 'sun bright morning'],
    ['🌹', 'rose flower love'], ['🌸', 'cherry blossom'], ['💐', 'bouquet flowers'],
  ],
  animals: [
    ['🐶', 'dog puppy pet'], ['🐱', 'cat kitty pet'], ['🐭', 'mouse'],
    ['🐹', 'hamster'], ['🐰', 'rabbit bunny'], ['🦊', 'fox'],
    ['🐻', 'bear'], ['🐼', 'panda'], ['🐨', 'koala'],
    ['🐯', 'tiger'], ['🦁', 'lion king'], ['🐮', 'cow'],
    ['🐷', 'pig'], ['🐸', 'frog'], ['🐵', 'monkey'],
    ['🙈', 'see no evil monkey'], ['🙉', 'hear no evil monkey'], ['🙊', 'speak no evil monkey'],
    ['🐔', 'chicken'], ['🐧', 'penguin'], ['🐦', 'bird'],
    ['🦅', 'eagle'], ['🦉', 'owl'], ['🐺', 'wolf'],
    ['🦄', 'unicorn magic'], ['🐝', 'bee honey'], ['🐢', 'turtle slow'],
    ['🐍', 'snake'], ['🦖', 'dino trex'], ['🐙', 'octopus'],
    ['🐬', 'dolphin'], ['🐳', 'whale'], ['🦈', 'shark'],
    ['🐾', 'paw prints'], ['🌿', 'herb leaf nature'], ['🌵', 'cactus'],
    ['🌴', 'palm tree beach'], ['🍀', 'four leaf clover luck'],
  ],
  food: [
    ['🍕', 'pizza slice'], ['🍔', 'burger'], ['🍟', 'fries'],
    ['🌭', 'hotdog'], ['🌮', 'taco'], ['🌯', 'burrito'],
    ['🥪', 'sandwich'], ['🍗', 'chicken leg'], ['🥩', 'steak meat'],
    ['🍝', 'pasta spaghetti'], ['🍜', 'ramen noodles'], ['🍣', 'sushi'],
    ['🍱', 'bento'], ['🍛', 'curry rice'], ['🥗', 'salad healthy'],
    ['🍿', 'popcorn movie'], ['🍩', 'donut sweet'], ['🍪', 'cookie'],
    ['🎂', 'birthday cake'], ['🍰', 'cake slice'], ['🧁', 'cupcake'],
    ['🍦', 'ice cream'], ['🍫', 'chocolate'], ['🍓', 'strawberry'],
    ['🍉', 'watermelon'], ['🍇', 'grapes'], ['🍌', 'banana'],
    ['🍎', 'apple'], ['🥭', 'mango'], ['🥑', 'avocado'],
    ['☕', 'coffee morning cafe'], ['🍵', 'tea matcha'], ['🧋', 'boba bubble tea'],
    ['🥤', 'soda drink'], ['🧃', 'juice box'], ['🥂', 'cheers champagne toast'],
    ['🍷', 'wine'], ['🍺', 'beer'], ['🍸', 'cocktail'],
  ],
  activities: [
    ['⚽', 'soccer football'], ['🏀', 'basketball'], ['🏈', 'american football'],
    ['⚾', 'baseball'], ['🎾', 'tennis'], ['🏐', 'volleyball'],
    ['🎱', 'pool billiards'], ['🏓', 'ping pong'], ['🏸', 'badminton'],
    ['🥊', 'boxing'], ['🎮', 'video game controller'], ['🕹️', 'joystick arcade'],
    ['🎲', 'dice board game'], ['♟️', 'chess'], ['🎯', 'target bullseye'],
    ['🎳', 'bowling'], ['🏆', 'trophy winner'], ['🥇', 'gold medal first'],
    ['🥈', 'silver medal'], ['🥉', 'bronze medal'], ['🏅', 'medal'],
    ['🎤', 'mic sing karaoke'], ['🎧', 'headphones music'], ['🎵', 'music note'],
    ['🎶', 'music notes'], ['🎸', 'guitar rock'], ['🎹', 'piano'],
    ['🥁', 'drums'], ['🎬', 'movie clapper film'], ['🎨', 'art paint palette'],
    ['📸', 'camera photo flash'], ['🎭', 'theater drama'], ['🎟️', 'ticket'],
    ['✈️', 'airplane travel flight'], ['🚀', 'rocket launch space'], ['🚗', 'car drive'],
    ['🏍️', 'motorcycle'], ['🏖️', 'beach vacation'], ['🏕️', 'camping'],
  ],
  objects: [
    ['💡', 'idea light bulb'], ['📱', 'phone mobile'], ['💻', 'laptop computer work'],
    ['⌚', 'watch time'], ['📷', 'camera'], ['🎥', 'video camera'],
    ['📞', 'phone call'], ['💬', 'chat message speech'], ['💌', 'love letter'],
    ['📦', 'package box delivery'], ['🎁', 'gift present'], ['💰', 'money bag cash'],
    ['💸', 'money wings spend'], ['💳', 'credit card pay'], ['🪙', 'coin'],
    ['🔑', 'key unlock'], ['🔒', 'lock secure private'], ['🔓', 'unlock'],
    ['🛡️', 'shield protect'], ['📌', 'pin save'], ['📎', 'paperclip attach'],
    ['📝', 'note write memo'], ['📚', 'books study read'], ['📅', 'calendar date'],
    ['⏰', 'alarm clock'], ['🔔', 'bell notification'], ['🔕', 'mute bell'],
    ['🔊', 'speaker loud sound'], ['🔇', 'mute quiet'], ['🔗', 'link chain'],
    ['⚙️', 'settings gear'], ['🧲', 'magnet'], ['🔮', 'crystal ball future'],
    ['🧸', 'teddy bear'], ['🪞', 'mirror'], ['🕯️', 'candle'],
  ],
  symbols: [
    ['✅', 'check yes done'], ['✔️', 'check'], ['☑️', 'checkbox'],
    ['❌', 'cross no wrong'], ['❎', 'x'], ['➕', 'plus add'],
    ['➖', 'minus'], ['❓', 'question ask'], ['❗', 'exclamation important'],
    ['‼️', 'double exclamation'], ['⁉️', 'what'], ['⚠️', 'warning alert'],
    ['🚫', 'no stop forbidden'], ['♻️', 'recycle'], ['🔄', 'refresh sync'],
    ['▶️', 'play'], ['⏸️', 'pause'], ['⏹️', 'stop'],
    ['⏭️', 'next'], ['🔀', 'shuffle'], ['🔁', 'repeat'],
    ['🆕', 'new'], ['🆙', 'up'], ['🆒', 'cool'],
    ['🆓', 'free'], ['🆘', 'sos help'], ['🔝', 'top'],
    ['🔜', 'soon'], ['🔛', 'on'], ['🔚', 'end'],
    ['#️⃣', 'hashtag'], ['*️⃣', 'star key'], ['0️⃣', 'zero'],
    ['1️⃣', 'one'], ['2️⃣', 'two'], ['3️⃣', 'three'],
    ['♾️', 'infinity forever'], ['™️', 'trademark'], ['©️', 'copyright'],
    ['🏁', 'finish flag'], ['🚩', 'red flag'], ['🏳️', 'white flag'],
  ],
};

const ALL_SEARCHABLE_ITEMS = Object.values(EMOJI_CATALOG).flat();

export default function EmojiDrawer({
  isDark = true,
  recentEmojis = [],
  keepOpen = true,
  onToggleKeepOpen,
  onSelect,
  onBackspace,
  onClose,
}) {
  const [activeCategory, setActiveCategory] = useState(
    recentEmojis.length > 0 ? 'recent' : 'smileys'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef(null);
  // A non-modal popover: it closes on Escape and traps Tab while focused, but
  // must not lock the composer body or steal focus back to the trigger.
  const { dialogRef, handleKeyDown } = useDialogA11y({
    open: true,
    onClose,
    lockScroll: false,
    restoreFocus: false,
  });

  const visibleItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      const seen = new Set();
      return ALL_SEARCHABLE_ITEMS.filter(([emoji, keywords]) => {
        if (seen.has(emoji)) return false;
        const match = keywords.includes(q) || emoji.includes(q);
        if (match) seen.add(emoji);
        return match;
      }).map(([emoji, keywords]) => ({ emoji, keywords }));
    }
    if (activeCategory === 'recent') {
      const base = recentEmojis.length > 0 ? recentEmojis : QUICK_VIBE_ROW;
      return base.map((emoji) => ({ emoji, keywords: 'recent' }));
    }
    return (EMOJI_CATALOG[activeCategory] || []).map(([emoji, keywords]) => ({
      emoji,
      keywords,
    }));
  }, [activeCategory, recentEmojis, searchQuery]);

  const activeCategoryLabel = searchQuery.trim()
    ? `Results (${visibleItems.length})`
    : CATEGORIES.find((c) => c.id === activeCategory)?.label || 'Emojis';

  return (
    <div
      ref={dialogRef}
      onKeyDown={handleKeyDown}
      tabIndex={-1}
      role="dialog"
      aria-label="Emoji drawer"
      className={cn(
        'arv-glass-d mb-1.5 w-[min(390px,calc(100vw-20px))] rounded-3xl overflow-hidden flex flex-col select-none',
        isDark ? 'text-arv-ink-muted' : 'text-arv-ink'
      )}
    >
      {/* Header */}
      <div
        className={cn(
          'flex items-center justify-between gap-2 px-3 pt-2.5 pb-2 border-b',
          isDark ? 'border-white/[0.08]' : 'border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)]'
        )}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ background: BRAND_GRADIENT }}
            aria-hidden="true"
          />
          <span className="text-xs font-extrabold tracking-tight truncate">
            Emojis
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onToggleKeepOpen}
            aria-pressed={keepOpen}
            className={cn(
              'min-h-[28px] px-2.5 rounded-full text-[11px] font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
              keepOpen
                ? 'text-onmedia shadow-sm'
                : isDark
                  ? 'bg-white/[0.08] text-arv-ink-muted hover:bg-white/[0.14]'
                  : 'bg-[color-mix(in_srgb,var(--arv-surface-secondary)_70%,transparent)] text-arv-ink-secondary hover:bg-[var(--arv-surface-pressed)]'
            )}
            style={keepOpen ? { background: BRAND_GRADIENT } : undefined}
          >
            Keep open
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close emoji drawer"
            className={cn(
              'w-7 h-7 rounded-full flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
              isDark ? 'hover:bg-white/10 text-arv-ink-muted' : 'hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_80%,transparent)] text-arv-ink-secondary'
            )}
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Search bar */}
      <div className="px-2.5 pt-2 pb-1.5">
        <div
          className={cn(
            'flex items-center gap-2 px-3 h-9 rounded-2xl border transition-colors',
            isDark
              ? 'bg-white/[0.05] border-white/[0.09] focus-within:border-[color-mix(in_srgb,var(--arv-brand-violet)_60%,transparent)]'
              : 'bg-white border-arv-line focus-within:border-[color-mix(in_srgb,var(--arv-brand-violet)_60%,transparent)]'
          )}
        >
          <Search className={cn('w-3.5 h-3.5 shrink-0', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')} aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search emojis (e.g. heart, fire, laugh)..."
            aria-label="Search emojis"
            className={cn(
              'flex-1 min-w-0 bg-transparent text-xs focus:outline-none',
              isDark ? 'text-arv-ink-muted placeholder:text-arv-ink-secondary' : 'text-arv-ink placeholder:text-arv-ink-muted'
            )}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                searchInputRef.current?.focus();
              }}
              aria-label="Clear emoji search"
              className={cn(
                'w-5 h-5 rounded-full flex items-center justify-center',
                isDark ? 'hover:bg-white/10 text-arv-ink-muted' : 'hover:bg-[var(--arv-surface-pressed)] text-arv-ink-secondary'
              )}
            >
              <X className="w-3 h-3" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Quick Vibe / Recent strip */}
      {!searchQuery.trim() && (
        <div
          className={cn(
            'px-2.5 pb-1.5 flex items-center justify-between gap-1 overflow-x-auto no-scrollbar',
            isDark ? 'border-b border-white/[0.06]' : 'border-b border-[color-mix(in_srgb,var(--arv-border-subtle)_70%,transparent)]'
          )}
        >
          {(recentEmojis.length > 0 ? recentEmojis : QUICK_VIBE_ROW).slice(0, 8).map((emoji, idx) => (
            <button
              key={`quick-vibe-${emoji}-${idx}`}
              type="button"
              onClick={() => onSelect?.(emoji)}
              aria-label={`Insert ${emoji}`}
              className={cn(
                'w-9 h-9 rounded-xl flex items-center justify-center text-xl shrink-0 transition-transform hover:scale-110 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isDark ? 'hover:bg-white/[0.09]' : 'hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_70%,transparent)]'
              )}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}

      {/* Emoji grid */}
      <div className="px-2.5 pt-2 pb-2 h-[220px] overflow-y-auto overscroll-contain">
        <p
          className={cn(
            'text-[10px] font-bold uppercase tracking-wider px-1 mb-1.5',
            isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary'
          )}
        >
          {activeCategoryLabel}
        </p>

        {visibleItems.length === 0 ? (
          <div className={cn('h-36 flex flex-col items-center justify-center text-center gap-1 text-xs', isDark ? 'text-arv-ink-muted' : 'text-arv-ink-secondary')}>
            <Smile className="w-6 h-6 opacity-40" aria-hidden="true" />
            <span>No emojis match “{searchQuery.trim()}”</span>
          </div>
        ) : (
          <div className="grid grid-cols-8 gap-1">
            {visibleItems.map(({ emoji }, idx) => (
              <button
                key={`${activeCategory}-${emoji}-${idx}`}
                type="button"
                onClick={() => onSelect?.(emoji)}
                aria-label={`Insert ${emoji}`}
                className={cn(
                  'aspect-square min-h-[38px] rounded-xl flex items-center justify-center text-[22px] leading-none transition-transform hover:scale-115 active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isDark ? 'hover:bg-white/[0.1]' : 'hover:bg-[color-mix(in_srgb,var(--arv-surface-pressed)_70%,transparent)]'
                )}
              >
                {emoji}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Category Dock + Backspace */}
      <div
        className={cn(
          'px-2 py-1.5 border-t flex items-center justify-between gap-1',
          isDark ? 'border-white/[0.08] bg-[color-mix(in_srgb,var(--arv-canvas-elevated)_90%,transparent)]' : 'border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] bg-white/90'
        )}
      >
        <div className="flex items-center gap-0.5 overflow-x-auto no-scrollbar flex-1 min-w-0">
          {CATEGORIES.map(({ id, label, Icon }) => {
            const isActive = !searchQuery.trim() && activeCategory === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setActiveCategory(id);
                }}
                aria-label={label}
                aria-pressed={isActive}
                title={label}
                className={cn(
                  'w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                  isActive
                    ? 'text-onmedia shadow-sm'
                    : isDark
                      ? 'text-arv-ink-muted hover:bg-white/[0.08] hover:text-arv-ink-muted'
                      : 'text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink'
                )}
                style={isActive ? { background: BRAND_GRADIENT } : undefined}
              >
                <Icon className="w-4 h-4" aria-hidden="true" />
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onBackspace}
          aria-label="Delete last character"
          title="Backspace"
          className={cn(
            'w-9 h-8 rounded-xl flex items-center justify-center shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
            isDark
              ? 'bg-white/[0.07] text-arv-ink-muted hover:bg-white/[0.14]'
              : 'bg-arv-surface-inset text-arv-ink hover:bg-[var(--arv-surface-pressed)]'
          )}
        >
          <Delete className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

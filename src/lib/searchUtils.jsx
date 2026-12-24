// src/lib/searchUtils.jsx

import compactCountModule from './compactCount.cjs';

const { compactCount: formatCompactCount } = compactCountModule;
import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

// Re-export cn from utils
export function cn(...inputs) {
  return twMerge(clsx(inputs));
}

/**
 * Debounce function execution
 * @param {Function} fn - Function to debounce
 * @param {number} delay - Delay in milliseconds
 */
export function debounce(fn, delay) {
  let timeoutId;
  return function executedFunction(...args) {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn.apply(this, args), delay);
  };
}

/**
 * Throttle function execution
 * @param {Function} fn - Function to throttle
 * @param {number} limit - Time limit in milliseconds
 */
export function throttle(fn, limit) {
  let inThrottle;
  return function executedFunction(...args) {
    if (!inThrottle) {
      fn.apply(this, args);
      inThrottle = true;
      setTimeout(() => (inThrottle = false), limit);
    }
  };
}

/**
 * Highlight matching text with mark tags
 * @param {string} text - Text to highlight
 * @param {string} query - Search query
 * @returns {React.ReactNode} Highlighted text
 */
export function highlightText(text, query) {
  if (!query || !text) return text;
  
  const parts = text.split(new RegExp(`(${escapeRegex(query)})`, 'gi'));
  return parts.map((part, i) => 
    part.toLowerCase() === query.toLowerCase() 
      ? <mark key={i} className="rounded px-0.5 bg-[color-mix(in_srgb,var(--arv-surface-selected)_20%,transparent)] text-[var(--arv-brand-violet)] dark:bg-[color-mix(in_srgb,var(--arv-surface-selected)_25%,transparent)] dark:text-[var(--arv-brand-soft-violet)] font-semibold">{part}</mark>
      : part
  );
}

/**
 * Escape special regex characters
 * @param {string} string - String to escape
 */
function escapeRegex(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Format search result for display
 * @param {Object} result - Raw result object
 * @returns {Object} Formatted result
 */
export function formatResult(result) {
  return {
    id: result.id || result.objectID,
    type: result.type,
    title: result.displayName || result.title || result.content?.slice(0, 50) || 'Untitled',
    subtitle: result.bio || result.description || result.username || '',
    image: result.photoURL || result.thumbnail || result.mediaUrl || null,
    verified: result.isVerified || false,
    // An absent count stays null so a consumer renders unknown, not a
    // fabricated 0; `formatCount` renders the null as an em-dash.
    followers: result.followers ?? result.followerCount ?? null,
    posts: result.postCount ?? result.posts ?? null,
    views: result.viewCount ?? result.views ?? null,
    likes: result.likeCount ?? result.likes ?? null,
    score: result.score ?? null,
  };
}

/**
 * Get icon component for result type
 * @param {string} type - Result type
 * @returns {string} Icon name
 */
export function getResultIcon(type) {
  const icons = {
    user: 'User',
    users: 'User',
    people: 'Users',
    post: 'FileText',
    posts: 'FileText',
    video: 'Video',
    videos: 'Video',
    image: 'Image',
    images: 'Image',
    community: 'Users',
    communities: 'Users',
    live: 'Radio',
    event: 'Calendar',
    poll: 'BarChart2',
    question: 'HelpCircle',
    hashtag: 'Hash',
    audio: 'Music',
    place: 'MapPin',
    all: 'Search',
  };
  return icons[type?.toLowerCase()] || 'Search';
}

/**
 * Get accent color for result type
 * @param {string} type - Result type
 * @returns {string} Color class
 */
export function getResultColor(type) {
  const colors = {
    user: 'from-[var(--arv-info)] to-[var(--arv-info)]',
    users: 'from-[var(--arv-info)] to-[var(--arv-info)]',
    people: 'from-[var(--arv-info)] to-[var(--arv-info)]',
    post: 'from-[var(--arv-brand-violet)] to-[var(--arv-brand-violet)]',
    posts: 'from-[var(--arv-brand-violet)] to-[var(--arv-brand-violet)]',
    video: 'from-[var(--arv-error)] to-[var(--arv-warning)]',
    videos: 'from-[var(--arv-error)] to-[var(--arv-warning)]',
    image: 'from-[var(--arv-success)] to-[var(--arv-success)]',
    images: 'from-[var(--arv-success)] to-[var(--arv-success)]',
    community: 'from-[var(--arv-warning)] to-[var(--arv-warning)]',
    communities: 'from-[var(--arv-warning)] to-[var(--arv-warning)]',
    live: 'from-[var(--arv-error)] to-[var(--arv-error)]',
    event: 'from-[var(--arv-info)] to-[var(--arv-brand-violet)]',
    poll: 'from-[var(--arv-success)] to-[var(--arv-info)]',
    question: 'from-[var(--arv-warning)] to-[var(--arv-error)]',
    hashtag: 'from-[var(--arv-brand-violet)] to-[var(--arv-error)]',
    audio: 'from-[var(--arv-brand-violet)] to-[var(--arv-brand-violet)]',
    place: 'from-[var(--arv-success)] to-[var(--arv-success)]',
  };
  return colors[type?.toLowerCase()] || 'from-arvdoul-purple to-arvdoul-blue';
}

/**
 * Format large numbers for display
 * @param {number} num - Number to format
 * @returns {string} Formatted number
 */
export function formatCount(num) {
  // Delegates to the one compaction policy; kept as a named export because
  // existing search surfaces import it.
  return formatCompactCount(num);
}

/**
 * Normalize search query
 * @param {string} query - Raw query
 * @returns {string} Normalized query
 */
export function normalizeQuery(query) {
  return String(query || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Check if query is valid for search
 * @param {string} query - Search query
 * @returns {boolean} Is valid
 */
export function isValidQuery(query) {
  if (typeof query !== 'string') return false;
  const trimmed = query.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('@') || trimmed.startsWith('#')) {
    return trimmed.slice(1).trim().length >= 1;
  }
  return trimmed.length >= 2;
}

/**
 * Parse search category
 * @param {string} tab - Tab identifier
 * @returns {string} Normalized category
 */
export function parseCategory(tab) {
  const categoryMap = {
    all: 'all',
    people: 'users',
    videos: 'videos',
    posts: 'posts',
    images: 'images',
    communities: 'communities',
    live: 'live',
    events: 'events',
    polls: 'polls',
    questions: 'questions',
    hashtags: 'hashtags',
    audio: 'audio',
    places: 'places',
  };
  return categoryMap[tab] || tab;
}

/**
 * Create AbortController for request cancellation
 * @returns {AbortController} Controller instance
 */
export function createAbortController() {
  return new AbortController();
}

export default {
  debounce,
  throttle,
  highlightText,
  formatResult,
  getResultIcon,
  getResultColor,
  formatCount,
  normalizeQuery,
  isValidQuery,
  parseCategory,
  createAbortController,
};

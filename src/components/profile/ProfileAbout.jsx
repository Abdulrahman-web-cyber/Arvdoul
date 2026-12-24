/**
 * Displays profile about/bio information.
 * 
 * @component
 */

import { memo } from "react";
import { cn } from '../../lib/utils';
import { sanitizeProfileUrl } from '../../config/profileContracts.js';
import { MapPin, Link as LinkIcon, Calendar, User, Globe, Briefcase, GraduationCap, Star } from "lucide-react";
import { RichText } from '../Shared/RichText';

/**
 * ProfileAbout Component
 * @param {Object} props
 */
const ProfileAbout = ({
  profile,
  user,
  isOwner,
  isCurrentUser,
  onEdit,
}) => {
  const resolvedProfile = profile || user || {};
  const resolvedIsOwner = Boolean(isOwner ?? isCurrentUser);

  const {
    bio,
    location,
    website,
    birthday,
    gender,
    pronouns,
    profession,
    education,
    interests = [],
    socialLinks = {},
    links = [],
  } = resolvedProfile;

  const resolvedLinks = Array.isArray(links) && links.length > 0
    ? links
    : Object.entries(socialLinks).map(([platform, url]) => ({
        id: platform,
        title: platform,
        url,
        platform,
        isPrimary: false,
      }));

  const infoItems = [
    { icon: MapPin, label: 'Location', value: location },
    { icon: LinkIcon, label: 'Website', value: website, href: website },
    { icon: Calendar, label: 'Birthday', value: birthday },
    { icon: User, label: 'Gender', value: gender },
    { icon: Globe, label: 'Language', value: resolvedProfile.language },
  ].filter(item => item.value);

  const careerItems = [
    { icon: Briefcase, label: 'Profession', value: profession },
    { icon: GraduationCap, label: 'Education', value: education },
  ].filter(item => item.value);

  return (
    <div aria-label="Profile component" role="region" className={cn(
      'arv-glass-c p-5 rounded-2xl sm:rounded-3xl space-y-4'
    )}>
      {/* Header */}
      <div className="pb-3 border-b border-arv-line dark:border-white/[0.08] flex items-center justify-between">
        <h3 className="text-base sm:text-lg font-bold text-arv-ink dark:text-onmedia flex items-center gap-2">
          About
        </h3>
        {resolvedIsOwner && (
          <button
            type="button"
            onClick={onEdit}
            className="text-xs sm:text-sm font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] hover:underline cursor-pointer"
          >
            Edit
          </button>
        )}
      </div>

      {/* Bio */}
      {bio && (
        <p className="text-arv-ink dark:text-arv-ink leading-relaxed whitespace-pre-wrap break-words">
          <RichText
            text={bio}
            mentionClassName="font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-info)] hover:underline"
            hashtagClassName="font-semibold text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] hover:underline"
            linkClassName="underline text-[var(--arv-info)] dark:text-[var(--arv-info)] hover:opacity-85 break-all"
          />
        </p>
      )}

      {/* Info Items */}
      {infoItems.length > 0 && (
        <div className="space-y-2">
          {infoItems.map((item, index) => {
            const Icon = item.icon;
            return (
              <div
                key={index}
                className="flex items-center gap-3 text-sm"
              >
                <Icon className="w-4 h-4 text-arv-ink-muted flex-shrink-0" />
                <span className="text-arv-ink-secondary dark:text-arv-ink-secondary">{item.label}:</span>
                {item.href && sanitizeProfileUrl(item.href) ? (
                  <a
                    href={sanitizeProfileUrl(item.href)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)] hover:underline truncate"
                  >
                    {item.value}
                  </a>
                ) : (
                  <span className="text-arv-ink dark:text-onmedia capitalize">
                    {item.value}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Pronouns */}
      {pronouns && (
        <div className="flex items-center gap-2">
          <span className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary">Pronouns:</span>
          <span className={cn(
            'px-2 py-0.5 rounded text-sm font-medium',
            'bg-[var(--arv-surface-selected)] dark:bg-[color-mix(in_srgb,var(--arv-surface-selected)_30%,transparent)]',
            'text-[var(--arv-brand-violet)] dark:text-[var(--arv-brand-soft-violet)]'
          )}>
            {pronouns}
          </span>
        </div>
      )}

      {/* Career */}
      {careerItems.length > 0 && (
        <div className="pt-3 border-t border-arv-line dark:border-arv-line space-y-2">
          {careerItems.map((item, index) => {
            const Icon = item.icon;
            return (
              <div
                key={index}
                className="flex items-center gap-3 text-sm"
              >
                <Icon className="w-4 h-4 text-arv-ink-muted flex-shrink-0" />
                <span className="text-arv-ink-secondary dark:text-arv-ink-secondary">{item.label}:</span>
                <span className="text-arv-ink dark:text-onmedia">{item.value}</span>
              </div>
            );
          })}
        </div>
      )}

      {/* Links */}
      {resolvedLinks.length > 0 && (
        <div className="pt-3 border-t border-arv-line dark:border-arv-line">
          <p className="text-sm font-semibold text-arv-ink dark:text-onmedia mb-2.5 flex items-center gap-1.5">
            <LinkIcon className="w-4 h-4 text-[var(--arv-brand-violet)]" />
            Links & Socials
          </p>
          <div className="flex flex-wrap gap-2">
            {resolvedLinks.map((link, idx) => {
              const safeUrl = sanitizeProfileUrl(link.url);
              if (!safeUrl) return null;
              return (
                <a
                  key={link.id || idx}
                  href={safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={cn(
                    'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium transition-all shadow-sm',
                    link.isPrimary
                      ? 'bg-arvdoul-gradient text-onmedia hover:opacity-95 shadow-xs'
                      : 'bg-arv-surface-inset text-arv-ink dark:text-arv-ink hover:bg-[var(--arv-surface-pressed)] dark:hover:bg-[var(--arv-bg-dark-glass)]'
                  )}
                >
                  <span>{link.title || link.platform || 'Link'}</span>
                  {link.isPrimary && (
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--arv-warning)]"></span>
                  )}
                </a>
              );
            })}
          </div>
        </div>
      )}

      {/* Interests */}
      {interests.length > 0 && (
        <div className="pt-3 border-t border-arv-line dark:border-arv-line">
          <p className="text-sm text-arv-ink-secondary dark:text-arv-ink-secondary mb-2 flex items-center gap-1">
            <Star className="w-4 h-4" />
            Interests
          </p>
          <div className="flex flex-wrap gap-2">
            {interests.map((interest, index) => (
              <span
                key={index}
                className={cn(
                  'px-2.5 py-1 rounded-md text-xs font-medium',
                  'bg-arv-surface-inset dark:bg-white/[0.05]',
                  'text-arv-ink dark:text-arv-ink',
                  'border border-arv-line dark:border-white/10'
                )}
              >
                {interest}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Empty State */}
      {!bio && infoItems.length === 0 && careerItems.length === 0 && interests.length === 0 && (
        <p className="text-arv-ink-secondary dark:text-arv-ink-secondary text-sm text-center py-4">
          {resolvedIsOwner ? 'Add information about yourself' : 'No information available'}
        </p>
      )}
    </div>
  );
};

export default memo(ProfileAbout);

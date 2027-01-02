/**
 * REAL SYSTEM (not static UI):
 *  - Every toggle persists via settingsService (Firestore `users/{uid}`
 *    settings field, optimistic updates, offline queue, rollback on failure)
 *  - Level & Progress card driven by the real levelSystemService
 *    (XP curve, rank titles, perks, lifetime coin rewards)
 *  - Language switcher wired to i18n (7 locales) + persisted
 *  - Reduce-motion override applies a document-level class
 *  - Clear cache actually clears localStorage + IndexedDB + memory caches
 *  - Danger zone: real account deletion via userService.deleteAccount
 */
import { logger as __log } from '../utils/Logger.js';

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useNavigate, useLocation } from 'react-router-dom';
import { Bell, BellOff, Shield, LogOut, Moon, Sun, Lock, Trash2, Volume2, Video, Sparkles, DollarSign, Database, Info, ChevronRight, AlertTriangle, Eye, User, ShieldCheck, ShieldOff, RefreshCw, Languages, Activity, Trophy, Zap, Gauge, Monitor, Smartphone, Check, Coins, Phone, Users, Gift, MessageSquare, AtSign, Crown, Calendar, Heart, UserPlus } from "lucide-react";
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useConsent } from '../context/ConsentContext.jsx';
import { useProfileStore } from '../store/profileStore.js';
import { settingsService, DEFAULT_SETTINGS, mergeSettings } from '../services/settingsService.js';
import { logger } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
import { levelSystemService, getPerksForLevel, getLifetimeRewards, LEVEL_GATES } from '../services/levelSystemService.js';
import { testNotificationSound } from '../hooks/useSound.js';
import userServiceDefault, { getUserService } from '../services/userService.js';
import { callFunction, FUNCTIONS } from '../services/callableService.js';
import { VISIBILITY_SCOPES, DEFAULT_PROFILE_PRIVACY } from '../config/profileContracts.js';
import { VIBE_POLICY_SCOPES, VIBE_POLICY_SCOPE_OPTIONS } from '../config/vibeContracts.js';
import { ProfileSystemRoadmapModal } from '../components/profile/ProfileSystemRoadmapModal.jsx';
import { SUPPORTED_LOCALES, applyUserLanguage } from '../i18n/index.js';
import { getAdaptiveTuning, setLiteModePreference, getDeviceCapabilities } from '../utils/deviceCapabilities.js';
import { Dialog } from '../components/UI/Dialog.jsx';
import { Skeleton } from '../components/UI/Skeleton.jsx';
import ErrorState from '../design-system/ErrorState.jsx';
import { cn } from '../lib/utils';
import { AppleIcon } from '../components/auth/AppleIcon.jsx';

const SETTINGS_SECTIONS = [
  { id: 'settings-account', label: 'Account' },
  { id: 'settings-appearance', label: 'Appearance' },
  { id: 'settings-notifications', label: 'Notifications' },
  { id: 'settings-privacy', label: 'Privacy' },
  { id: 'settings-vibes', label: 'Vibes' },
  { id: 'settings-messaging', label: 'Messaging' },
  { id: 'settings-playback', label: 'Playback' },
  { id: 'settings-data', label: 'Data' },
  { id: 'settings-danger', label: 'Danger zone' },
];

function scrollToSetting(id) {
  if (typeof document === 'undefined') return;
  const target = document.getElementById(id);
  if (!target) return;
  const reduceMotion = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
}

/* ---------- Reusable row primitives ---------- */
function ToggleRow({ icon: Icon, label, description, checked, onChange, disabled }) {
  return (
    <div className="w-full py-3.5 flex items-center justify-between gap-3">
      <div className="flex items-start gap-3 min-w-0">
        {Icon && <Icon className="w-4 h-4 mt-0.5 text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] shrink-0" aria-hidden="true" />}
        <div className="min-w-0">
          <p className="font-bold text-sm">{label}</p>
          {description && <p className="text-xs text-arv-ink-muted mt-0.5">{description}</p>}
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={Boolean(checked)}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange?.(!checked)}
        className={cn(
          'relative w-11 h-6 rounded-full transition-colors shrink-0',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple focus-visible:ring-offset-2',
          checked ? 'bg-arvdoul-gradient' : 'bg-[var(--arv-border-strong)]',
          disabled && 'opacity-50 cursor-not-allowed'
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform',
            checked && 'translate-x-5'
          )}
        />
      </button>
    </div>
  );
}

function SettingsJumpNav() {
  const [activeId, setActiveId] = useState(SETTINGS_SECTIONS[0].id);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return undefined;
    const elements = SETTINGS_SECTIONS
      .map((section) => document.getElementById(section.id))
      .filter(Boolean);
    if (elements.length === 0) return undefined;
    const observer = new IntersectionObserver((entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
      if (visible[0]?.target?.id) setActiveId(visible[0].target.id);
    }, { rootMargin: '-24% 0px -62% 0px', threshold: 0 });
    elements.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, []);

  return (
    <nav
      aria-label="Settings sections"
      data-settings-jumpnav="true"
      className="arv-glass-d sticky top-0 z-20 -mx-4 px-4 py-2"
    >
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
        {SETTINGS_SECTIONS.map((section) => {
          const isActive = activeId === section.id;
          return (
            <button
              key={section.id}
              type="button"
              onClick={() => scrollToSetting(section.id)}
              aria-current={isActive ? 'location' : undefined}
              className={cn(
                'min-h-[36px] shrink-0 rounded-full border px-3 text-[11px] font-semibold transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
                isActive
                  ? 'border-transparent bg-arvdoul-gradient text-onmedia shadow-sm'
                  : 'border-arv-line bg-arv-surface-inset text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] hover:text-arv-ink'
              )}
            >
              {section.label}
            </button>
          );
        })}
      </div>
    </nav>
  );
}

function Section({ icon: Icon, title, children, id }) {
  return (
    <section id={id} className="arv-glass-c rounded-3xl p-5 scroll-mt-24">
      <div className="flex items-center gap-2.5 text-xs font-bold text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] uppercase tracking-wider mb-1">
        <Icon className="w-4 h-4" aria-hidden="true" />
        <span>{title}</span>
      </div>
      <div className="divide-y divide-[var(--arv-border-subtle)]">{children}</div>
    </section>
  );
}

function NavRow({ icon: Icon, label, description, onClick }) {
  return (
    <button type="button" onClick={onClick} className="w-full py-3.5 flex items-center justify-between text-left group">
      <div className="flex items-start gap-3 min-w-0">
        {Icon && <Icon className="w-4 h-4 mt-0.5 text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] shrink-0" aria-hidden="true" />}
        <div className="min-w-0">
          <p className="font-bold text-sm text-arv-ink group-hover:text-arvdoul-purple dark:group-hover:text-[var(--arv-brand-violet)] transition-colors">{label}</p>
          {description && <p className="text-xs text-arv-ink-muted mt-0.5">{description}</p>}
        </div>
      </div>
      <ChevronRight className="w-4 h-4 text-arv-ink-muted group-hover:translate-x-1 transition-transform shrink-0" aria-hidden="true" />
    </button>
  );
}

function OptionPill({ label, active, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'px-3.5 py-2 rounded-full text-xs font-semibold transition-all min-h-[44px] cursor-pointer',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple',
        active
          ? 'bg-arvdoul-gradient text-onmedia shadow'
          : 'bg-arv-surface-inset text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)]'
      )}
    >
      {label}
    </button>
  );
}

/* ---------- Main screen ---------- */
export default function SettingsScreen() {
  const navigate = useNavigate();
  const { theme, resolvedTheme, isDark: resolvedIsDark, toggleTheme } = useTheme();
  const {
    user,
    userProfile,
    signOut,
    linkAppleAccount,
    reauthenticateForLinking,
    unlinkAuthProvider,
    getLinkedProviders,
  } = useAuth();
  const { t, i18n } = useTranslation();
  const isDark = typeof resolvedIsDark === 'boolean'
    ? resolvedIsDark
    : (resolvedTheme === 'dark' || resolvedTheme === 'midnight' || theme === 'dark' || theme === 'midnight');
  const uid = user?.uid;

  const [settings, setSettings] = useState(() => {
    if (typeof settingsService?.getCachedSettings === 'function') {
      return settingsService.getCachedSettings(uid);
    }
    return typeof mergeSettings === 'function'
      ? mergeSettings(null)
      : JSON.parse(JSON.stringify(DEFAULT_SETTINGS || {}));
  });
  const [loadError, setLoadError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [levelInfo, setLevelInfo] = useState(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showRoadmapModal, setShowRoadmapModal] = useState(false);
  const [roadmapTab, setRoadmapTab] = useState('levels');
  // Two-factor auth (TOTP). `factors` is the real enrolled list; `enroll` holds
  // the in-progress session until the user confirms a code.
  const [mfaFactors, setMfaFactors] = useState([]);
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaEnroll, setMfaEnroll] = useState(null); // { secret, session }
  const [mfaCode, setMfaCode] = useState('');
  const [mfaLoadFailed, setMfaLoadFailed] = useState(false);
  const [showMfaDialog, setShowMfaDialog] = useState(false);
  const [showDevicesDialog, setShowDevicesDialog] = useState(false);
  const [showProvidersDialog, setShowProvidersDialog] = useState(false);
  const [linkedProviders, setLinkedProviders] = useState([]);
  const [providerBusy, setProviderBusy] = useState(false);
  const [providerError, setProviderError] = useState(null);
  const [needsRecentAuthAction, setNeedsRecentAuthAction] = useState(null); // 'link_apple' | { type: 'unlink', providerId }
  const [reauthPassword, setReauthPassword] = useState('');
  const [deviceSessions, setDeviceSessions] = useState([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [devicesError, setDevicesError] = useState(null);
  const [revokingDeviceId, setRevokingDeviceId] = useState(null);
  const [revokingAllSessions, setRevokingAllSessions] = useState(false);
  const currentDeviceId = useMemo(() => {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem('arvdoul_device_id') : null;
    } catch {
      return null;
    }
  }, []);
  // Real Do Not Disturb state, read back from `user_settings` — the server
  // gates every dispatch on `doNotDisturb` but nothing ever set it.
  const [dnd, setDnd] = useState({ loading: true, enabled: false, until: null, error: null });
  const [dndBusy, setDndBusy] = useState(false);

  // Lite Mode / Data Saver: reactive read of the canonical device heuristics
  // (which live in `deviceCapabilities.js`). Toggling persists the preference
  // and the module re-dispatches `arvdoul-litemode-change`, which HomeScreen
  // listens to, so the tuning applies without a reload.
  const [liteMode, setLiteMode] = useState(() => getAdaptiveTuning().isLiteMode);
  const deviceCaps = useMemo(() => getDeviceCapabilities(), []);
  useEffect(() => {
    const refresh = () => setLiteMode(getAdaptiveTuning().isLiteMode);
    window.addEventListener('arvdoul-litemode-change', refresh);
    return () => window.removeEventListener('arvdoul-litemode-change', refresh);
  }, []);

  const storeProfile = useProfileStore((state) => state.profile);
  const [profilePrivacy, setProfilePrivacy] = useState(DEFAULT_PROFILE_PRIVACY);
  const profilePrivacyRef = useRef(DEFAULT_PROFILE_PRIVACY);
  const [profileIsPrivate, setProfileIsPrivate] = useState(false);

  useEffect(() => {
    const src = storeProfile || userProfile;
    if (!src) return;
    if (src.privacy) {
      const merged = { ...DEFAULT_PROFILE_PRIVACY, ...src.privacy };
      profilePrivacyRef.current = merged;
      setProfilePrivacy(merged);
    }
    setProfileIsPrivate(Boolean(src.isPrivate));
  }, [storeProfile, userProfile]);

  useEffect(() => {
    if (!uid || typeof window === 'undefined') return undefined;
    const handleXpEvent = (evt) => {
      const detail = evt?.detail;
      if (!detail || (detail.userId && detail.userId !== uid)) return;
      levelSystemService.invalidate?.(uid);
      levelSystemService.getLevelInfo(uid, { force: true })
        .then((next) => setLevelInfo(next))
        .catch(logIgnored('src/screens/SettingsScreen.jsx:xpEventLevelRefresh'));
    };
    window.addEventListener('arvdoul:xp_updated', handleXpEvent);
    window.addEventListener('arvdoul:level_up', handleXpEvent);
    return () => {
      window.removeEventListener('arvdoul:xp_updated', handleXpEvent);
      window.removeEventListener('arvdoul:level_up', handleXpEvent);
    };
  }, [uid]);

  const loadSeqRef = useRef(0);
  useEffect(() => {
    let mounted = true;
    const reqSeq = ++loadSeqRef.current;
    const targetUid = uid;
    setLoadError(null);
    (async () => {
      try {
        const [loaded, level, profileDoc] = await Promise.all([
          settingsService.getSettings(targetUid),
          levelSystemService.getLevelInfo(targetUid),
          !storeProfile && !userProfile && targetUid && typeof userServiceDefault?.getUserProfile === 'function'
            ? userServiceDefault.getUserProfile(targetUid).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (!mounted || reqSeq !== loadSeqRef.current) return;
        setSettings(loaded);
        setLevelInfo(level);
        const resolvedProfile = storeProfile || userProfile || profileDoc;
        if (resolvedProfile?.privacy) {
          const merged = { ...DEFAULT_PROFILE_PRIVACY, ...resolvedProfile.privacy };
          profilePrivacyRef.current = merged;
          setProfilePrivacy(merged);
        }
        // Profile privacy is owned by the user profile (`users/{uid}.isPrivate`),
        // never by the settings document.
        setProfileIsPrivate(Boolean(resolvedProfile?.isPrivate));
        // Apply persisted reduce-motion override
        if (loaded?.appearance?.reduceMotion) {
          document.documentElement.classList.add('arvdoul-reduce-motion');
        }
      } catch (err) {
        if (!mounted || reqSeq !== loadSeqRef.current) return;
        setSettings(null);
        setLoadError(err?.message || 'Could not load your settings.');
      }
    })();
    return () => {
      mounted = false;
    };
  }, [uid, reloadKey, storeProfile, userProfile]);

  // Read the real DND state once so the toggle reflects the server's view.
  useEffect(() => {
    if (!uid) return;
    let mounted = true;
    (async () => {
      try {
        const { default: notificationsService } = await import('../services/notificationsService.js');
        const prefs = await notificationsService.getUserNotificationPreferences(uid);
        if (mounted) setDnd({ loading: false, enabled: !!prefs?.doNotDisturb?.enabled, until: prefs?.doNotDisturb?.until || null, error: null });
      } catch (err) {
        // A failed read is not "Do Not Disturb is off"; leave the toggle
        // unavailable instead of inviting a write from a guessed state.
        if (mounted) setDnd({ loading: false, enabled: false, until: null, error: err?.message || 'Do Not Disturb status unavailable' });
      }
    })();
    return () => { mounted = false; };
  }, [uid]);

  const handleToggleDnd = async (value) => {
    if (!uid || dndBusy) return;
    setDndBusy(true);
    const prev = dnd;
    setDnd({ loading: false, enabled: value, until: value ? prev.until : null, error: null });
    try {
      const { default: notificationsService } = await import('../services/notificationsService.js');
      if (value) await notificationsService.muteNotifications(uid, 24 * 60);
      else await notificationsService.unmuteNotifications(uid);
    } catch (err) {
      setDnd(prev);
      toast.error(err?.message || 'Could not update Do Not Disturb.');
    } finally {
      setDndBusy(false);
    }
  };

  // Read the real enrolled second factors for the signed-in user.
  useEffect(() => {
    if (!uid) return;
    let mounted = true;
    (async () => {
      try {
        const { getAuthService } = await import('../services/authService.js');
        const factors = await getAuthService().getEnrolledMFAFactors();
        if (mounted) setMfaFactors(factors);
      } catch {
        // Surface the failure so the dialog reports "status unavailable"
        // instead of implying the account has no second factor.
        if (mounted) { setMfaLoadFailed(true); setMfaFactors([]); }
      }
    })();
    return () => { mounted = false; };
  }, [uid]);

  const handleStartMFAEnrollment = async () => {
    if (mfaBusy) return;
    setMfaBusy(true);
    try {
      const { getAuthService } = await import('../services/authService.js');
      const res = await getAuthService().enrollMFA();
      setMfaEnroll({ secret: res.secret, session: res.session });
      setMfaCode('');
    } catch (err) {
      toast.error(err?.message || t('settings.mfaError'));
    } finally {
      setMfaBusy(false);
    }
  };

  const handleConfirmMFAEnrollment = async () => {
    if (!mfaEnroll || mfaBusy) return;
    if (!/^\d{6}$/.test(mfaCode.trim())) {
      toast.error(t('settings.mfaError'));
      return;
    }
    setMfaBusy(true);
    try {
      const { getAuthService } = await import('../services/authService.js');
      const svc = getAuthService();
      await svc.finalizeMFAEnrollment(mfaCode.trim(), mfaEnroll.session);
      const factors = await svc.getEnrolledMFAFactors();
      setMfaFactors(factors);
      setMfaEnroll(null);
      setMfaCode('');
      setShowMfaDialog(false);
      toast.success(t('settings.mfaEnabled'));
    } catch (err) {
      toast.error(err?.message || t('settings.mfaError'));
    } finally {
      setMfaBusy(false);
    }
  };

  const handleDisableMFA = async () => {
    if (mfaBusy || mfaFactors.length === 0) return;
    setMfaBusy(true);
    try {
      const { getAuthService } = await import('../services/authService.js');
      await getAuthService().disableMFA(mfaFactors);
      setMfaFactors([]);
      toast.success(t('settings.mfaDisabled'));
    } catch (err) {
      toast.error(err?.message || t('settings.mfaError'));
    } finally {
      setMfaBusy(false);
    }
  };

  const refreshLinkedProviders = useCallback(() => {
    const fromSvc = typeof getLinkedProviders === 'function' ? getLinkedProviders() : [];
    if (fromSvc.length > 0) {
      setLinkedProviders(fromSvc);
      return fromSvc;
    }
    const fallback = Array.isArray(user?.providerData)
      ? user.providerData.map((p) => ({
          providerId: p.providerId,
          email: p.email || null,
          phoneNumber: p.phoneNumber || null,
          displayName: p.displayName || null,
          isPrivateRelay: /@privaterelay\.appleid\.com$/i.test(String(p.email || '')),
        }))
      : [];
    setLinkedProviders(fallback);
    return fallback;
  }, [getLinkedProviders, user?.providerData]);

  const handleOpenProvidersDialog = () => {
    refreshLinkedProviders();
    setProviderError(null);
    setNeedsRecentAuthAction(null);
    setReauthPassword('');
    setShowProvidersDialog(true);
  };

  const handleLinkApple = async () => {
    if (providerBusy) return;
    setProviderBusy(true);
    setProviderError(null);
    try {
      const res = await linkAppleAccount();
      if (res?.redirecting) return;
      refreshLinkedProviders();
      setNeedsRecentAuthAction(null);
      toast.success('Apple account connected to your Arvdoul profile.');
    } catch (err) {
      if (err?.code === 'auth/requires-recent-login') {
        setNeedsRecentAuthAction({ type: 'link_apple' });
        setProviderError('Please verify your current sign-in below before connecting Apple.');
      } else if (err?.code !== 'auth/popup-closed-by-user' && err?.code !== 'auth/cancelled-popup-request') {
        const msg = err?.message || 'Could not connect Apple account.';
        setProviderError(msg);
        toast.error(msg);
      }
    } finally {
      setProviderBusy(false);
    }
  };

  const handleUnlinkProvider = async (providerId) => {
    if (providerBusy) return;
    setProviderBusy(true);
    setProviderError(null);
    try {
      await unlinkAuthProvider(providerId);
      refreshLinkedProviders();
      setNeedsRecentAuthAction(null);
      toast.success('Sign-in method disconnected.');
    } catch (err) {
      if (err?.code === 'auth/requires-recent-login') {
        setNeedsRecentAuthAction({ type: 'unlink', providerId });
        setProviderError('Please verify your current sign-in below before disconnecting this method.');
      } else {
        const msg = err?.message || 'Could not disconnect sign-in method.';
        setProviderError(msg);
        toast.error(msg);
      }
    } finally {
      setProviderBusy(false);
    }
  };

  const handleReauthAndRetry = async (providerId) => {
    if (providerBusy) return;
    setProviderBusy(true);
    setProviderError(null);
    try {
      await reauthenticateForLinking({ providerId, password: reauthPassword });
      setReauthPassword('');
      const pending = needsRecentAuthAction;
      setNeedsRecentAuthAction(null);
      if (pending?.type === 'link_apple') {
        const res = await linkAppleAccount();
        if (!res?.redirecting) {
          refreshLinkedProviders();
          toast.success('Apple account connected to your Arvdoul profile.');
        }
      } else if (pending?.type === 'unlink' && pending.providerId) {
        await unlinkAuthProvider(pending.providerId);
        refreshLinkedProviders();
        toast.success('Sign-in method disconnected.');
      }
    } catch (err) {
      const msg = err?.message || 'Re-authentication failed. Check your credentials and try again.';
      setProviderError(msg);
      toast.error(msg);
    } finally {
      setProviderBusy(false);
    }
  };

  // Deep-link support: /settings#appearance, /settings#privacy, /settings#data
  // scroll to the matching section once settings have rendered.
  const location = useLocation();
  const scrollTargetRef = useRef(null);
  useEffect(() => {
    const hash = (location.hash || '').replace('#', '');
    if (!hash || !settings) return;
    const el = document.getElementById(`settings-${hash}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      scrollTargetRef.current = hash;
    }
  }, [location.hash, settings]);

  const updateSetting = useCallback(
    async (path, value) => {
      if (!settings || !uid) return;
      const previous = settings;
      // Optimistic (deep-merge defaults and ensure intermediate objects exist)
      setSettings((cur) => {
        const base = cur || DEFAULT_SETTINGS || {};
        const next = typeof mergeSettings === 'function'
          ? mergeSettings(base)
          : { ...base };
        const keys = path.split('.');
        let node = next;
        for (let i = 0; i < keys.length - 1; i++) {
          const existing = node[keys[i]];
          node[keys[i]] = existing && typeof existing === 'object' ? { ...existing } : {};
          node = node[keys[i]];
        }
        node[keys[keys.length - 1]] = value;
        return next;
      });
      try {
        await settingsService.updateSetting(uid, path, value);
      } catch (err) {
        setSettings(previous); // rollback - the UI never lies
        toast.error(t('settings.saveFailed'));
      }
    },
    [settings, uid, t]
  );

  const handleToggleProfilePrivate = useCallback(async (val) => {
    setProfileIsPrivate(val);
    if (!uid) return;
    try {
      const userService = getUserService();
      await userService.updateUserProfile(uid, { isPrivate: val });
      useProfileStore.setState((s) => ({
        profile: s.profile ? { ...s.profile, isPrivate: val } : s.profile
      }));
      toast.success(val ? 'Profile visibility set to Private' : 'Profile visibility set to Public');
    } catch (err) {
      // Roll back the optimistic switch - the profile is the source of truth.
      setProfileIsPrivate(!val);
      __log.warn('Failed to sync profile private flag:', err);
      toast.error(t('settings.saveFailed'));
    }
  }, [uid, t]);

  const handleUpdateProfilePrivacyScopes = useCallback(async (patch) => {
    const previous = profilePrivacyRef.current;
    const updatedPrivacy = { ...previous, ...patch };
    profilePrivacyRef.current = updatedPrivacy;
    setProfilePrivacy(updatedPrivacy);
    if (!uid) return;
    try {
      const userService = getUserService();
      await userService.updateUserProfile(uid, { privacy: updatedPrivacy });
      useProfileStore.setState((s) => ({
        profile: s.profile ? { ...s.profile, privacy: updatedPrivacy } : s.profile
      }));
      toast.success('Audience privacy updated');
    } catch (err) {
      profilePrivacyRef.current = previous;
      setProfilePrivacy(previous);
      __log.warn('Failed to update privacy scope:', err);
      toast.error('Failed to update privacy settings');
    }
  }, [uid]);

  const handleUpdateProfilePrivacyScope = useCallback(
    (scopeKey, value) => handleUpdateProfilePrivacyScopes({ [scopeKey]: value }),
    [handleUpdateProfilePrivacyScopes]
  );

  const handleReduceMotion = async (value) => {
    document.documentElement.classList.toggle('arvdoul-reduce-motion', value);
    try {
      await updateSetting('appearance.reduceMotion', value);
    } catch {
      document.documentElement.classList.toggle('arvdoul-reduce-motion', !value);
    }
  };

  const handleLiteMode = (value) => {
    setLiteModePreference(value);
    setLiteMode(value);
    toast.success(value ? 'Lite Mode on — reduced data usage' : 'Lite Mode off — full quality');
  };

  // Push/email toggles persist to `users/{uid}.settings` (so the UI reads a
  // single document) AND mirror to `user_settings/{uid}.notificationPreferences`
  // — the document the server actually reads when dispatching a notification.
  // Without the mirror these switches were inert.
  // Server-side category preferences live in `user_settings/{uid}` and are read
  // by `functions/notificationWriter.js#shouldDeliver`. Writing only the
  // `users/{uid}.settings` mirror left every category toggle inert, so every
  // switch below must update both documents.
  const handleNotificationCategory = useCallback(async (category, value) => {
    const path = `notifications.${category}`;
    try {
      await updateSetting(path, value);
      if (uid) {
        const { default: notificationsService } = await import('../services/notificationsService.js');
        await notificationsService.updateUserNotificationPreferences(uid, { [category]: value });
      }
    } catch (err) {
      logger.warn('[Settings] Notification category update failed:', { error: err?.message, category });
      toast.error(err?.message || 'Could not update notification settings.');
    }
  }, [uid, updateSetting]);

  const handleNotificationChannel = useCallback(async (path, value) => {
    if (!uid) {
      await updateSetting(path, value);
      return;
    }
    const channel = path === 'notifications.push' ? 'push' : null;
    if (!channel) {
      await updateSetting(path, value);
      return;
    }
    try {
      const { default: notificationsService } = await import('../services/notificationsService.js');
      // Turning push on must actually acquire an FCM token, not just flip a
      // preference the server reads while no device is registered.
      if (channel === 'push' && value) {
        const permission = await notificationsService.requestPushPermission(uid);
        if (!permission?.success) {
          toast.error(
            permission?.permission === 'denied'
              ? 'Browser notifications are blocked. Allow them in your browser settings.'
              : 'Notification permission was not granted.'
          );
          return;
        }
        if (permission?.tokenUnavailable) {
          toast.info(
            permission?.reason === 'vapid-key-missing'
              ? 'Browser alerts enabled. Background push requires VITE_FIREBASE_VAPID_KEY to be configured.'
              : 'Browser alerts enabled, but background device token registration did not complete yet. Try reloading if needed.'
          );
        }
      }
      await updateSetting(path, value);
      await notificationsService.updateUserNotificationPreferences(uid, { [channel]: value });
    } catch (err) {
      logger.warn('[Settings] Notification channel update failed:', { error: err?.message, channel });
      toast.error(err?.message || 'Could not update notification settings.');
    }
  }, [uid, updateSetting]);

  const handleLanguage = async (code) => {
    const prevLang = i18n.language;
    try {
      const applied = await applyUserLanguage(code);
      if (!applied) throw new Error('Locale could not be loaded');
      await updateSetting('appearance.language', code);
      toast.success(t('settings.languageChanged'));
    } catch {
      try { if (prevLang) await applyUserLanguage(prevLang); } catch (error) { logIgnored('src/screens/SettingsScreen.jsx:653')(error); /* ignore */ }
      toast.error(t('settings.saveFailed'));
    }
  };

  const handleClearCache = async () => {
    try {
      const res = await settingsService.clearApplicationCache();
      if (uid) {
        settingsService.invalidate?.(uid);
        levelSystemService.invalidate?.(uid);
        userServiceDefault.clearUserCache?.(uid);
        import('../services/socialGraphService.js')
          .then(({ socialGraphService }) => socialGraphService?.invalidate?.(uid))
          .catch(logIgnored('src/screens/SettingsScreen.jsx:clearSocialGraphCache'));
        import('../services/notificationsService.js')
          .then(({ default: ns }) => ns?.invalidate?.(uid))
          .catch(logIgnored('src/screens/SettingsScreen.jsx:clearNotificationsCache'));
      }
      setReloadKey((k) => k + 1);
      toast.success(t('settings.cacheCleared', { count: res.cleared.length }));
    } catch {
      toast.error(t('settings.cacheClearFailed'));
    }
  };

  const handleLogout = async () => {
    try {
      if (signOut) await signOut({ redirectTo: '/login' });
      navigate('/login', { replace: true });
    } catch {
      navigate('/login', { replace: true });
    }
  };

  const handleDeleteAccount = async () => {
    if (!uid) return;
    setDeleting(true);
    try {
      const result = await userServiceDefault.deleteAccount(uid);
      setShowDeleteConfirm(false);
      // The server is authoritative: a partial cleanup must not be reported as
      // a completed deletion.
      if (result?.success === false) {
        setDeleting(false);
        toast.error(result.message || t('settings.accountDeleteFailed'));
        return;
      }
      toast.success(t('settings.accountDeleted'));
      navigate('/login');
    } catch {
      setDeleting(false);
      toast.error(t('settings.accountDeleteFailed'));
    }
  };

  const loadDeviceSessions = useCallback(async () => {
    if (!uid) return;
    setDevicesLoading(true);
    setDevicesError(null);
    try {
      const res = await callFunction(FUNCTIONS.LIST_DEVICE_SESSIONS);
      setDeviceSessions(Array.isArray(res?.sessions) ? res.sessions : []);
    } catch (err) {
      setDevicesError(err?.message || 'Could not load active device sessions.');
    } finally {
      setDevicesLoading(false);
    }
  }, [uid]);

  const handleOpenDevicesDialog = useCallback(() => {
    setShowDevicesDialog(true);
    loadDeviceSessions();
  }, [loadDeviceSessions]);

  const handleRevokeDeviceSession = useCallback(async (deviceId) => {
    if (!deviceId || revokingDeviceId) return;
    setRevokingDeviceId(deviceId);
    try {
      await callFunction(FUNCTIONS.REVOKE_DEVICE_SESSION, { deviceId });
      setDeviceSessions((prev) =>
        prev.map((s) => (s.deviceId === deviceId || s.id === deviceId ? { ...s, revoked: true } : s))
      );
      toast.success('Device removed from this list');
    } catch (err) {
      toast.error(err?.message || 'Could not remove this device from the list.');
    } finally {
      setRevokingDeviceId(null);
    }
  }, [revokingDeviceId]);

  const handleRevokeAllSessions = useCallback(async () => {
    if (revokingAllSessions) return;
    setRevokingAllSessions(true);
    try {
      await callFunction(FUNCTIONS.REVOKE_ALL_SESSIONS);
      setDeviceSessions((prev) => prev.map((s) => ({ ...s, revoked: true })));
      toast.success('Signed out of every device');
      await signOut?.({ redirectTo: null });
      navigate('/login', { replace: true });
    } catch (err) {
      toast.error(err?.message || 'Could not revoke all sessions.');
    } finally {
      setRevokingAllSessions(false);
    }
  }, [revokingAllSessions, signOut, navigate]);

  const toggleThemeSafe = useCallback(() => {
    try {
      toggleTheme?.();
    } catch (error) { logIgnored('src/screens/SettingsScreen.jsx:763')(error);
      /* noop */
    }
  }, [toggleTheme]);

  if (loadError) {
    return (
      <div className={'arv-page min-h-[100dvh] pb-24 transition-colors duration-200'}>
        <ErrorState
          title="Settings couldn't load"
          message={loadError}
          onRetry={() => setReloadKey((k) => k + 1)}
        />
      </div>
    );
  }

  if (!settings) {
    return (
      <div className={'arv-page min-h-[100dvh] pb-24 transition-colors duration-200'}>
        <main className="max-w-3xl mx-auto px-4 pt-4 sm:pt-6 space-y-5">
          <div className="space-y-2">
            <Skeleton className="h-7 w-56 rounded-xl" />
            <Skeleton className="h-4 w-72 rounded-lg" />
          </div>
          <Skeleton className="h-32 w-full rounded-3xl" />
          <Skeleton className="h-44 w-full rounded-3xl" />
          <Skeleton className="h-44 w-full rounded-3xl" />
        </main>
      </div>
    );
  }

  return (
    <div className={'arv-page min-h-[100dvh] pb-24 transition-colors duration-200'}>
      <main className="max-w-3xl mx-auto px-4 pt-4 sm:pt-6 space-y-6">
        {/* Page Heading & Summary */}
        <header className="pb-1">
          <p className="arv-type-label uppercase tracking-[0.16em] text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]">
            Your account
          </p>
          <h1 className="arv-type-page mt-1">
            Settings &amp; Preferences
          </h1>
          <p className="arv-type-secondary mt-1 max-w-xl">
            Manage your account security, appearance, notifications, and privacy preferences.
          </p>
        </header>

        <SettingsJumpNav />

        {/* ============ LEVEL & PROGRESS ============ */}
        {levelInfo && (
          <section className="arv-glass-c rounded-3xl p-5 ring-1 ring-[color-mix(in_srgb,var(--arv-focus-ring)_20%,transparent)]">
            <div className="flex items-center justify-between gap-3 mb-3 flex-wrap">
              <div className="flex items-center gap-2.5 text-xs font-bold text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] uppercase tracking-wider">
                <Trophy className="w-4 h-4" aria-hidden="true" />
                <span>{t('level.title')}</span>
              </div>
              <button
                type="button"
                onClick={() => { setRoadmapTab('levels'); setShowRoadmapModal(true); }}
                className="text-xs font-bold text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] hover:opacity-80 inline-flex items-center gap-1 cursor-pointer transition-opacity"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>Perks &amp; Appearance Roadmap</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex items-center gap-4">
              <div
                className="w-16 h-16 rounded-2xl bg-arvdoul-gradient flex flex-col items-center justify-center text-onmedia shadow-lg shrink-0 tabular-nums"
                aria-label={`${t('level.level')} ${levelInfo.level}`}
              >
                <span className="text-2xl font-black leading-none">{levelInfo.level}</span>
                <span className="text-[9px] uppercase tracking-wider opacity-80">{t('level.level')}</span>
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-black text-lg leading-tight">{levelInfo.title}</p>
                <p className="text-xs text-arv-ink-muted mt-0.5 tabular-nums">
                  {levelInfo.isMaxLevel
                    ? t('level.maxLevel')
                    : t('level.xpToNext', { xp: levelInfo.xpToNext })}
                </p>
                <div
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(levelInfo.progress)}
                  aria-label={`${t('level.progress')} ${Math.round(levelInfo.progress)}%`}
                  className="mt-2 h-2 rounded-full bg-arv-surface-secondary dark:bg-white/10 overflow-hidden"
                >
                  <div
                    className="h-full bg-arvdoul-gradient rounded-full transition-all duration-500"
                    style={{ width: `${levelInfo.progress}%` }}
                  />
                </div>
                <p className="text-[11px] text-arv-ink-muted mt-1 tabular-nums">
                  {levelInfo.isMaxLevel
                    ? t('level.maxLevelDesc')
                    : t('level.xpProgress', {
                        xp: Math.round(levelInfo.xpIntoLevel),
                        // `nextLevelXp` is an absolute total; the numerator is
                        // relative, so the level span is the honest denominator.
                        next: levelInfo.nextLevelXp - levelInfo.currentLevelXp,
                      })}
                </p>
              </div>
              <div className="text-right shrink-0 hidden sm:block">
                <p className="text-[10px] uppercase tracking-wider text-arv-ink-muted">{t('level.rewardsEarned')}</p>
                <p className="font-black text-[var(--arv-warning)] dark:text-[var(--arv-warning)] text-lg tabular-nums inline-flex items-center justify-end gap-1">
                  <span>+{getLifetimeRewards(levelInfo.level)}</span>
                  <Coins className="w-4 h-4" aria-hidden="true" />
                </p>
              </div>
            </div>

            {/* Active Unlocked Perks */}
            <div className="mt-4 flex flex-wrap gap-2">
              {getPerksForLevel(levelInfo.level).map((perk) => (
                <span
                  key={perk.title}
                  title={perk.description}
                  className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-arv-surface-inset dark:bg-white/5 border border-arv-line dark:border-white/10 text-arv-ink inline-flex items-center gap-1.5"
                >
                  <Sparkles className="w-3 h-3 text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] shrink-0" aria-hidden="true" />
                  <span>{perk.title}</span>
                </span>
              ))}
              {getPerksForLevel(levelInfo.level).length === 0 && (
                <p className="text-xs text-arv-ink-muted">{t('level.noPerksYet')}</p>
              )}
            </div>

            {/* Level Appearance Unlocks Tracker */}
            <div className="mt-4 pt-3 border-t border-arv-line dark:border-white/10 flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] uppercase tracking-wider">
                  Standing &amp; Appearance Unlocks
                </span>
                <span className="text-[10px] text-arv-ink-muted font-mono tabular-nums">
                  Level {levelInfo.level} of 100
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {(() => {
                  const gates = LEVEL_GATES;
                  return (
                    <>
                      <span className={cn(
                        "px-2.5 py-1 rounded-full text-[11px] font-semibold border flex items-center gap-1.5 tabular-nums",
                        levelInfo.level >= gates.verifiedPriority
                          ? "bg-[color-mix(in_srgb,var(--arv-info)_15%,transparent)] border-[color-mix(in_srgb,var(--arv-info)_30%,transparent)] text-[var(--arv-info)] dark:text-[var(--arv-info)]"
                          : "bg-arv-surface-inset dark:bg-white/5 border-arv-line dark:border-white/10 text-arv-ink-secondary"
                      )}>
                        <Check className="w-3 h-3 shrink-0" aria-hidden="true" />
                        <span>Top Creator Standing {levelInfo.level < gates.verifiedPriority && `• Unlocks Lvl ${gates.verifiedPriority}`}</span>
                      </span>
                    </>
                  );
                })()}
              </div>
            </div>
          </section>
        )}

        {/* ============ ACCOUNT & IDENTITY ============ */}
        <Section id="settings-account" icon={User} title={t('settings.accountSection')}>
          <NavRow icon={User} label={t('settings.editProfile')} description={t('settings.editProfileDesc')} onClick={() => navigate('/profile/edit')} />
          <NavRow icon={ShieldCheck} label={t('settings.securityPassword')} description={t('settings.securityPasswordDesc')} onClick={() => navigate('/reset-password')} />
          <NavRow
            icon={Lock}
            label={mfaFactors.length > 0 ? t('settings.mfaEnabled') : t('settings.mfaTitle')}
            description={t('settings.mfaDesc')}
            onClick={() => { setMfaEnroll(null); setMfaCode(''); setShowMfaDialog(true); }}
          />
          <NavRow
            icon={ShieldCheck}
            label="Connected Sign-In Methods"
            description="Link Apple, view connected providers, and manage sign-in access"
            onClick={handleOpenProvidersDialog}
          />
          <NavRow
            icon={Monitor}
            label="Active Devices & Sessions"
            description="Review signed-in devices and sign out everywhere"
            onClick={handleOpenDevicesDialog}
          />
          <NavRow icon={DollarSign} label={t('settings.wallet')} description={t('settings.walletDesc')} onClick={() => navigate('/wallet')} />
          <NavRow icon={Activity} label={t('settings.dataUsage')} description={t('settings.dataUsageDesc')} onClick={() => navigate('/settings/data-usage')} />
        </Section>

        {/* ============ APPEARANCE ============ */}
        <Section id="settings-appearance" icon={Sparkles} title={t('settings.appearanceSection')}>
          <div className="w-full py-3.5 flex items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              {isDark ? <Moon className="w-4 h-4 mt-0.5 text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]" aria-hidden="true" /> : <Sun className="w-4 h-4 mt-0.5 text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]" aria-hidden="true" />}
              <div>
                <p className="font-bold text-sm">{t('settings.theme')}</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">{isDark ? t('settings.themeDark') : t('settings.themeLight')}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={toggleThemeSafe}
              className="px-3 py-1.5 rounded-full text-xs font-semibold bg-arvdoul-gradient text-onmedia shadow min-h-[36px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            >
              {isDark ? t('settings.switchLight') : t('settings.switchDark')}
            </button>
          </div>

          <ToggleRow
            icon={Activity}
            label={t('settings.reduceMotion')}
            description={t('settings.reduceMotionDesc')}
            checked={settings.appearance.reduceMotion}
            onChange={handleReduceMotion}
          />

          <div className="w-full py-3.5">
            <div className="flex items-start gap-3 mb-2">
              <Languages className="w-4 h-4 mt-0.5 text-[var(--arv-brand-violet)]" aria-hidden="true" />
              <div>
                <p className="font-bold text-sm">{t('settings.language')}</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">{t('settings.languageDesc')}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 pl-7" role="group" aria-label={t('settings.language')}>
              {SUPPORTED_LOCALES.map((locale) => (
                <OptionPill
                  key={locale.code}
                  label={locale.label}
                  active={i18n.language?.startsWith(locale.code) || settings.appearance.language === locale.code}
                  onClick={() => handleLanguage(locale.code)}
                />
              ))}
            </div>
          </div>
        </Section>

        {/* ============ NOTIFICATIONS ============ */}
        <Section id="settings-notifications" icon={Bell} title={t('settings.notificationsSection')}>
          <ToggleRow icon={Bell} label={t('settings.pushNotifs')} checked={settings.notifications.push} onChange={(v) => handleNotificationChannel('notifications.push', v)} />
          <ToggleRow icon={Volume2} label={t('settings.soundFx')} checked={settings.notifications.soundFx} onChange={(v) => updateSetting('notifications.soundFx', v)} />
          <div className="py-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-bold text-sm">Alert Diagnostics</p>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">Verify alert chimes and background push delivery on this device.</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const ok = testNotificationSound('notification');
                  if (ok) toast.success('Alert sound played');
                  else toast.info('Sound effects are disabled or audio is blocked.');
                }}
                className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border border-gray-200 dark:border-white/15 hover:bg-gray-100 dark:hover:bg-white/10 transition-colors cursor-pointer"
              >
                Test Sound
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const { default: notificationsService } = await import('../services/notificationsService.js');
                    const res = await notificationsService.sendTestPush(uid);
                    if (res?.via === 'edge' && (Number(res?.activeDeviceCount || 0) > 0 || res?.pushQueued) && res?.fcmConfigured !== false) {
                      toast.success(
                        res.pushDispatchedNow
                          ? 'Test push delivered to your registered device.'
                          : 'Test push queued for delivery to your registered device.'
                      );
                    } else if (res?.via === 'edge' && res?.fcmConfigured === false) {
                      toast.info('In-app test created, but server FCM credentials (FIREBASE_SERVICE_ACCOUNT_JSON) are not configured yet.');
                    } else if (res?.registrationReason === 'vapid-key-missing') {
                      toast.info('Enable browser permission and configure VITE_FIREBASE_VAPID_KEY for background Web Push.');
                    } else if (res?.success) {
                      toast.success('Local alert chime & browser check verified.');
                    } else {
                      toast.info('Sign in and allow notifications to test device push delivery.');
                    }
                  } catch (err) {
                    toast.error(err?.message || 'Push test failed.');
                  }
                }}
                className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold text-white bg-arvdoul-gradient transition-opacity hover:opacity-95 cursor-pointer"
              >
                Test Push
              </button>
            </div>
          </div>
          <ToggleRow
            icon={BellOff}
            label={t('settings.doNotDisturb')}
            description={dnd.error || (dnd.enabled ? t('settings.doNotDisturbOn') : t('settings.doNotDisturbDesc'))}
            checked={dnd.enabled}
            disabled={dnd.loading || dndBusy || Boolean(dnd.error)}
            onChange={handleToggleDnd}
          />
          <ToggleRow
            icon={MessageSquare}
            label="Direct messages"
            description="Alerts for new one-to-one messages"
            checked={settings?.notifications?.directMessages !== false}
            onChange={(v) => handleNotificationCategory('directMessages', v)}
          />
          <ToggleRow
            icon={MessageSquare}
            label={t('settings.messagePreview')}
            description={t('settings.messagePreviewDesc')}
            checked={settings?.notifications?.messagePreview !== false}
            onChange={(v) => handleNotificationCategory('messagePreview', v)}
          />
          <ToggleRow
            icon={Users}
            label="Group messages"
            description="Alerts for group chats and spaces"
            checked={settings?.notifications?.groupMessages !== false}
            onChange={(v) => handleNotificationCategory('groupMessages', v)}
          />
          <ToggleRow
            icon={AtSign}
            label="Mentions & replies"
            description="When someone mentions or replies to you"
            checked={settings?.notifications?.mentions !== false}
            onChange={(v) => handleNotificationCategory('mentions', v)}
          />
          <ToggleRow
            icon={Heart}
            label="Likes & reactions"
            description="When someone likes or reacts to your posts and Vibes"
            checked={settings?.notifications?.likes !== false}
            onChange={(v) => handleNotificationCategory('likes', v)}
          />
          <ToggleRow
            icon={UserPlus}
            label="New followers & requests"
            description="New followers, follow requests, and accepted connections"
            checked={settings?.notifications?.followers !== false}
            onChange={(v) => handleNotificationCategory('followers', v)}
          />
          <ToggleRow
            icon={Phone}
            label="Incoming calls"
            description="Voice and video call alerts"
            checked={settings?.notifications?.callNotifications !== false}
            onChange={(v) => handleNotificationCategory('callNotifications', v)}
          />
          <ToggleRow
            icon={Gift}
            label="Coins & gifts received"
            description="Tips, patronage, and coin transfers"
            checked={settings?.notifications?.giftNotifications !== false}
            onChange={(v) => handleNotificationCategory('giftNotifications', v)}
          />
          <ToggleRow
            icon={Users}
            label="Community activity"
            description="New discussions and replies in your communities"
            checked={settings?.notifications?.communityActivity !== false}
            onChange={(v) => handleNotificationCategory('communityActivity', v)}
          />
          <ToggleRow
            icon={Bell}
            label="Community announcements"
            description="Pinned broadcasts from community admins"
            checked={settings?.notifications?.communityAnnouncements !== false}
            onChange={(v) => handleNotificationCategory('communityAnnouncements', v)}
          />
          <ToggleRow
            icon={Calendar}
            label="Events & reminders"
            description="Upcoming live streams and community events"
            checked={settings?.notifications?.eventNotifications !== false}
            onChange={(v) => handleNotificationCategory('eventNotifications', v)}
          />
          <ToggleRow
            icon={Sparkles}
            label="Creator requests"
            description="Collaboration invites and creator verification updates"
            checked={settings?.notifications?.creatorRequests !== false}
            onChange={(v) => handleNotificationCategory('creatorRequests', v)}
          />
          <ToggleRow
            icon={Crown}
            label="Royal & civic announcements"
            description="Platform governance notices and civic rank milestones"
            checked={settings?.notifications?.royalAnnouncements !== false}
            onChange={(v) => handleNotificationCategory('royalAnnouncements', v)}
          />
        </Section>

        {/* ============ PRIVACY & AUDIENCE GOVERNANCE ============ */}
        <Section id="settings-privacy" icon={Shield} title={t('settings.privacySection')}>
          <ToggleRow
            icon={Eye}
            label={t('settings.privateProfile')}
            description={t('settings.privateProfileDesc')}
            checked={profileIsPrivate}
            onChange={handleToggleProfilePrivate}
          />

          <ToggleRow
            icon={Activity}
            label="Share crash reports & usage data"
            description="Sends redacted crash reports and anonymous performance metrics. Off keeps both on this device only."
            checked={settings?.privacy?.shareUsageData !== false}
            onChange={(value) => updateSetting('privacy.shareUsageData', value)}
          />

          <NavRow
            icon={ShieldOff}
            label="Blocked & muted accounts"
            description="Review or lift the accounts you have blocked, muted, or restricted"
            onClick={() => navigate('/settings/blocked')}
          />

          <SettingsConsentRow />

          {/* Granular Scope Selectors */}
          <div className="w-full py-3.5 space-y-4 border-t border-arv-line dark:border-white/5">
            <p className="text-xs font-bold uppercase tracking-wider text-[var(--arv-brand-violet)]">Audience &amp; Visibility Permissions</p>

            {/* Profile Discovery Scope */}
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <p className="font-bold text-sm">Profile Discovery</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">Who can view your full bio and public identity card</p>
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Profile Discovery visibility">
                {[
                  { id: VISIBILITY_SCOPES.EVERYONE, label: 'Everyone' },
                  { id: VISIBILITY_SCOPES.FOLLOWERS, label: 'Followers' },
                  { id: VISIBILITY_SCOPES.CONNECTIONS, label: 'Connections' },
                  { id: VISIBILITY_SCOPES.ONLY_ME, label: 'Only Me' }
                ].map((s) => (
                  <OptionPill
                    key={s.id}
                    label={s.label}
                    active={(profilePrivacy.profileInfo || VISIBILITY_SCOPES.EVERYONE) === s.id}
                    onClick={() => handleUpdateProfilePrivacyScopes({ profileInfo: s.id })}
                  />
                ))}
              </div>
            </div>

            {/* Live Presence Scope */}
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <p className="font-bold text-sm">Live Online Presence</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">Who can see when you are active on the platform</p>
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Live Online Presence visibility">
                {[
                  { id: VISIBILITY_SCOPES.EVERYONE, label: 'Everyone' },
                  { id: VISIBILITY_SCOPES.FOLLOWERS, label: 'Followers' },
                  { id: VISIBILITY_SCOPES.CONNECTIONS, label: 'Connections' },
                  { id: VISIBILITY_SCOPES.ONLY_ME, label: 'Nobody' }
                ].map((s) => (
                  <OptionPill
                    key={s.id}
                    label={s.label}
                    active={(profilePrivacy.presence || VISIBILITY_SCOPES.FOLLOWERS) === s.id}
                    onClick={() => handleUpdateProfilePrivacyScopes({ presence: s.id })}
                  />
                ))}
              </div>
            </div>

            {/* Social Graph Scope */}
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <p className="font-bold text-sm">Followers &amp; Following List</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">Who can inspect your follower and following social graph</p>
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Followers and Following List visibility">
                {[
                  { id: VISIBILITY_SCOPES.EVERYONE, label: 'Everyone' },
                  { id: VISIBILITY_SCOPES.FOLLOWERS, label: 'Followers' },
                  { id: VISIBILITY_SCOPES.CONNECTIONS, label: 'Connections' },
                  { id: VISIBILITY_SCOPES.ONLY_ME, label: 'Only Me' }
                ].map((s) => (
                  <OptionPill
                    key={s.id}
                    label={s.label}
                    active={(profilePrivacy.followersList || VISIBILITY_SCOPES.EVERYONE) === s.id}
                    onClick={() => handleUpdateProfilePrivacyScopes({
                      followersList: s.id,
                      followingList: s.id,
                    })}
                  />
                ))}
              </div>
            </div>

            {/* Civic Standing & Badges Scope */}
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <p className="font-bold text-sm">Civic Badges &amp; Milestones</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">Who can view your earned badges, level, and accomplishments</p>
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Civic Badges and Milestones visibility">
                {[
                  { id: VISIBILITY_SCOPES.EVERYONE, label: 'Everyone' },
                  { id: VISIBILITY_SCOPES.FOLLOWERS, label: 'Followers' },
                  { id: VISIBILITY_SCOPES.CONNECTIONS, label: 'Connections' },
                  { id: VISIBILITY_SCOPES.ONLY_ME, label: 'Only Me' }
                ].map((s) => (
                  <OptionPill
                    key={s.id}
                    label={s.label}
                    active={(profilePrivacy.activity || VISIBILITY_SCOPES.EVERYONE) === s.id}
                    onClick={() => handleUpdateProfilePrivacyScopes({
                      activity: s.id,
                      achievements: s.id,
                    })}
                  />
                ))}
              </div>
            </div>

            {/* Custom Links Scope */}
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <p className="font-bold text-sm">Custom Links</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">Who can view your curated portfolio and external links</p>
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Custom Links visibility">
                {[
                  { id: VISIBILITY_SCOPES.EVERYONE, label: 'Everyone' },
                  { id: VISIBILITY_SCOPES.FOLLOWERS, label: 'Followers' },
                  { id: VISIBILITY_SCOPES.CONNECTIONS, label: 'Connections' },
                  { id: VISIBILITY_SCOPES.ONLY_ME, label: 'Only Me' }
                ].map((s) => (
                  <OptionPill
                    key={s.id}
                    label={s.label}
                    active={(profilePrivacy.links || VISIBILITY_SCOPES.EVERYONE) === s.id}
                    onClick={() => handleUpdateProfilePrivacyScopes({ links: s.id })}
                  />
                ))}
              </div>
            </div>

            {/* Civic Titles Scope */}
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <p className="font-bold text-sm">Civic Titles</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">Who can view your earned civic titles and heraldic provenance</p>
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Civic Titles visibility">
                {[
                  { id: VISIBILITY_SCOPES.EVERYONE, label: 'Everyone' },
                  { id: VISIBILITY_SCOPES.FOLLOWERS, label: 'Followers' },
                  { id: VISIBILITY_SCOPES.CONNECTIONS, label: 'Connections' },
                  { id: VISIBILITY_SCOPES.ONLY_ME, label: 'Only Me' }
                ].map((s) => (
                  <OptionPill
                    key={s.id}
                    label={s.label}
                    active={(profilePrivacy.titles || VISIBILITY_SCOPES.EVERYONE) === s.id}
                    onClick={() => handleUpdateProfilePrivacyScopes({ titles: s.id })}
                  />
                ))}
              </div>
            </div>

            {/* Communities & Collections Scope */}
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <p className="font-bold text-sm">Communities &amp; Collections</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">Who can inspect your communities and saved collections</p>
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Communities and Collections visibility">
                {[
                  { id: VISIBILITY_SCOPES.EVERYONE, label: 'Everyone' },
                  { id: VISIBILITY_SCOPES.FOLLOWERS, label: 'Followers' },
                  { id: VISIBILITY_SCOPES.CONNECTIONS, label: 'Connections' },
                  { id: VISIBILITY_SCOPES.ONLY_ME, label: 'Only Me' }
                ].map((s) => (
                  <OptionPill
                    key={s.id}
                    label={s.label}
                    active={(profilePrivacy.communities || VISIBILITY_SCOPES.EVERYONE) === s.id}
                    onClick={() => handleUpdateProfilePrivacyScopes({
                      communities: s.id,
                      collections: s.id,
                    })}
                  />
                ))}
              </div>
            </div>

            {/* Large Coin Treasury Privacy Card */}
            <div className="flex items-center justify-between gap-3 flex-wrap pt-1">
              <div>
                <p className="font-bold text-sm">Large Coin Treasury Card Display</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">Showcase total coin treasury proudly or keep confidential</p>
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Large Coin Treasury Card Display">
                {[
                  { id: VISIBILITY_SCOPES.ONLY_ME, label: 'Only Me (Confidential)' },
                  { id: VISIBILITY_SCOPES.CONNECTIONS, label: 'Connections' },
                  { id: VISIBILITY_SCOPES.EVERYONE, label: 'Public Showcase' }
                ].map((s) => (
                  <OptionPill
                    key={s.id}
                    label={s.label}
                    active={(profilePrivacy.economicStatus || VISIBILITY_SCOPES.ONLY_ME) === s.id}
                    onClick={() => handleUpdateProfilePrivacyScopes({ economicStatus: s.id })}
                  />
                ))}
              </div>
            </div>

            {/* Creator Suite Scope (creatorInfo) */}
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <p className="font-bold text-sm">Creator Suite</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">Who can see your creator discipline, business contact and patronage note</p>
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Creator Suite visibility">
                {[
                  { id: VISIBILITY_SCOPES.EVERYONE, label: 'Everyone' },
                  { id: VISIBILITY_SCOPES.FOLLOWERS, label: 'Followers' },
                  { id: VISIBILITY_SCOPES.CONNECTIONS, label: 'Connections' },
                  { id: VISIBILITY_SCOPES.ONLY_ME, label: 'Only Me' }
                ].map((s) => (
                  <OptionPill
                    key={s.id}
                    label={s.label}
                    active={(profilePrivacy.creatorInfo || VISIBILITY_SCOPES.EVERYONE) === s.id}
                    onClick={() => handleUpdateProfilePrivacyScope('creatorInfo', s.id)}
                  />
                ))}
              </div>
            </div>

          </div>

          <div className="w-full py-3.5">
            <div className="flex items-start gap-3 mb-2">
              <Lock className="w-4 h-4 mt-0.5 text-[var(--arv-brand-violet)]" aria-hidden="true" />
              <div>
                <p className="font-bold text-sm">{t('settings.allowDMs')}</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">Who can initiate direct messages with you</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 pl-7" role="group" aria-label={t('settings.allowDMs')}>
              {['everyone', 'friends', 'none'].map((opt) => (
                <OptionPill
                  key={opt}
                  label={t(`settings.dmOption.${opt}`)}
                  active={(settings?.privacy?.allowDMs ?? 'everyone') === opt}
                  onClick={() => updateSetting('privacy.allowDMs', opt)}
                />
              ))}
            </div>
          </div>

          <div className="w-full py-3.5">
            <div className="flex items-start gap-3 mb-2">
              <Phone className="w-4 h-4 mt-0.5 text-[var(--arv-brand-violet)]" aria-hidden="true" />
              <div>
                <p className="font-bold text-sm">Who can call you</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">Control voice and video call invitations</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 pl-7" role="group" aria-label="Who can call you">
              {[
                { id: 'everyone', label: 'Everyone' },
                { id: 'followers', label: 'Followers' },
                { id: 'friends', label: 'Friends' },
                { id: 'none', label: 'No one' },
              ].map((opt) => (
                <OptionPill
                  key={opt.id}
                  label={opt.label}
                  active={(settings?.privacy?.whoCanCall ?? 'everyone') === opt.id}
                  onClick={() => updateSetting('privacy.whoCanCall', opt.id)}
                />
              ))}
            </div>
          </div>

          <div className="w-full py-3.5">
            <div className="flex items-start gap-3 mb-2">
              <Users className="w-4 h-4 mt-0.5 text-[var(--arv-brand-violet)]" aria-hidden="true" />
              <div>
                <p className="font-bold text-sm">Who can add you to groups</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">Control who can invite you directly into group chats</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 pl-7" role="group" aria-label="Who can add you to groups">
              {[
                { id: 'everyone', label: 'Everyone' },
                { id: 'followers', label: 'Followers' },
                { id: 'friends', label: 'Friends' },
                { id: 'none', label: 'No one' },
              ].map((opt) => (
                <OptionPill
                  key={opt.id}
                  label={opt.label}
                  active={(settings?.privacy?.whoCanAddToGroups ?? 'everyone') === opt.id}
                  onClick={() => updateSetting('privacy.whoCanAddToGroups', opt.id)}
                />
              ))}
            </div>
          </div>

          <div className="w-full py-3.5">
            <div className="flex items-start gap-3 mb-2">
              <Gift className="w-4 h-4 mt-0.5 text-[var(--arv-brand-violet)]" aria-hidden="true" />
              <div>
                <p className="font-bold text-sm">Who can send you gifts</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">Choose who can send coin tips and virtual gifts</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 pl-7" role="group" aria-label="Who can send you gifts">
              {[
                { id: 'everyone', label: 'Everyone' },
                { id: 'friends', label: 'Friends' },
                { id: 'none', label: 'No one' },
              ].map((opt) => (
                <OptionPill
                  key={opt.id}
                  label={opt.label}
                  active={(settings?.privacy?.whoCanSendGifts ?? 'everyone') === opt.id}
                  onClick={() => updateSetting('privacy.whoCanSendGifts', opt.id)}
                />
              ))}
            </div>
          </div>
        </Section>

        {/* ============ VIBES & STORIES ============ */}
        <Section id="settings-vibes" icon={Sparkles} title="Vibes">
          <ToggleRow
            icon={Sparkles}
            label="Save expired Vibes to Archive"
            description="Automatically store published Vibes in your private Archive after 24 hours"
            checked={settings?.vibes?.autoArchive !== false}
            onChange={(v) => updateSetting('vibes.autoArchive', v)}
          />

          <NavRow
            icon={Sparkles}
            label="Vibes Archive & Highlights"
            description="Manage saved Vibes and profile Highlights collections"
            onClick={() => navigate('/vibes?archive=open')}
          />

          <div className="w-full py-3.5">
            <p className="font-bold text-sm">Who can react to your Vibes</p>
            <p className="text-xs text-arv-ink-muted mt-0.5 mb-2">Control emoji and reaction interactions on your Vibes</p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Who can react to your Vibes">
              {VIBE_POLICY_SCOPE_OPTIONS.map((opt) => (
                <OptionPill
                  key={opt.id}
                  label={opt.shortLabel}
                  active={(settings?.vibes?.whoCanReact ?? VIBE_POLICY_SCOPES.EVERYONE) === opt.id}
                  onClick={() => updateSetting('vibes.whoCanReact', opt.id)}
                />
              ))}
            </div>
          </div>

          <div className="w-full py-3.5">
            <p className="font-bold text-sm">Who can reply to your Vibes</p>
            <p className="text-xs text-arv-ink-muted mt-0.5 mb-2">Choose who can send direct replies from a Vibe</p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Who can reply to your Vibes">
              {VIBE_POLICY_SCOPE_OPTIONS.map((opt) => (
                <OptionPill
                  key={opt.id}
                  label={opt.shortLabel}
                  active={(settings?.vibes?.whoCanReply ?? VIBE_POLICY_SCOPES.EVERYONE) === opt.id}
                  onClick={() => updateSetting('vibes.whoCanReply', opt.id)}
                />
              ))}
            </div>
          </div>

          <div className="w-full py-3.5">
            <p className="font-bold text-sm">Who can share your Vibes</p>
            <p className="text-xs text-arv-ink-muted mt-0.5 mb-2">Control resharing and forwarding to chats or feeds</p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Who can share your Vibes">
              {VIBE_POLICY_SCOPE_OPTIONS.map((opt) => (
                <OptionPill
                  key={opt.id}
                  label={opt.shortLabel}
                  active={(settings?.vibes?.whoCanShare ?? VIBE_POLICY_SCOPES.FOLLOWERS) === opt.id}
                  onClick={() => updateSetting('vibes.whoCanShare', opt.id)}
                />
              ))}
            </div>
          </div>

          <div className="w-full py-3.5">
            <p className="font-bold text-sm">Who can send gifts on your Vibes</p>
            <p className="text-xs text-arv-ink-muted mt-0.5 mb-2">Patronage gifts sent while viewing your Vibes</p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Who can send gifts on your Vibes">
              {VIBE_POLICY_SCOPE_OPTIONS.map((opt) => (
                <OptionPill
                  key={opt.id}
                  label={opt.shortLabel}
                  active={(settings?.vibes?.whoCanSendGifts ?? VIBE_POLICY_SCOPES.EVERYONE) === opt.id}
                  onClick={() => updateSetting('vibes.whoCanSendGifts', opt.id)}
                />
              ))}
            </div>
          </div>

          <ToggleRow
            icon={Eye}
            label="Show Vibe reaction breakdown"
            description="Display reaction counts and details on your Vibes"
            checked={settings?.vibes?.showReactionDetails !== false}
            onChange={(v) => updateSetting('vibes.showReactionDetails', v)}
          />
          <ToggleRow
            icon={Activity}
            label="Show Vibe viewer activity"
            description="Track and display who viewed your active Vibes"
            checked={settings?.vibes?.showViewingActivity !== false}
            onChange={(v) => updateSetting('vibes.showViewingActivity', v)}
          />
          <ToggleRow
            icon={Bell}
            label="Vibe activity notifications"
            description="Alerts for Vibe replies, mentions, and reactions"
            checked={settings?.vibes?.vibeNotifications !== false}
            onChange={(v) => updateSetting('vibes.vibeNotifications', v)}
          />
          <ToggleRow
            icon={Gift}
            label="Vibe gift notifications"
            description="Alerts when someone sends a gift on a Vibe"
            checked={settings?.vibes?.giftNotifications !== false}
            onChange={(v) => updateSetting('vibes.giftNotifications', v)}
          />
        </Section>

        {/* ============ MESSAGING & MEDIA ============ */}
        <Section id="settings-messaging" icon={MessageSquare} title="Messaging & Media">
          <ToggleRow
            icon={MessageSquare}
            label="Enter key sends message"
            description="Press Enter to send on desktop (Shift+Enter adds a new line)"
            checked={settings?.messaging?.enterToSend !== false}
            onChange={(v) => updateSetting('messaging.enterToSend', v)}
          />

          <div className="w-full py-3.5">
            <p className="font-bold text-sm">Media auto-prefetch</p>
            <p className="text-xs text-arv-ink-muted mt-0.5 mb-2">
              Control when images prefetch into the local media cache
            </p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Media auto-prefetch">
              {[
                { id: 'always', label: 'Always' },
                { id: 'wifi', label: 'Wi-Fi / Fast' },
                { id: 'never', label: 'Never' },
              ].map((opt) => (
                <OptionPill
                  key={opt.id}
                  label={opt.label}
                  active={(settings?.messaging?.mediaAutoDownload ?? 'always') === opt.id}
                  onClick={() => updateSetting('messaging.mediaAutoDownload', opt.id)}
                />
              ))}
            </div>
          </div>
        </Section>

        {/* ============ PLAYBACK ============ */}
        <Section id="settings-playback" icon={Video} title={t('settings.playbackSection')}>
          <ToggleRow icon={Video} label={t('settings.autoPlay')} checked={settings.playback.autoPlayVideos} onChange={(v) => updateSetting('playback.autoPlayVideos', v)} />
        </Section>

        {/* ============ DATA & CACHE ============ */}
        <Section id="settings-data" icon={Database} title={t('settings.dataSection')}>
          <ToggleRow
            icon={Gauge}
            label={t('settings.liteMode')}
            description={t('settings.liteModeDesc')}
            checked={liteMode}
            onChange={handleLiteMode}
          />
          {deviceCaps.isLowEndDevice && !liteMode && (
            <p className="px-1 pb-2 -mt-1 text-xs text-[var(--arv-warning)] dark:text-[var(--arv-warning)]">
              {t('settings.liteModeRecommended')}
            </p>
          )}
          <button type="button" onClick={handleClearCache} className="w-full py-3.5 flex items-center justify-between text-left group">
            <div className="flex items-start gap-3">
              <RefreshCw className="w-4 h-4 mt-0.5 text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)]" aria-hidden="true" />
              <div>
                <p className="font-bold text-sm group-hover:text-arvdoul-purple dark:group-hover:text-[var(--arv-brand-violet)] transition-colors">{t('settings.clearCache')}</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">{t('settings.clearCacheDesc')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-arv-ink-muted group-hover:translate-x-1 transition-transform" aria-hidden="true" />
          </button>
          <NavRow icon={Info} label={t('settings.about')} description="Arvdoul platform overview & safety" onClick={() => navigate('/about')} />
          <NavRow icon={Shield} label="Privacy Policy & Terms" description="Review Privacy Policy, Terms of Service & Cookie disclosures" onClick={() => navigate('/privacy')} />
          <NavRow icon={MessageSquare} label="Contact & Support" description="Reach Arvdoul support or privacy compliance" onClick={() => navigate('/contact')} />
        </Section>

        {/* ============ DANGER ZONE ============ */}
        <Section id="settings-danger" icon={AlertTriangle} title={t('settings.dangerSection')}>
          <button type="button" onClick={handleLogout} className="w-full py-3.5 flex items-center justify-between text-left group">
            <div className="flex items-start gap-3">
              <LogOut className="w-4 h-4 mt-0.5 text-[var(--arv-warning)] dark:text-[var(--arv-warning)]" aria-hidden="true" />
              <div>
                <p className="font-bold text-sm text-[var(--arv-warning)] dark:text-[var(--arv-warning)] group-hover:text-[var(--arv-warning)] dark:group-hover:text-[var(--arv-warning)] transition-colors">{t('settings.signOut')}</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">{t('settings.signOutDesc')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-arv-ink-muted group-hover:translate-x-1 transition-transform" aria-hidden="true" />
          </button>
          <button type="button" onClick={() => setShowDeleteConfirm(true)} className="w-full py-3.5 flex items-center justify-between text-left group">
            <div className="flex items-start gap-3">
              <Trash2 className="w-4 h-4 mt-0.5 text-[var(--arv-error)] dark:text-[var(--arv-error)]" aria-hidden="true" />
              <div>
                <p className="font-bold text-sm text-[var(--arv-error)] dark:text-[var(--arv-error)] group-hover:text-[var(--arv-error)] dark:group-hover:text-[var(--arv-error)] transition-colors">{t('settings.deleteAccount')}</p>
                <p className="text-xs text-arv-ink-muted mt-0.5">{t('settings.deleteAccountDesc')}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-arv-ink-muted group-hover:translate-x-1 transition-transform" aria-hidden="true" />
          </button>
        </Section>
      </main>

      {/* Delete account confirmation (accessible Dialog) */}
      <Dialog isOpen={showDeleteConfirm} onClose={() => setShowDeleteConfirm(false)} title={t('settings.deleteAccount')} size="sm">
        <div className="space-y-4">
          <div className="flex items-start gap-3 p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-error)_20%,transparent)]">
            <AlertTriangle className="w-5 h-5 text-[var(--arv-error)] dark:text-[var(--arv-error)] shrink-0" aria-hidden="true" />
            <p className="text-sm text-arv-ink-secondary">{t('settings.deleteWarning')}</p>
          </div>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => setShowDeleteConfirm(false)}
              className="flex-1 py-2.5 rounded-xl text-sm font-semibold border border-arv-line dark:border-white/15 text-arv-ink-secondary hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/5 transition-colors min-h-[44px]"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={handleDeleteAccount}
              disabled={deleting}
              className="flex-1 py-2.5 rounded-xl text-sm font-bold bg-[var(--arv-error)] text-onmedia hover:bg-[var(--arv-error)] shadow-lg disabled:opacity-60 min-h-[44px]"
            >
              {deleting ? t('settings.deleting') : t('settings.confirmDelete')}
            </button>
          </div>
        </div>
      </Dialog>
      {/* Two-factor authentication (TOTP) */}
        <Dialog isOpen={showMfaDialog} onClose={() => { setShowMfaDialog(false); setMfaEnroll(null); setMfaCode(''); }} title={t('settings.mfaTitle')} size="sm">
          <MfaDialogBody
            loadFailed={mfaLoadFailed}
            factors={mfaFactors}
            enroll={mfaEnroll}
            code={mfaCode}
            onCodeChange={setMfaCode}
            busy={mfaBusy}
            onDisable={handleDisableMFA}
            onStart={handleStartMFAEnrollment}
            onConfirm={handleConfirmMFAEnrollment}
            t={t}
          />
        </Dialog>
      {/* Active Devices & Sessions */}
      <Dialog
        isOpen={showDevicesDialog}
        onClose={() => setShowDevicesDialog(false)}
        title="Active Devices & Sessions"
        size="md"
      >
        <div className="space-y-3">
          {devicesLoading ? (
            <div className="space-y-2.5">
              <Skeleton className="h-16 w-full rounded-2xl" />
              <Skeleton className="h-16 w-full rounded-2xl" />
            </div>
          ) : devicesError ? (
            <div className="p-3.5 rounded-2xl border border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-xs flex items-center justify-between gap-3">
              <span>{devicesError}</span>
              <button
                type="button"
                onClick={loadDeviceSessions}
                className="px-3 py-1.5 rounded-xl font-semibold bg-arvdoul-gradient text-onmedia shrink-0 min-h-[36px]"
              >
                Retry
              </button>
            </div>
          ) : deviceSessions.length === 0 ? (
            <p className="text-sm text-arv-ink-muted py-4 text-center">
              No registered device sessions found for this account yet.
            </p>
          ) : (
            <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
              {deviceSessions.map((session) => {
                const sid = session.deviceId || session.id;
                const isCurrent = Boolean(currentDeviceId && sid === currentDeviceId);
                const isMobile = /iphone|ipad|android/i.test(session.label || '');
                const DeviceIcon = isMobile ? Smartphone : Monitor;
                return (
                  <div
                    key={sid}
                    className={cn(
                      'p-3.5 rounded-2xl border flex items-center justify-between gap-3',
                      'bg-arv-surface-inset border-arv-line'
                    )}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-arvdoul-purple/15 text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] flex items-center justify-center shrink-0">
                        <DeviceIcon className="w-4 h-4" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <p className="text-sm font-bold truncate">{session.label || 'Web Session'}</p>
                          {isCurrent && (
                            <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--arv-success)] shrink-0">
                              This device
                            </span>
                          )}
                          {session.revoked && (
                            <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--arv-error)] shrink-0">
                              Revoked
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-arv-ink-muted truncate tabular-nums">
                          {session.platform || 'web'}
                          {session.lastSeenAt ? ` · Last active ${new Date(session.lastSeenAt).toLocaleString()}` : ''}
                        </p>
                      </div>
                    </div>
                    {!session.revoked && !isCurrent && (
                      <button
                        type="button"
                        onClick={() => handleRevokeDeviceSession(sid)}
                        disabled={revokingDeviceId === sid}
                        className="px-3 py-2 rounded-xl text-xs font-semibold text-[var(--arv-error)] border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] transition-colors disabled:opacity-50 min-h-[44px] shrink-0"
                      >
                        {revokingDeviceId === sid ? 'Removing…' : 'Forget'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <div className="pt-2 border-t border-arv-line dark:border-white/10">
            <p className="text-[11px] text-arv-ink-muted mb-2">
              Forget hides a device from this list only; Firebase cannot invalidate one device's refresh token. Use Sign out of all devices to revoke every session.
            </p>
            <button
              type="button"
              onClick={handleRevokeAllSessions}
              disabled={revokingAllSessions}
              className="w-full min-h-[44px] rounded-xl text-sm font-semibold text-[var(--arv-error)] border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] transition-colors disabled:opacity-50"
            >
              {revokingAllSessions ? 'Signing out everywhere…' : 'Sign out of all devices'}
            </button>
          </div>
        </div>
      </Dialog>
      {/* Connected Sign-In Methods (Apple linking & unlinking) */}
      <Dialog
        isOpen={showProvidersDialog}
        onClose={() => { setShowProvidersDialog(false); setNeedsRecentAuthAction(null); setProviderError(null); }}
        title="Connected Sign-In Methods"
        size="md"
      >
        <div className="space-y-4">
          <p className="text-xs text-arv-ink-muted leading-relaxed">
            Connect multiple ways to access your single Arvdoul account without creating duplicates.
          </p>

          {providerError && (
            <div className="p-3 rounded-xl border border-[color-mix(in_srgb,var(--arv-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] text-xs text-[var(--arv-warning)] dark:text-[var(--arv-warning)]" role="alert">
              {providerError}
            </div>
          )}

          <div className="space-y-2.5">
            {linkedProviders.map((prov) => {
              const id = prov.providerId;
              const label =
                id === 'apple.com'
                  ? 'Apple'
                  : id === 'google.com'
                    ? 'Google'
                    : id === 'password'
                      ? 'Email & Password'
                      : id === 'phone'
                        ? 'Phone'
                        : id;
              const detail = prov.isPrivateRelay
                ? `${prov.email} · Private Relay`
                : (prov.email || prov.phoneNumber || 'Connected');
              const canDisconnect = linkedProviders.length > 1;
              return (
                <div
                  key={id}
                  className={cn(
                    'p-3.5 rounded-2xl border flex items-center justify-between gap-3',
                    'bg-arv-surface-inset border-arv-line'
                  )}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-arvdoul-purple/15 text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] flex items-center justify-center shrink-0">
                      {id === 'apple.com' ? <AppleIcon size={18} /> : id === 'phone' ? <Phone className="w-4 h-4" /> : <ShieldCheck className="w-4 h-4" />}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold truncate">{label}</p>
                      <p className="text-xs text-arv-ink-muted truncate">{detail}</p>
                    </div>
                  </div>
                  {canDisconnect ? (
                    <button
                      type="button"
                      onClick={() => handleUnlinkProvider(id)}
                      disabled={providerBusy}
                      className="px-3 py-2 rounded-xl text-xs font-semibold text-[var(--arv-error)] border border-[color-mix(in_srgb,var(--arv-error)_30%,transparent)] hover:bg-[color-mix(in_srgb,var(--arv-error)_10%,transparent)] transition-colors disabled:opacity-50 min-h-[44px] shrink-0"
                    >
                      Disconnect
                    </button>
                  ) : (
                    <span className="text-[11px] font-semibold text-[var(--arv-success)] shrink-0">Primary</span>
                  )}
                </div>
              );
            })}
          </div>

          {!linkedProviders.some((p) => p.providerId === 'apple.com') && (
            <button
              type="button"
              onClick={handleLinkApple}
              disabled={providerBusy}
              className={cn(
                'w-full py-3 px-4 rounded-2xl text-sm font-bold flex items-center justify-center gap-2.5 min-h-[46px] transition-opacity disabled:opacity-60',
                'bg-[var(--arv-text-primary)] text-[var(--arv-canvas)] hover:opacity-90'
              )}
            >
              <AppleIcon size={18} />
              <span>{providerBusy ? 'Connecting Apple...' : 'Connect Apple Account'}</span>
            </button>
          )}

          {needsRecentAuthAction && (
            <div className={cn('p-3.5 rounded-2xl border space-y-3', 'bg-arv-surface-inset border-arv-line')}>
              <p className="text-xs font-semibold">Re-authenticate to complete this change</p>
              {linkedProviders.some((p) => p.providerId === 'password') && (
                <div className="space-y-2">
                  <input
                    type="password"
                    value={reauthPassword}
                    onChange={(e) => setReauthPassword(e.target.value)}
                    placeholder="Enter your current password"
                    aria-label="Current password"
                    className="w-full px-3 py-2.5 rounded-xl border border-arv-line dark:border-white/15 bg-white dark:bg-white/5 text-sm min-h-[44px]"
                  />
                  <button
                    type="button"
                    onClick={() => handleReauthAndRetry('password')}
                    disabled={providerBusy || !reauthPassword}
                    className="w-full py-2.5 rounded-xl text-xs font-bold bg-arvdoul-gradient text-onmedia disabled:opacity-50 min-h-[44px]"
                  >
                    Confirm Password &amp; Continue
                  </button>
                </div>
              )}
              {linkedProviders.some((p) => p.providerId === 'google.com') && (
                <button
                  type="button"
                  onClick={() => handleReauthAndRetry('google.com')}
                  disabled={providerBusy}
                  className="w-full py-2.5 rounded-xl text-xs font-bold border border-arv-line dark:border-white/15 hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/5 min-h-[44px]"
                >
                  Confirm with Google &amp; Continue
                </button>
              )}
              {linkedProviders.some((p) => p.providerId === 'apple.com') && (
                <button
                  type="button"
                  onClick={() => handleReauthAndRetry('apple.com')}
                  disabled={providerBusy}
                  className={cn(
                    'w-full py-2.5 px-4 rounded-xl text-xs font-bold flex items-center justify-center gap-2 min-h-[44px] transition-opacity disabled:opacity-60',
                    'bg-[var(--arv-text-primary)] text-[var(--arv-canvas)] hover:opacity-90'
                  )}
                >
                  <AppleIcon size={16} />
                  <span>Confirm with Apple &amp; Continue</span>
                </button>
              )}
              {!linkedProviders.some((p) => p.providerId === 'password' || p.providerId === 'google.com' || p.providerId === 'apple.com') && (
                <p className="text-xs text-arv-ink-muted leading-relaxed">
                  For your security, please sign out and sign back in with your primary method, then return here to update your connected sign-in methods.
                </p>
              )}
            </div>
          )}
        </div>
      </Dialog>
      {/* Interactive Level Perks & Appearance Roadmap Modal */}
      {showRoadmapModal && (
        <ProfileSystemRoadmapModal
          isOpen={showRoadmapModal}
          onClose={() => setShowRoadmapModal(false)}
          initialTab={roadmapTab}
          profile={storeProfile || { level: levelInfo?.level, experience: levelInfo?.currentLevelXp }}
          theme={theme}
          userId={uid}
        />
      )}
    </div>
  );
}

// Two-factor dialog body. Extracted so each state (status unavailable /
// enrolled / enrolling / idle) renders as its own branch instead of a nested
// ternary.
function MfaDialogBody({ loadFailed, factors, enroll, code, onCodeChange, busy, onDisable, onStart, onConfirm, t }) {
  if (loadFailed && factors.length === 0 && !enroll) {
    return (
      <div className="flex items-start gap-3 p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-warning)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-warning)_20%,transparent)]" role="alert">
        <AlertTriangle className="w-5 h-5 text-[var(--arv-warning)] shrink-0 mt-0.5" aria-hidden="true" />
        <p className="text-sm text-arv-ink-secondary">{t('settings.mfaStatusUnavailable')}</p>
      </div>
    );
  }
  if (factors.length > 0) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3 p-3 rounded-xl bg-[color-mix(in_srgb,var(--arv-success)_10%,transparent)] border border-[color-mix(in_srgb,var(--arv-success)_20%,transparent)]">
          <ShieldCheck className="w-5 h-5 text-[var(--arv-success)] shrink-0" aria-hidden="true" />
          <p className="text-sm text-arv-ink-secondary">{t('settings.mfaEnabled')}</p>
        </div>
        <button
          type="button"
          onClick={onDisable}
          disabled={busy}
          className="w-full py-2.5 rounded-xl text-sm font-bold bg-[var(--arv-error)] text-onmedia hover:bg-[var(--arv-error)] shadow-lg disabled:opacity-60 min-h-[44px]"
        >
          {t('settings.mfaDisable')}
        </button>
      </div>
    );
  }
  if (enroll) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-arv-ink-secondary">{t('settings.mfaScanHint')}</p>
        <div className="rounded-xl bg-arv-surface-inset dark:bg-white/5 border border-arv-line dark:border-white/10 p-3">
          <code className="block text-xs font-mono break-all select-all text-arv-ink">{enroll.secret}</code>
        </div>
        <div>
          <label htmlFor="mfa-code" className="block text-xs font-semibold mb-1 text-arv-ink-secondary">{t('settings.mfaCodeLabel')}</label>
          <input
            id="mfa-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => onCodeChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
            className="w-full px-3 py-2.5 rounded-xl border border-arv-line dark:border-white/15 bg-white dark:bg-white/5 text-arv-ink dark:text-onmedia tracking-[0.4em] text-center min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
            placeholder="000000"
          />
        </div>
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          className="w-full py-2.5 rounded-xl text-sm font-bold bg-arvdoul-gradient text-onmedia shadow-lg disabled:opacity-60 min-h-[44px]"
        >
          {t('settings.mfaVerify')}
        </button>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-arv-ink-secondary">{t('settings.mfaDesc')}</p>
      <button
        type="button"
        onClick={onStart}
        disabled={busy}
        className="w-full py-2.5 rounded-xl text-sm font-bold bg-arvdoul-gradient text-onmedia shadow-lg disabled:opacity-60 min-h-[44px]"
      >
        {t('settings.mfaEnable')}
      </button>
    </div>
  );
}

function SettingsConsentRow() {
  const { decision, openPreferences } = useConsent();
  return (
    <button
      type="button"
      onClick={openPreferences}
      className="w-full py-3.5 flex items-center justify-between text-left group min-h-[44px]"
    >
      <div className="flex items-start gap-3">
        <ShieldCheck className="w-4 h-4 mt-0.5 text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] shrink-0" aria-hidden="true" />
        <div>
          <p className="font-bold text-sm group-hover:text-arvdoul-purple dark:group-hover:text-[var(--arv-brand-violet)] transition-colors">
            Advertising &amp; Cookie Consent
          </p>
          <p className="text-xs text-arv-ink-muted mt-0.5">
            Current preference: {decision?.state || 'UNKNOWN'} · Manage or withdraw ad consent
          </p>
        </div>
      </div>
      <ChevronRight className="w-4 h-4 text-arv-ink-muted group-hover:translate-x-1 transition-transform shrink-0" aria-hidden="true" />
    </button>
  );
}

// Small local icon helper (avoids an extra import churn)

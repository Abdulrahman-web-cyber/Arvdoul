/**
 * Provides an enterprise-grade location configuration dialog:
 * - One-tap GPS auto-detection with reverse-geocoding (City, Country)
 * - Searchable curated global cities & territories
 * - Custom location text input
 * - Granular location privacy settings (Public, Country Only, Hidden)
 * - Live Firestore synchronization via userService
 *
 * @component
 */
import { logger as __log } from '../../utils/Logger.js';

import { memo, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { X, MapPin, Navigation, Search, Check, Shield, Loader2, Sparkles } from "lucide-react";
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { getUserService } from '../../services/userService';
import { useAppStore } from '../../store/appStore';
import { useProfileStore } from '../../store/profileStore';
import { BRAND_GRADIENT } from '../../design-system/tokens.js';
import { writeWarmProfile } from '../../utils/localContentCache.js';
import { PROFILE_CONSTRAINTS } from '../../config/profileContracts.js';
import { useLocationSearch } from '../../screens/CreatePost/useLocationSearch.js';
import { reverseGeocode } from '../../utils/nominatimClient.js';
import { useDialogA11y } from '../../hooks/useDialogA11y.js';
import LocationProviderNotice from '../Shared/LocationProviderNotice.jsx';

// Popular curated global cities for 1-tap selection
const POPULAR_LOCATIONS = [
  { city: 'New York', country: 'United States', code: 'US' },
  { city: 'London', country: 'United Kingdom', code: 'GB' },
  { city: 'Tokyo', country: 'Japan', code: 'JP' },
  { city: 'Paris', country: 'France', code: 'FR' },
  { city: 'Dubai', country: 'United Arab Emirates', code: 'AE' },
  { city: 'Lagos', state: 'Lagos', country: 'Nigeria', code: 'NG' },
  { city: 'Abuja', state: 'FCT', country: 'Nigeria', code: 'NG' },
  { city: 'Port Harcourt', state: 'Rivers', country: 'Nigeria', code: 'NG' },
  { city: 'Kano', state: 'Kano', country: 'Nigeria', code: 'NG' },
  { city: 'Ibadan', state: 'Oyo', country: 'Nigeria', code: 'NG' },
  { city: 'Kaduna', state: 'Kaduna', country: 'Nigeria', code: 'NG' },
  { city: 'Enugu', state: 'Enugu', country: 'Nigeria', code: 'NG' },
  { city: 'Benin City', state: 'Edo', country: 'Nigeria', code: 'NG' },
  { city: 'Toronto', country: 'Canada', code: 'CA' },
  { city: 'Berlin', country: 'Germany', code: 'DE' },
  { city: 'Sydney', country: 'Australia', code: 'AU' },
  { city: 'Singapore', country: 'Singapore', code: 'SG' },
  { city: 'São Paulo', country: 'Brazil', code: 'BR' },
  { city: 'Seoul', country: 'South Korea', code: 'KR' },
  { city: 'Mumbai', country: 'India', code: 'IN' },
  { city: 'Amsterdam', country: 'Netherlands', code: 'NL' },
  { city: 'Cairo', country: 'Egypt', code: 'EG' },
  { city: 'Nairobi', country: 'Kenya', code: 'KE' },
];

function parseLocationFields(rawLocation, fallback = {}) {
  const parts = String(rawLocation || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  let city = fallback.city || '';
  let state = fallback.state || '';
  let country = fallback.country || '';
  if (!city && !state && !country && parts.length > 0) {
    if (parts.length === 1) {
      city = parts[0];
    } else if (parts.length === 2) {
      [city, country] = parts;
    } else {
      city = parts[0];
      country = parts[parts.length - 1];
      state = parts.slice(1, -1).find((p) => !/^\d+$/.test(p)) || '';
    }
  }
  return {
    city: city || null,
    state: state || null,
    country: country || null,
  };
}

const ProfileLocationModal = memo(({
  isOpen,
  onClose,
  currentLocation = '',
  currentPrivacy = 'public',
  userId,
  theme = 'light',
  onLocationUpdated,
}) => {
  const isDark = theme === 'dark' || theme === 'midnight';
  const [selectedLocation, setSelectedLocation] = useState(currentLocation || '');
  const [searchQuery, setSearchQuery] = useState('');
  const [privacy, setPrivacy] = useState(currentPrivacy || 'public'); // 'public', 'country_only', 'hidden'
  const [isDetecting, setIsDetecting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const { dialogRef, handleKeyDown } = useDialogA11y({
    open: isOpen,
    onClose: () => { if (!isSaving) onClose?.(); },
  });
  const [coords, setCoords] = useState(null);
  const [detectedCountry, setDetectedCountry] = useState('');
  const [detectedParts, setDetectedParts] = useState({ city: '', state: '', country: '' });

  const {
    suggestions: remoteSuggestions,
    loading: remoteLoading,
  } = useLocationSearch(searchQuery, { enabled: isOpen && searchQuery.trim().length >= 2, limit: 6 });

  useEffect(() => {
    if (isOpen) {
      setSelectedLocation(currentLocation || '');
      setSearchQuery('');
      setPrivacy(currentPrivacy || 'public');
      setCoords(null);
      setDetectedCountry('');
      setDetectedParts({ city: '', state: '', country: '' });
    }
  }, [isOpen, currentLocation, currentPrivacy]);

  if (!isOpen) return null;

  // Filter popular locations based on search query
  const filteredLocations = POPULAR_LOCATIONS.filter(item =>
    `${item.city}, ${item.country}`.toLowerCase().includes(searchQuery.toLowerCase())
  );

  // 1. One-tap GPS Auto-Detection
  const handleDetectGPS = () => {
    if (!navigator.geolocation) {
      toast.error('Geolocation is not supported by your browser');
      return;
    }

    setIsDetecting(true);
    const toastId = toast.loading('Detecting your location via GPS...');

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const { latitude, longitude } = position.coords;
        setCoords({ lat: latitude, lng: longitude });

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000);
        try {
          const { city, state, country, displayName } = await reverseGeocode(latitude, longitude, {
            signal: controller.signal,
          });
          const segments = [city, state && state.toLowerCase() !== city.toLowerCase() ? state : '', country].filter(Boolean);
          const detectedStr = segments.join(', ') || displayName || 'Local Area';

          if (detectedStr) {
            setDetectedCountry(country);
            setDetectedParts({ city, state, country });
            setSelectedLocation(detectedStr);
            toast.success(`Location detected: ${detectedStr}`, { id: toastId });
          } else {
            throw new Error('No address returned');
          }
        } catch (err) {
          __log.warn('Reverse geocode lookup failed:', err?.message);
          const coordStr = `Near ${latitude.toFixed(2)}°, ${longitude.toFixed(2)}°`;
          setSelectedLocation(coordStr);
          toast.success('Location set to GPS coordinates', { id: toastId });
        } finally {
          clearTimeout(timeoutId);
          setIsDetecting(false);
        }
      },
      (error) => {
        setIsDetecting(false);
        let msg = 'Could not retrieve location.';
        if (error.code === error.PERMISSION_DENIED) {
          msg = 'Location permission was denied. You can select a city below manually.';
        } else if (error.code === error.POSITION_UNAVAILABLE) {
          msg = 'Location signal is unavailable.';
        } else if (error.code === error.TIMEOUT) {
          msg = 'Location detection timed out.';
        }
        toast.error(msg, { id: toastId });
      },
      { timeout: 10000, enableHighAccuracy: true, maximumAge: 60000 }
    );
  };

  // 2. Save location to Firestore and local stores
  const handleSave = async () => {
    if (!userId) {
      toast.error('User authentication required to save location');
      return;
    }

    setIsSaving(true);
    try {
      const userService = getUserService();
      const maxLen = PROFILE_CONSTRAINTS?.LOCATION?.MAX_LENGTH || 100;
      let finalLocation = privacy === 'hidden' ? '' : selectedLocation.trim().slice(0, maxLen);
      // `country_only` keeps the country, never the city. A coordinate-only or
      // city-only selection has no country to keep, so it is stored empty
      // rather than leaking the precise string that was on screen.
      if (privacy === 'country_only') {
        finalLocation = detectedCountry
          || (finalLocation.includes(',') ? finalLocation.split(',').pop().trim() : '');
        finalLocation = finalLocation.slice(0, maxLen);
      }

      const parsed = parseLocationFields(finalLocation, detectedParts);
      const payload = {
        location: finalLocation,
        locationPrivacy: privacy,
        city: privacy === 'public' ? parsed.city : null,
        state: privacy === 'public' ? parsed.state : null,
        country: privacy === 'hidden' ? null : (privacy === 'country_only' ? (finalLocation || parsed.country || null) : parsed.country),
        updatedAt: new Date().toISOString(),
      };

      // Coordinates are only ever stored for a `public` city selection; any other
      // choice actively clears them so a previous precise location cannot linger
      // in the world-readable users/{uid} document.
      if (privacy === 'public' && coords) {
        payload.locationCoordinates = coords;
      } else {
        payload.locationCoordinates = null;
      }

      await userService.updateUserProfile(userId, payload);

      // Update appStore currentUser
      const currentUser = useAppStore.getState().currentUser;
      if (currentUser) {
        useAppStore.getState().setAppState({
          currentUser: {
            ...currentUser,
            location: finalLocation,
            locationPrivacy: privacy,
          }
        });
      }

      // Update profileStore
      useProfileStore.setState((state) => {
        if (state.profile) {
          state.profile.location = finalLocation;
          state.profile.locationPrivacy = privacy;
        }
      });

      // Sync canonical uid-scoped warm profile cache (never deprecated localStorage 'user')
      try {
        const updatedProfile = useProfileStore.getState().profile;
        if (updatedProfile && (updatedProfile.uid === userId || updatedProfile.id === userId)) {
          writeWarmProfile(userId, updatedProfile);
        }
      } catch (e) {
        __log.warn('Warm profile location sync failed', e?.message);
      }

      toast.success(finalLocation ? `Location updated to "${finalLocation}"!` : 'Location set to private');
      if (onLocationUpdated) onLocationUpdated(finalLocation, privacy);
      onClose();
    } catch (err) {
      __log.error('Failed to save location:', err);
      toast.error(err?.message || 'Failed to update location');
    } finally {
      setIsSaving(false);
    }
  };

  const handleClearLocation = () => {
    setSelectedLocation('');
    setCoords(null);
  };

  const modal = (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 pt-20 pb-24 sm:p-4 arv-media-overlay animate-fade-in"
      onClick={() => !isSaving && onClose?.()}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-location-title"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        onClick={(e) => e.stopPropagation()}
        className={cn(
          "relative w-full max-w-md rounded-3xl p-6 border shadow-2xl transition-all max-h-[calc(100dvh-11rem)] sm:max-h-[90dvh] overflow-y-auto",
          isDark
            ? "bg-[color-mix(in_srgb,var(--arv-canvas)_88%,transparent)] backdrop-blur border-white/[0.10] text-onmedia shadow-[inset_0_1px_0_rgba(255,255,255,0.10),0_14px_40px_rgba(3,7,27,0.55)]"
            : "bg-white border-arv-line text-arv-ink shadow-[0_16px_50px_rgba(0,0,0,0.12)]"
        )}
      >
        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          className="absolute top-3 right-3 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-[var(--arv-surface-hover)] dark:hover:bg-white/10 transition-colors text-arv-ink-muted hover:text-arv-ink-secondary dark:hover:text-onmedia cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          aria-label="Close"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Modal Header */}
        <div className="flex items-center gap-3 mb-5 pr-8">
          <div
            style={{ background: BRAND_GRADIENT }}
            className="w-12 h-12 rounded-2xl flex items-center justify-center text-onmedia shadow-lg shadow-arvdoul-purple/25 shrink-0"
          >
            <MapPin className="w-6 h-6" />
          </div>
          <div>
            <h3 id="profile-location-title" className="text-lg font-bold">Profile Location</h3>
            <p className="text-xs text-arv-ink-secondary dark:text-arv-ink-secondary">
              Share where you are creating from with the Arvdoul community
            </p>
          </div>
        </div>

        {/* 1. GPS Auto-Detect Button */}
        <button
          type="button"
          onClick={handleDetectGPS}
          disabled={isDetecting}
          className={cn(
            "w-full min-h-[44px] flex items-center justify-between p-3.5 rounded-2xl border transition-all mb-4 group text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
            isDark
              ? "bg-arvdoul-purple/10 border-arvdoul-purple/30 hover:bg-arvdoul-purple/20 text-[var(--arv-brand-violet)]"
              : "bg-[var(--arv-surface-selected)] border-[var(--arv-brand-violet)] hover:bg-[var(--arv-surface-selected)] text-[var(--arv-brand-violet)]"
          )}
        >
          <div className="flex items-center gap-3">
            <div style={{ background: BRAND_GRADIENT }} className="w-9 h-9 rounded-xl text-onmedia flex items-center justify-center shadow-md shrink-0">
              {isDetecting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Navigation className="w-4 h-4" />
              )}
            </div>
            <div>
              <div className="text-xs font-bold flex items-center gap-1.5">
                <span>Detect via GPS</span>
                <span className="text-[10px] font-semibold opacity-75">• Automatic</span>
              </div>
              <div className="text-[11px] opacity-80">
                {isDetecting ? 'Determining coordinates...' : 'Use device sensor to fetch your current city'}
              </div>
            </div>
          </div>
          <Sparkles className="w-4 h-4 text-arvdoul-purple opacity-60 group-hover:opacity-100" />
        </button>

        {/* 2. Manual Custom Input */}
        <div className="space-y-1.5 mb-4">
          <label className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink-secondary">
            Location Name
          </label>
          <div className="relative">
            <MapPin className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-arv-ink-muted" />
            <input
              aria-label="Location Name"
              type="text"
              maxLength={PROFILE_CONSTRAINTS?.LOCATION?.MAX_LENGTH || 100}
              value={selectedLocation}
              onChange={(e) => {
                setSelectedLocation(e.target.value);
                setCoords(null);
              }}
              placeholder="e.g., Tokyo, Japan or London, UK"
              className={cn(
                "w-full pl-10 pr-12 py-2.5 min-h-[44px] rounded-2xl text-xs sm:text-sm font-medium border outline-none transition-all focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                isDark
                  ? "bg-white/5 border-white/10 focus:border-arvdoul-purple text-onmedia placeholder:text-arv-ink-muted"
                  : "bg-arv-canvas-elevated border-arv-line focus:border-arvdoul-purple text-arv-ink placeholder:text-arv-ink-muted"
              )}
            />
            {selectedLocation && (
              <button
                type="button"
                onClick={handleClearLocation}
                aria-label="Clear location"
                className="absolute right-1 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-arv-ink-muted hover:text-arv-ink-secondary dark:hover:text-onmedia rounded-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
                title="Clear"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* 3. Popular Global Cities Quick Picker */}
        <div className="space-y-2 mb-4">
          <div className="flex items-center justify-between">
            <label className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink-secondary">
              Popular Global Cities
            </label>
            <span className="text-[10px] text-arv-ink-muted">Tap to select</span>
          </div>

          <div className="relative mb-2">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-arv-ink-muted" />
            <input
              aria-label="Search cities"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search cities..."
              className={cn(
                "w-full pl-8 pr-3 py-2 min-h-[40px] rounded-xl text-xs border outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                isDark ? "bg-white/5 border-white/10 text-onmedia" : "bg-arv-surface-inset border-arv-line text-arv-ink"
              )}
            />
            <LocationProviderNotice />
          </div>

          <div className="grid grid-cols-2 gap-1.5 max-h-36 overflow-y-auto pr-1">
            {filteredLocations.map((item) => {
              const fullStr = item.state && item.state.toLowerCase() !== item.city.toLowerCase()
                ? `${item.city}, ${item.state}, ${item.country}`
                : `${item.city}, ${item.country}`;
              const isSelected = selectedLocation === fullStr;

              return (
                <button
                  key={fullStr}
                  type="button"
                  onClick={() => {
                    setSelectedLocation(fullStr);
                    setDetectedParts({ city: item.city, state: item.state || '', country: item.country });
                    setDetectedCountry(item.country || '');
                    setCoords(null);
                  }}
                  style={isSelected ? { background: BRAND_GRADIENT } : undefined}
                  className={cn(
                    "flex items-center gap-2 p-2 min-h-[44px] rounded-xl text-xs font-medium border text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                    isSelected
                      ? "text-onmedia border-transparent shadow-sm"
                      : isDark
                        ? "bg-white/5 border-white/5 hover:bg-white/10 text-arv-ink-muted"
                        : "bg-arv-canvas-elevated border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] hover:bg-[var(--arv-surface-hover)] text-arv-ink"
                  )}
                >
                  <span className={cn(
                    "text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-md shrink-0",
                    isSelected ? "bg-white/20 text-onmedia" : isDark ? "bg-white/10 text-arv-ink-muted" : "bg-[color-mix(in_srgb,var(--arv-surface-secondary)_80%,transparent)] text-arv-ink-secondary"
                  )}>
                    {item.code}
                  </span>
                  <div className="truncate flex-1">
                    <div className="font-semibold truncate">{item.city}</div>
                    <div className="text-[10px] opacity-70 truncate">{item.state ? `${item.state}, ${item.country}` : item.country}</div>
                  </div>
                  {isSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                </button>
              );
            })}
            {remoteLoading && filteredLocations.length === 0 && (
              <div className="col-span-2 py-2 text-center text-xs text-arv-ink-muted">
                Searching global places...
              </div>
            )}
            {remoteSuggestions.map((item, idx) => {
              const parts = String(item.displayName || '').split(',').map((s) => s.trim()).filter(Boolean);
              const countryPart = parts.length >= 2 ? parts[parts.length - 1] : '';
              const stateCandidate = parts.length >= 3
                ? ([...parts.slice(1, -1)].reverse().find((p) => !/^\d+$/.test(p) && p.toLowerCase() !== parts[0].toLowerCase()) || '')
                : '';
              const compact = parts.length >= 2
                ? [parts[0], stateCandidate, countryPart].filter(Boolean).join(', ')
                : (item.displayName || '');
              const maxLen = PROFILE_CONSTRAINTS?.LOCATION?.MAX_LENGTH || 100;
              const formatted = compact.slice(0, maxLen);
              const isSelected = selectedLocation === formatted;
              return (
                <button
                  key={`${item.lat}-${item.lon}-${idx}`}
                  type="button"
                  onClick={() => {
                    setSelectedLocation(formatted);
                    setDetectedParts({ city: parts[0] || '', state: stateCandidate, country: countryPart });
                    setDetectedCountry(countryPart);
                    if (Number.isFinite(item.lat) && Number.isFinite(item.lon)) {
                      setCoords({ lat: item.lat, lng: item.lon });
                    } else {
                      setCoords(null);
                    }
                  }}
                  style={isSelected ? { background: BRAND_GRADIENT } : undefined}
                  className={cn(
                    "col-span-2 flex items-center justify-between gap-2 p-2 min-h-[40px] rounded-xl text-xs font-medium border text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                    isSelected
                      ? "text-onmedia border-transparent shadow-sm"
                      : isDark
                        ? "bg-white/5 border-white/5 hover:bg-white/10 text-arv-ink-muted"
                        : "bg-arv-canvas-elevated border-[color-mix(in_srgb,var(--arv-border-subtle)_80%,transparent)] hover:bg-[var(--arv-surface-hover)] text-arv-ink"
                  )}
                >
                  <span className="truncate flex-1">{item.displayName}</span>
                  {isSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>

        {/* 4. Privacy Scope Selector */}
        <div className="space-y-1.5 mb-5 pt-1 border-t border-arv-line dark:border-white/10">
          <label className="text-xs font-semibold text-arv-ink-secondary dark:text-arv-ink-secondary flex items-center gap-1.5 pt-2">
            <Shield className="w-3.5 h-3.5 text-arvdoul-purple" />
            <span>Privacy Setting</span>
          </label>
          <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Location privacy setting">
            {[
              { id: 'public', label: 'City & Country', desc: 'Visible to all' },
              { id: 'country_only', label: 'Country Only', desc: 'General region' },
              { id: 'hidden', label: 'Keep Hidden', desc: 'Private to you' },
            ].map((p) => {
              const active = privacy === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setPrivacy(p.id)}
                  className={cn(
                    "p-2 min-h-[44px] rounded-xl text-left border transition-all flex flex-col justify-between cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
                    active
                      ? "bg-arvdoul-purple/10 border-arvdoul-purple text-arvdoul-purple dark:text-[var(--arv-brand-soft-violet)] font-bold"
                      : isDark
                        ? "bg-white/5 border-white/5 text-arv-ink-muted hover:text-onmedia"
                        : "bg-arv-canvas-elevated border-arv-line text-arv-ink-secondary hover:text-arv-ink"
                  )}
                >
                  <span className="text-xs leading-tight">{p.label}</span>
                  <span className="text-[10px] opacity-70 font-normal">{p.desc}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className={cn(
              "flex-1 py-2.5 min-h-[44px] rounded-2xl text-xs font-semibold border transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple",
              isDark ? "bg-white/5 border-white/10 hover:bg-white/10 text-onmedia" : "bg-arv-surface-inset border-arv-line hover:bg-[var(--arv-surface-pressed)] text-arv-ink"
            )}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving}
            style={{ background: BRAND_GRADIENT }}
            className="flex-1 py-2.5 min-h-[44px] rounded-2xl text-xs font-bold text-onmedia shadow-md hover:opacity-95 transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            {isSaving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Saving...</span>
              </>
            ) : (
              <span>Save Location</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal;
});

ProfileLocationModal.displayName = 'ProfileLocationModal';

export default ProfileLocationModal;

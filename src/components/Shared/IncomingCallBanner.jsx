// src/components/Shared/IncomingCallBanner.jsx
//
// Global incoming-call ring. callService writes `calls/{id}` with
// status:'ringing', but nothing listened for it, so a callee only ever saw a
// call if they happened to already be on the call route. This subscribes once
// per signed-in session and offers Accept/Decline wherever the callee is.

import { logger as __log } from '../../utils/Logger.js';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Phone, PhoneOff, Video } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { getCallService } from '../../services/callService.js';
import { getUserService } from '../../services/userService.js';
import { getSafeAvatarUrl } from '../../utils/avatarUtils.js';
import { LazyImage } from '../../components/Shared/LazyImage';

export default function IncomingCallBanner() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [incoming, setIncoming] = useState(null);
  const [caller, setCaller] = useState(null);
  const onCallRouteRef = useRef(false);
  const activeCallIdRef = useRef(null);
  onCallRouteRef.current = location.pathname.startsWith('/call/');
  activeCallIdRef.current = new URLSearchParams(location.search).get('callId');

  useEffect(() => {
    const uid = user?.uid;
    if (!uid) {
      setIncoming(null);
      return undefined;
    }

    let cancelled = false;
    let stop = null;
    getCallService()
      .watchIncomingCalls(
        uid,
        (call) => {
          // Already on the call route for *this* call — the CallScreen owns it.
          // A different active call must not suppress a new ring.
          if (cancelled) return;
          if (onCallRouteRef.current && activeCallIdRef.current === call.callId) return;
          setIncoming(call);
        },
        {
          onClear: (clearedCallId) => {
            if (cancelled) return;
            setIncoming((prev) => (prev?.callId === clearedCallId ? null : prev));
          },
        }
      )
      .then((stopFn) => {
        if (cancelled) stopFn();
        else stop = stopFn;
      })
      .catch((e) => {
        __log.warn('Incoming-call subscription failed', e?.message);
      });

    return () => {
      cancelled = true;
      if (stop) stop();
    };
  }, [user?.uid]);

  // A ringing call past its deadline must not linger: the sweeper marks the
  // document `timed_out`, but the banner holds the last payload it saw, so it
  // dismisses itself on the same clock.
  useEffect(() => {
    if (!incoming) return undefined;
    const deadline = incoming.expiresAtMs || null;
    const remaining = deadline ? Math.max(0, deadline - Date.now()) : 45000;
    const timer = setTimeout(() => setIncoming(null), remaining + 1000);
    return () => clearTimeout(timer);
  }, [incoming]);

  // Resolve the caller's name/avatar for the ring.
  useEffect(() => {
    if (!incoming?.callerId) {
      setCaller(null);
      return undefined;
    }
    let cancelled = false;
    getUserService()
      .getUserProfile(incoming.callerId)
      .then((profile) => {
        if (cancelled || !profile) return;
        const name = profile.displayName || profile.username || `user ${String(incoming.callerId).slice(0, 6)}`;
        setCaller({
          name,
          avatar: getSafeAvatarUrl(profile.photoURL, name, incoming.callerId),
        });
      })
      .catch((e) => {
        __log.warn('Incoming-call caller profile read failed', e?.message);
      });
    return () => { cancelled = true; };
  }, [incoming?.callerId]);

  const accept = () => {
    const call = incoming;
    setIncoming(null);
    // Carry the ringing call's id: the callee must join that document, not
    // create a second one under a client-derived id.
    if (call?.conversationId) {
      const qs = new URLSearchParams({ incoming: '1' });
      if (call.callId) qs.set('callId', call.callId);
      if (call.callType) qs.set('type', call.callType);
      navigate(`/call/${call.conversationId}?${qs.toString()}`);
    }
  };

  const decline = () => {
    const call = incoming;
    setIncoming(null);
    if (call?.callId && user?.uid) {
      // Declining is a server transition (`rejected`); a bare client `ended`
      // write skipped the transition check and the caller was never told.
      getCallService().finishCall(call.callId, user.uid, { connected: false, isCaller: false }).catch((e) => {
        __log.warn('Decline call failed', e?.message);
      });
    }
  };

  const isVideoCall = incoming?.callType === 'video';

  return (
    <AnimatePresence>
      {incoming && (
        <motion.div
          initial={{ y: -80, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -80, opacity: 0 }}
          className="arv-glass-f fixed top-3 inset-x-3 z-[100] mx-auto flex max-w-md items-center gap-3 rounded-2xl p-3 ring-1 ring-arvdoul-purple/40"
          role="dialog"
          aria-label="Incoming call"
        >
          <LazyImage
            src={caller?.avatar}
            alt=""
            className="w-11 h-11 rounded-full object-cover border border-arvdoul-purple/50 shrink-0"
          />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-arv-ink truncate">
              {caller?.name || 'Incoming call'}
            </p>
            <p className="text-[11px] text-arv-ink-secondary flex items-center gap-1.5">
              {isVideoCall ? <Video className="w-3 h-3 text-arvdoul-purple shrink-0" aria-hidden="true" /> : <Phone className="w-3 h-3 text-[var(--arv-success)] shrink-0" aria-hidden="true" />}
              <span>{isVideoCall ? 'Incoming video call…' : 'Incoming voice call…'}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={decline}
            aria-label="Decline call"
            className="min-w-[44px] min-h-[44px] rounded-full bg-[color-mix(in_srgb,var(--arv-error)_90%,transparent)] hover:bg-[var(--arv-error)] flex items-center justify-center text-onmedia focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white shrink-0"
          >
            <PhoneOff className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={accept}
            aria-label={isVideoCall ? 'Accept video call' : 'Accept voice call'}
            className="min-w-[44px] min-h-[44px] rounded-full bg-gradient-to-r from-arvdoul-purple to-arvdoul-blue flex items-center justify-center text-onmedia shadow-lg shadow-black/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white shrink-0"
          >
            {isVideoCall ? <Video className="w-5 h-5" /> : <Phone className="w-5 h-5" />}
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

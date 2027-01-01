import { logger as __log } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
// src/screens/CallScreen.jsx
//
// 1:1 WebRTC video/audio call with Firestore signaling:
//   - Local stream via getUserMedia
//   - RTCPeerConnection with STUN
//   - Offer/answer/ICE-candidate exchange through a `calls/{id}` doc
// Works across tabs/devices on the same Firestore project.

import { useState, useEffect, useRef, useCallback } from "react";
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { useAuth } from '../context/AuthContext';
import { getCallService, CALL_STATUS, CALL_TERMINAL_STATES } from '../services/callService';
import { callFunction, FUNCTIONS } from '../services/callableService';
import { CALL_LIMITS } from '../config/messagingContracts.js';
import { cn } from '../lib/utils';
import { BRAND_GRADIENT, tokens } from '../design-system/tokens.js';
import {
  ArrowLeft,
  PhoneOff,
  Phone,
  Mic,
  MicOff,
  Video,
  VideoOff,
  RefreshCw,
  MonitorUp,
  MonitorOff,
  Wifi,
} from "lucide-react";
import { LazyImage } from '../components/Shared/LazyImage';

export default function CallScreen() {
  const { conversationId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const isAudioCall = searchParams.get('type') === 'audio';
  // The callee arrives from the incoming-call banner with the ringing call's id.
  // They must *join* that document; only the caller may create one (through the
  // server callable, which enforces whoCanCall / blocks / rate limits).
  const incomingCallId = searchParams.get('callId');
  const isIncoming = searchParams.get('incoming') === '1' || Boolean(incomingCallId);

  const [peer, setPeer] = useState(null); // { id, name, avatar }
  const [status, setStatus] = useState('connecting'); // connecting|ringing|active|ended
  const [endReason, setEndReason] = useState(null);
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(isAudioCall);
  const [facingMode, setFacingMode] = useState('user');
  const [screenSharing, setScreenSharing] = useState(false);
  const [quality, setQuality] = useState(null); // { label: 'Good'|'Fair'|'Weak', rttMs }
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState(null);
  const [mediaReady, setMediaReady] = useState(false);
  const [sessionSeed, setSessionSeed] = useState(0);

  const localRef = useRef(null);
  const remoteRef = useRef(null);
  const pcRef = useRef(null);
  const localStreamRef = useRef(null);
  const screenStreamRef = useRef(null);
  const callIdRef = useRef(null);
  const unsubRef = useRef(null);
  const iceUnsubRef = useRef(null);
  const pendingIceRef = useRef([]);
  const timerRef = useRef(null);
  const statsTimerRef = useRef(null);
  const ringTimerRef = useRef(null);
  const ringDeadlineTimerRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const audioCtxRef = useRef(null);
  const endedRef = useRef(false);
  const connectedRef = useRef(false);
  const isCallerRef = useRef(false);
  const handlingOfferRef = useRef(false);
  const handlingAnswerRef = useRef(false);
  const incomingAcceptedRef = useRef(false);
  const peerAcceptedRef = useRef(false);

  useEffect(() => {
    if (isAudioCall || !localRef.current) return;
    const activeStream = screenSharing ? screenStreamRef.current : localStreamRef.current;
    if (activeStream && localRef.current.srcObject !== activeStream) {
      localRef.current.srcObject = activeStream;
      localRef.current.play?.().catch(logIgnored('src/screens/CallScreen.jsx:localPlay'));
    }
  }, [mediaReady, screenSharing, isAudioCall, status]);

  const stopRingTone = useCallback(() => {
    if (ringTimerRef.current) {
      clearInterval(ringTimerRef.current);
      ringTimerRef.current = null;
    }
    if (ringDeadlineTimerRef.current) {
      clearTimeout(ringDeadlineTimerRef.current);
      ringDeadlineTimerRef.current = null;
    }
    if (audioCtxRef.current) {
      try { audioCtxRef.current.close(); } catch (error) { logIgnored('src/screens/CallScreen.jsx:99')(error); /* noop */ }
      audioCtxRef.current = null;
    }
  }, []);

  const startRingTone = useCallback(() => {
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx || ringTimerRef.current) return;
    try {
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const pulse = () => {
        if (ctx.state === 'closed') return;
        if (ctx.state === 'suspended') ctx.resume().catch((err) => __log.warn('[Call] AudioContext resume skipped:', err?.message));
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 440;
        gain.gain.setValueAtTime(0.001, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.04, ctx.currentTime + 0.08);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.55);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.56);
      };
      pulse();
      ringTimerRef.current = setInterval(pulse, 2600);
    } catch (error) { logIgnored('src/screens/CallScreen.jsx:128')(error);
      /* Autoplay policy may suppress ringtone prior to gesture */
    }
  }, []);

  const startTimer = useCallback(() => {
    if (timerRef.current) return;
    timerRef.current = setInterval(() => setElapsed((s) => s + 1), 1000);
  }, []);

  const stopMediaHardware = useCallback(() => {
    stopRingTone();
    screenStreamRef.current?.getTracks().forEach((t) => t.stop());
    screenStreamRef.current = null;
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    setMediaReady(false);
  }, [stopRingTone]);

  const elapsedRef = useRef(0);
  useEffect(() => {
    elapsedRef.current = elapsed;
  }, [elapsed]);

  const endCall = useCallback(async (reasonLabel = null) => {
    if (endedRef.current) return;
    endedRef.current = true;
    stopRingTone();
    if (unsubRef.current) { unsubRef.current(); unsubRef.current = null; }
    if (iceUnsubRef.current) { iceUnsubRef.current(); iceUnsubRef.current = null; }
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
    if (statsTimerRef.current) { clearInterval(statsTimerRef.current); statsTimerRef.current = null; }
    if (reconnectTimerRef.current) { clearTimeout(reconnectTimerRef.current); reconnectTimerRef.current = null; }
    if (callIdRef.current && user?.uid) {
      await getCallService().finishCall(callIdRef.current, user.uid, {
        connected: connectedRef.current,
        accepted: connectedRef.current || incomingAcceptedRef.current || peerAcceptedRef.current,
        isCaller: isCallerRef.current,
        durationSeconds: elapsedRef.current,
        conversationId,
        callType: isAudioCall ? 'audio' : 'video',
      });
    }
    pcRef.current?.close();
    pcRef.current = null;
    stopMediaHardware();
    setScreenSharing(false);
    if (reasonLabel) setEndReason(reasonLabel);
    setStatus(CALL_STATUS.ENDED);
  }, [user?.uid, conversationId, isAudioCall, stopMediaHardware, stopRingTone]);

  const endCallRef = useRef(endCall);
  useEffect(() => {
    endCallRef.current = endCall;
  }, [endCall]);

  useEffect(() => () => {
    if (ringDeadlineTimerRef.current) {
      clearTimeout(ringDeadlineTimerRef.current);
      ringDeadlineTimerRef.current = null;
    }
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    endCallRef.current?.();
  }, []);

  useEffect(() => {
    if (!user?.uid || !conversationId) return undefined;
    endedRef.current = false;
    connectedRef.current = false;
    handlingOfferRef.current = false;
    handlingAnswerRef.current = false;
    incomingAcceptedRef.current = false;
    peerAcceptedRef.current = false;
    pendingIceRef.current = [];
    callIdRef.current = null;
    setError(null);
    setEndReason(null);
    setElapsed(0);
    setQuality(null);
    setStatus('connecting');

    let cancelled = false;
    const init = async () => {
      const svc = getCallService();
      try {
        const { participants, peerId, peer: peerInfo } = await svc.resolveCall(conversationId, user.uid);
        if (cancelled) return;
        setPeer(peerInfo);

        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Calls are not supported in this browser or require HTTPS.');
        }

        let stream;
        try {
          stream = await navigator.mediaDevices.getUserMedia(
            isAudioCall ? { audio: true, video: false } : { video: { facingMode: 'user' }, audio: true }
          );
        } catch (mediaErr) {
          const mediaName = String(mediaErr?.name || '');
          // Desktop/device without camera: gracefully degrade video calls to audio-only.
          if (!isAudioCall && (mediaName === 'NotFoundError' || mediaName === 'OverconstrainedError' || mediaName === 'DevicesNotFoundError')) {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            setCameraOff(true);
            toast.info('No camera detected — joining with audio only.');
          } else if (mediaName === 'NotAllowedError' || mediaName === 'PermissionDeniedError') {
            throw new Error(isAudioCall
              ? 'Microphone access was denied. Enable it in your browser settings to call.'
              : 'Camera or microphone access was denied. Enable permissions in your browser settings.');
          } else if (mediaName === 'NotFoundError' || mediaName === 'DevicesNotFoundError') {
            throw new Error('No microphone or camera was found on this device.');
          } else if (mediaName === 'NotReadableError' || mediaName === 'TrackStartError') {
            throw new Error('Your microphone or camera is busy in another app.');
          } else {
            throw mediaErr;
          }
        }
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        localStreamRef.current = stream;
        setMediaReady(true);
        if (localRef.current) localRef.current.srcObject = stream;

        const isCaller = !isIncoming;
        isCallerRef.current = isCaller;

        let callId;
        let serverIceConfig = null;
        if (isIncoming) {
          const joined = await svc.ensureCall({
            conversationId,
            selfUid: user.uid,
            peerId,
            participants,
            callId: incomingCallId,
          });
          callId = joined;
          // Accept before creating the peer connection so the callee gets the
          // same server-minted ICE/TURN set as the caller. Without this the
          // callee used STUN only and could not connect behind a symmetric NAT.
          const accepted = await svc.respondToCall(callId, 'accept');
          if (accepted?.expired || accepted?.status === CALL_STATUS.TIMED_OUT) {
            throw new Error('This call has expired.');
          }
          if (Array.isArray(accepted?.iceServers) && accepted.iceServers.length > 0) {
            serverIceConfig = {
              iceServers: accepted.iceServers,
              turnConfigured: Boolean(accepted.turnConfigured),
              turnExpiresAt: accepted.turnExpiresAt || null,
              sfuConfigured: Boolean(accepted.sfuConfigured),
            };
          }
          incomingAcceptedRef.current = true;
        } else {
          const started = await svc.startCall({
            conversationId,
            selfUid: user.uid,
            peerId,
            callType: isAudioCall ? 'audio' : 'video',
          });
          callId = started.callId;
          if (started?.iceServers) {
            serverIceConfig = {
              iceServers: started.iceServers,
              turnConfigured: Boolean(started.call?.turnConfigured),
              sfuConfigured: Boolean(started.call?.sfuConfigured),
            };
          }
        }
        if (cancelled) return;
        callIdRef.current = callId;
        setStatus(CALL_STATUS.RINGING);
        if (isCaller) {
          startRingTone();
          if (ringDeadlineTimerRef.current) clearTimeout(ringDeadlineTimerRef.current);
          ringDeadlineTimerRef.current = setTimeout(async () => {
            ringDeadlineTimerRef.current = null;
            if (endedRef.current || connectedRef.current || !callIdRef.current) return;
            try {
              await getCallService().respondToCall(callIdRef.current, 'timeout', {
                conversationId,
                callType: isAudioCall ? 'audio' : 'video',
              });
            } catch (timeoutErr) {
              __log.warn('[Call] Ring timeout transition skipped:', timeoutErr?.message);
            }
            if (!endedRef.current && !connectedRef.current) {
              await endCallRef.current?.('No answer');
              toast.info('No answer');
            }
          }, CALL_LIMITS.RING_TIMEOUT_MS || 45000);
        }

        const iceConfig = svc.getIceConfiguration(serverIceConfig);
        const pc = new RTCPeerConnection({ iceServers: iceConfig.iceServers });
        pcRef.current = pc;
        const refreshIceAndRestart = async () => {
          if (endedRef.current || pcRef.current !== pc) return;
          try {
            const fresh = await callFunction(FUNCTIONS.GET_ROOM_ICE_CONFIGURATION, {});
            if (!Array.isArray(fresh?.iceServers) || fresh.iceServers.length === 0) return;
            pc.setConfiguration({ iceServers: fresh.iceServers });
            pc.restartIce?.();
          } catch (iceErr) {
            __log.warn('[Call] ICE refresh failed', { error: iceErr?.message });
          }
        };
        stream.getTracks().forEach((t) => pc.addTrack(t, stream));
        pc.ontrack = (e) => {
          if (remoteRef.current && e.streams[0]) {
            remoteRef.current.srcObject = e.streams[0];
            // Autoplay can be blocked even after a user gesture on some mobile
            // browsers; retry explicitly and surface nothing if it fails.
            remoteRef.current.play?.().catch(logIgnored('src/screens/CallScreen.jsx:remotePlay'));
          }
        };
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'connected') {
            if (reconnectTimerRef.current) { clearTimeout(reconnectTimerRef.current); reconnectTimerRef.current = null; }
            stopRingTone();
            if (!connectedRef.current) {
              connectedRef.current = true;
              setStatus(CALL_STATUS.ACTIVE);
              startTimer();
              if (callIdRef.current) {
                svc.updateCallSessionState(callIdRef.current, 'connected', 'webrtc_connected').catch(logIgnored('src/screens/CallScreen.jsx:160'));
              }
            }
          } else if (pc.connectionState === 'disconnected') {
            // A brief network blip can recover on its own; only fail the call
            // after the reconnect window, and never on the first event.
            setQuality({ label: 'Reconnecting', rttMs: null });
            if (!reconnectTimerRef.current) {
              reconnectTimerRef.current = setTimeout(() => {
                reconnectTimerRef.current = null;
                if (!endedRef.current && pcRef.current?.connectionState !== 'connected') {
                  void refreshIceAndRestart();
                  setError('Connection lost.');
                }
              }, 6000);
            }
          } else if (pc.connectionState === 'failed' && !endedRef.current) {
            void refreshIceAndRestart();
            setError('Connection lost.');
          }
        };

        statsTimerRef.current = setInterval(async () => {
          if (!pcRef.current || pcRef.current.connectionState !== 'connected') return;
          try {
            const stats = await pcRef.current.getStats();
            let rttMs = null;
            stats.forEach((report) => {
              if (report.type === 'candidate-pair' && report.nominated && typeof report.currentRoundTripTime === 'number') {
                rttMs = Math.round(report.currentRoundTripTime * 1000);
              }
            });
            if (rttMs !== null) {
              const label = rttMs < 150 ? 'Good' : rttMs < 350 ? 'Fair' : 'Weak';
              setQuality({ label, rttMs });
            }
          } catch (error) { logIgnored('src/screens/CallScreen.jsx:362')(error); /* ignore telemetry poll errors */ }
        }, 4000);

        pc.onicecandidate = (e) => {
          if (e.candidate) svc.addIceCandidate(callId, e.candidate, user.uid).catch((err) => {
            __log.warn('ICE candidate publish failed', err?.message);
          });
        };
        const toRtcIce = (raw) => {
          if (!raw) return null;
          try {
            return typeof RTCIceCandidate === 'function' ? new RTCIceCandidate(raw) : raw;
          } catch {
            return raw;
          }
        };
        const toRtcSdp = (raw) => {
          if (!raw) return null;
          try {
            return typeof RTCSessionDescription === 'function' ? new RTCSessionDescription(raw) : raw;
          } catch {
            return raw;
          }
        };
        const flushPendingIce = async () => {
          if (!pc.remoteDescription || pendingIceRef.current.length === 0) return;
          const queued = pendingIceRef.current;
          pendingIceRef.current = [];
          for (const candidate of queued) {
            const rtcCandidate = toRtcIce(candidate);
            if (!rtcCandidate) continue;
            try { await pc.addIceCandidate(rtcCandidate); } catch (error) { logIgnored('src/screens/CallScreen.jsx:393')(error); /* stale/duplicate candidate */ }
          }
        };
        iceUnsubRef.current = await svc.subscribeToIce(callId, user.uid, async (candidate) => {
          // Safari/iOS reject addIceCandidate before the remote description
          // exists. Buffer early candidates and flush once SDP is applied.
          if (!pc.remoteDescription) {
            pendingIceRef.current.push(candidate);
            return;
          }
          const rtcCandidate = toRtcIce(candidate);
          if (!rtcCandidate) return;
          try { await pc.addIceCandidate(rtcCandidate); } catch (error) { logIgnored('src/screens/CallScreen.jsx:405')(error); /* stale/duplicate candidate */ }
        });

        unsubRef.current = await svc.subscribe(callId, async (data) => {
          if (cancelled || endedRef.current) return;
          if (data.status === CALL_STATUS.ACCEPTED) peerAcceptedRef.current = true;
          if (CALL_TERMINAL_STATES.includes(data.status) && !endedRef.current) {
            const label =
              data.status === CALL_STATUS.REJECTED
                ? 'Call declined'
                : data.status === CALL_STATUS.CANCELLED
                  ? 'Call cancelled'
                  : data.status === CALL_STATUS.TIMED_OUT || data.status === CALL_STATUS.MISSED
                    ? 'No answer'
                    : 'Call ended';
            endCall(label);
            toast.info(label);
            return;
          }
          try {
            if (data.offer && !isCaller && !pc.currentRemoteDescription && !handlingOfferRef.current) {
              handlingOfferRef.current = true;
              const remoteOffer = toRtcSdp(data.offer);
              await pc.setRemoteDescription(remoteOffer);
              await flushPendingIce();
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              // The incoming path already recorded `accepted` when it joined
              // (that response carried the callee's TURN credentials).
              if (!incomingAcceptedRef.current) {
                await svc.respondToCall(callId, 'accept').catch((err) => {
                  __log.warn('Call accept could not be recorded', err?.message);
                });
              }
              await svc.setAnswer(callId, answer);
              stopRingTone();
              setStatus('connecting');
            } else if (data.answer && isCaller && !pc.currentRemoteDescription && !handlingAnswerRef.current) {
              handlingAnswerRef.current = true;
              const remoteAnswer = toRtcSdp(data.answer);
              await pc.setRemoteDescription(remoteAnswer);
              await flushPendingIce();
              stopRingTone();
              setStatus('connecting');
            }
          } catch (signalErr) {
            __log.warn('[Call] SDP signaling error:', signalErr?.message);
            if (!endedRef.current) {
              setError('Could not establish call connection. Please try again.');
            }
          }
        });

        if (isCaller) {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          await svc.setOffer(callId, offer);
        }
      } catch (err) {
        // A call document may already exist (and may already be accepted).
        // Never leave it ringing/accepted just because local media or the peer
        // connection failed to initialize.
        if (callIdRef.current) {
          await getCallService().finishCall(callIdRef.current, user.uid, {
            connected: false,
            accepted: incomingAcceptedRef.current,
            isCaller: isCallerRef.current,
            conversationId,
            callType: isAudioCall ? 'audio' : 'video',
          }).catch((finishErr) => __log.warn('[Call] init failure teardown skipped:', finishErr?.message));
          callIdRef.current = null;
        }
        stopMediaHardware();
        setError(err?.message || 'Could not start the call.');
        toast.error(err?.message || 'Could not start the call.');
      }
    };
    init();
    return () => {
      cancelled = true;
      if (ringDeadlineTimerRef.current) {
        clearTimeout(ringDeadlineTimerRef.current);
        ringDeadlineTimerRef.current = null;
      }
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (statsTimerRef.current) {
        clearInterval(statsTimerRef.current);
        statsTimerRef.current = null;
      }
      try { unsubRef.current?.(); } catch (err) { __log.warn('[Call] teardown unsubscribe failed:', err?.message); }
      unsubRef.current = null;
      try { iceUnsubRef.current?.(); } catch (err) { __log.warn('[Call] ICE teardown failed:', err?.message); }
      iceUnsubRef.current = null;
      pendingIceRef.current = [];
      pcRef.current?.close();
      pcRef.current = null;
      stopMediaHardware();
      stopRingTone();
      // A dependency change (redial / incoming id) or unmount must end the old
      // signaling document without racing the new effect's `connecting` state.
      const previousCallId = callIdRef.current;
      if (previousCallId && !endedRef.current) {
        getCallService()
          .finishCall(previousCallId, user.uid, {
            connected: connectedRef.current,
            accepted: connectedRef.current || incomingAcceptedRef.current || peerAcceptedRef.current,
            isCaller: isCallerRef.current,
            conversationId,
            callType: isAudioCall ? 'audio' : 'video',
          })
          .catch((err) => __log.warn('[Call] teardown finishCall failed:', err?.message));
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, user?.uid, isAudioCall, isIncoming, incomingCallId, sessionSeed]);

  const toggleMute = () => {
    const audio = localStreamRef.current?.getAudioTracks()[0];
    if (audio) { audio.enabled = !audio.enabled; setMuted(!audio.enabled); }
  };

  const toggleCamera = () => {
    const video = localStreamRef.current?.getVideoTracks()[0];
    if (video) { video.enabled = !video.enabled; setCameraOff(!video.enabled); }
  };

  const flipCamera = async () => {
    if (isAudioCall || screenSharing) return;
    const nextMode = facingMode === 'user' ? 'environment' : 'user';
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: nextMode }, audio: false });
      const newTrack = nextStream.getVideoTracks()[0];
      if (!newTrack) return;
      const oldTrack = localStreamRef.current?.getVideoTracks()[0];
      const sender = pcRef.current?.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) await sender.replaceTrack(newTrack);
      if (oldTrack) {
        localStreamRef.current?.removeTrack(oldTrack);
        oldTrack.stop();
      }
      localStreamRef.current?.addTrack(newTrack);
      if (localRef.current) localRef.current.srcObject = localStreamRef.current;
      setFacingMode(nextMode);
      setCameraOff(false);
    } catch {
      toast.error('Camera switch unavailable on this device.');
    }
  };

  const toggleScreenShare = async () => {
    if (isAudioCall) return;
    if (screenSharing) {
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
      const camTrack = localStreamRef.current?.getVideoTracks()[0] || null;
      const sender = pcRef.current?.getSenders().find((s) => s.track?.kind === 'video');
      if (sender && camTrack) await sender.replaceTrack(camTrack);
      if (localRef.current && localStreamRef.current) localRef.current.srcObject = localStreamRef.current;
      setScreenSharing(false);
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      toast.error('Screen sharing is not supported in this browser.');
      return;
    }
    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const screenTrack = displayStream.getVideoTracks()[0];
      if (!screenTrack) return;
      screenStreamRef.current = displayStream;
      const sender = pcRef.current?.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) await sender.replaceTrack(screenTrack);
      if (localRef.current) localRef.current.srcObject = displayStream;
      screenTrack.onended = () => {
        setScreenSharing(false);
        const camTrack = localStreamRef.current?.getVideoTracks()[0] || null;
        const videoSender = pcRef.current?.getSenders().find((s) => s.track?.kind === 'video');
        if (videoSender && camTrack) videoSender.replaceTrack(camTrack).catch((err) => __log.warn('[Call] restore camera track failed:', err?.message));
        if (localRef.current && localStreamRef.current) localRef.current.srcObject = localStreamRef.current;
      };
      setScreenSharing(true);
    } catch (error) { logIgnored('src/screens/CallScreen.jsx:570')(error);
      /* user cancelled screen picker */
    }
  };

  const handleRedial = () => {
    if (isIncoming) {
      navigate(`/call/${conversationId}?type=${isAudioCall ? 'audio' : 'video'}`, { replace: true });
    }
    setSessionSeed((n) => n + 1);
  };

  const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

  const handleBackPress = () => {
    endCall();
    if (typeof window !== 'undefined' && window.history.length > 1) {
      navigate(-1);
      return;
    }
    navigate(conversationId ? `/messages/${conversationId}` : '/messages', { replace: true });
  };

  return (
    <div className="min-h-[100dvh] text-onmedia flex flex-col" style={{ backgroundColor: tokens.color.bg.darkDeep }}>
      {/* Header */}
      <div className="arv-glass-d flex items-center justify-between gap-3 px-4 py-3 text-onmedia">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={handleBackPress}
            aria-label="Back"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple"
          >
            <ArrowLeft className="w-5 h-5" aria-hidden="true" />
          </button>
          <div className="min-w-0">
            <p className="font-semibold truncate">{peer?.name || 'Call'}</p>
            <p className="text-xs text-onmedia-muted tabular-nums">
              {status === CALL_STATUS.ACTIVE
                ? fmt(elapsed)
                : status === CALL_STATUS.RINGING
                  ? 'Ringing…'
                  : status === CALL_STATUS.ENDED
                    ? (endReason || 'Call ended')
                    : 'Connecting…'}
            </p>
          </div>
        </div>
        {quality && status === CALL_STATUS.ACTIVE && (
          <div className="flex items-center gap-1.5 text-xs font-medium text-onmedia-muted shrink-0 tabular-nums">
            <Wifi
              className={cn(
                'w-3.5 h-3.5',
                quality.label === 'Good' ? 'text-[var(--arv-success)]' : quality.label === 'Fair' ? 'text-[var(--arv-warning)]' : 'text-[var(--arv-error)]'
              )}
              aria-hidden="true"
            />
            <span>{quality.label}</span>
            {typeof quality.rttMs === 'number' && (
              <span className="text-onmedia-muted">· {quality.rttMs}ms</span>
            )}
          </div>
        )}
      </div>

      {/* Video / Call Stage */}
      <div className="flex-1 relative overflow-hidden">
        <video ref={remoteRef} autoPlay playsInline className="absolute inset-0 w-full h-full object-cover" />

        {status !== CALL_STATUS.ACTIVE && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-6 text-center bg-[var(--arv-media-overlay)]">
            {peer?.avatar ? (
              <LazyImage src={peer.avatar} alt={peer.name} className="w-24 h-24 rounded-full object-cover ring-2 ring-white/15" />
            ) : (
              <div className="w-24 h-24 rounded-full flex items-center justify-center text-4xl font-bold" style={{ background: BRAND_GRADIENT }}>
                {(peer?.name || 'U').charAt(0).toUpperCase()}
              </div>
            )}

            {status === CALL_STATUS.ENDED ? (
              <div className="arv-glass-f space-y-3 max-w-xs rounded-3xl p-5 text-onmedia">
                <p className="text-base font-bold text-onmedia">{endReason || 'Call ended'}</p>
                {elapsed > 0 && (
                  <p className="text-xs text-onmedia-muted tabular-nums">Duration · {fmt(elapsed)}</p>
                )}
                <div className="flex items-center justify-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={handleRedial}
                    className="min-h-[44px] px-5 rounded-xl text-xs font-bold text-onmedia flex items-center gap-2 shadow-lg hover:brightness-110 transition"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    <Phone className="w-4 h-4" aria-hidden="true" />
                    <span>Call again</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`/messages/${conversationId}`, { replace: true })}
                    className="min-h-[44px] px-4 rounded-xl text-xs font-semibold bg-white/10 hover:bg-white/15 text-onmedia transition"
                  >
                    Back to chat
                  </button>
                </div>
              </div>
            ) : error ? (
              <div className="arv-glass-f space-y-3 max-w-xs rounded-3xl p-5 text-onmedia" role="alert">
                <p className="text-[var(--arv-error)] text-sm font-semibold">{error}</p>
                <div className="flex items-center justify-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={handleRedial}
                    className="min-h-[44px] px-5 rounded-xl text-xs font-bold text-onmedia flex items-center gap-2 shadow-lg hover:brightness-110 transition cursor-pointer"
                    style={{ background: BRAND_GRADIENT }}
                  >
                    <Phone className="w-4 h-4" aria-hidden="true" />
                    <span>Try again</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(conversationId ? `/messages/${conversationId}` : '/messages', { replace: true })}
                    className="min-h-[44px] px-4 rounded-xl text-xs font-semibold bg-white/10 hover:bg-white/15 text-onmedia transition cursor-pointer"
                  >
                    Back to chat
                  </button>
                </div>
              </div>
            ) : (
              <p className="text-onmedia-muted text-sm max-w-xs">
                {status === CALL_STATUS.RINGING ? 'Waiting for answer…' : 'Connecting…'}
              </p>
            )}
          </div>
        )}

        {/* Local video (PiP) — hidden for audio-only calls */}
        {!isAudioCall && status !== CALL_STATUS.ENDED && (
          <div className="arv-glass-c absolute bottom-4 right-4 w-28 h-40 rounded-xl overflow-hidden">
            <video ref={localRef} autoPlay playsInline muted className={cn('w-full h-full object-cover', cameraOff && !screenSharing && 'opacity-20')} />
          </div>
        )}
      </div>

      {/* Controls */}
      {status !== CALL_STATUS.ENDED && (
        <div className="arv-glass-e flex items-center justify-center gap-4 sm:gap-6 py-5 px-4 text-onmedia">
          <button
            type="button"
            onClick={toggleMute}
            disabled={!mediaReady || Boolean(error)}
            aria-label={muted ? 'Unmute' : 'Mute'}
            className={cn(
              'min-w-[52px] min-h-[52px] flex items-center justify-center rounded-full transition disabled:opacity-40 disabled:cursor-not-allowed',
              muted ? 'bg-[var(--arv-error)] text-onmedia' : 'bg-white/10 hover:bg-white/20'
            )}
          >
            {muted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
          </button>

          {!isAudioCall && (
            <>
              <button
                type="button"
                onClick={toggleCamera}
                disabled={!mediaReady || Boolean(error)}
                aria-label={cameraOff ? 'Camera on' : 'Camera off'}
                className={cn(
                  'min-w-[52px] min-h-[52px] flex items-center justify-center rounded-full transition disabled:opacity-40 disabled:cursor-not-allowed',
                  cameraOff ? 'bg-[var(--arv-error)] text-onmedia' : 'bg-white/10 hover:bg-white/20'
                )}
              >
                {cameraOff ? <VideoOff className="w-6 h-6" /> : <Video className="w-6 h-6" />}
              </button>
              <button
                type="button"
                onClick={flipCamera}
                disabled={!mediaReady || Boolean(error) || screenSharing}
                aria-label="Switch camera"
                className="min-w-[52px] min-h-[52px] flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 transition disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <RefreshCw className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={toggleScreenShare}
                disabled={!mediaReady || Boolean(error)}
                aria-label={screenSharing ? 'Stop screen share' : 'Share screen'}
                className={cn(
                  'hidden sm:flex min-w-[52px] min-h-[52px] items-center justify-center rounded-full transition disabled:opacity-40 disabled:cursor-not-allowed',
                  screenSharing ? 'bg-[var(--arv-info)] text-onmedia' : 'bg-white/10 hover:bg-white/20'
                )}
              >
                {screenSharing ? <MonitorOff className="w-5 h-5" /> : <MonitorUp className="w-5 h-5" />}
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => { endCall('Call ended'); }}
            aria-label="End call"
            className="min-w-[60px] min-h-[60px] flex items-center justify-center rounded-full bg-[var(--arv-error)] hover:bg-[var(--arv-error)] shadow-lg"
          >
            <PhoneOff className="w-7 h-7" />
          </button>
        </div>
      )}
    </div>
  );
}

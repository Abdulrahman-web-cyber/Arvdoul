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
import { useTheme } from '@context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { getCallService, CALL_STATUS, CALL_TERMINAL_STATES } from '../services/callService';
import { cn } from '../lib/utils';
import { ArrowLeft, PhoneOff, Mic, MicOff, Video, VideoOff } from "lucide-react";
import { LazyImage } from '../components/Shared/LazyImage';

export default function CallScreen() {
  const { conversationId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { theme } = useTheme();
  const isDark = theme === 'dark';
  const [searchParams] = useSearchParams();
  const isAudioCall = searchParams.get('type') === 'audio';
  // The callee arrives from the incoming-call banner with the ringing call's id.
  // They must *join* that document; only the caller may create one (through the
  // server callable, which enforces whoCanCall / blocks / rate limits).
  const incomingCallId = searchParams.get('callId');
  const isIncoming = searchParams.get('incoming') === '1' || Boolean(incomingCallId);

  const [peer, setPeer] = useState(null); // { id, name, avatar }
  const [status, setStatus] = useState('connecting'); // connecting|ringing|active|ended
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState(null);

  const localRef = useRef(null);
  const remoteRef = useRef(null);
  const pcRef = useRef(null);
  const localStreamRef = useRef(null);
  const callIdRef = useRef(null);
  const unsubRef = useRef(null);
  const iceUnsubRef = useRef(null);
  const timerRef = useRef(null);
  const endedRef = useRef(false);
  const connectedRef = useRef(false);
  const isCallerRef = useRef(false);

  const colors = {
    text: isDark ? 'text-white' : 'text-gray-900',
    secondary: isDark ? 'text-gray-400' : 'text-gray-600',
  };

  const startTimer = useCallback(() => {
    if (timerRef.current) return;
    timerRef.current = setInterval(() => setElapsed((s) => s + 1), 1000);
  }, []);

  const endCall = useCallback(async () => {
    if (endedRef.current) return;
    endedRef.current = true;
    if (unsubRef.current) unsubRef.current();
    if (iceUnsubRef.current) iceUnsubRef.current();
    if (timerRef.current) clearInterval(timerRef.current);
    if (callIdRef.current && user?.uid) {
      // Server-authoritative teardown: a ringing call becomes cancelled /
      // rejected and a connected one becomes ended with the real duration.
      // The plain client write left every call `ringing` until the sweeper
      // recorded it as a missed call.
      await getCallService().finishCall(callIdRef.current, user.uid, {
        connected: connectedRef.current,
        isCaller: isCallerRef.current,
      });
    }
    pcRef.current?.close();
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    setStatus(CALL_STATUS.ENDED);
  }, [user?.uid]);

  const endCallRef = useRef(endCall);
  useEffect(() => {
    endCallRef.current = endCall;
  }, [endCall]);

  useEffect(() => () => { endCallRef.current?.(); }, []);

  useEffect(() => {
    if (!user?.uid || !conversationId) return;
    const init = async () => {
      const svc = getCallService();
      try {
        // Resolve peer from conversation (profile via userService).
        const { participants, peerId, peer: peerInfo } = await svc.resolveCall(conversationId, user.uid);
        setPeer(peerInfo);

        // Local media — audio-only when the caller chose an audio call.
        const stream = await navigator.mediaDevices.getUserMedia(
          isAudioCall ? { audio: true, video: false } : { video: true, audio: true }
        );
        localStreamRef.current = stream;
        if (localRef.current) localRef.current.srcObject = stream;

        // Resolve caller/callee by actual initiation rather than UID ordering.
        const isCaller = !isIncoming;
        isCallerRef.current = isCaller;

        // The caller opens the call through the server callable so the
        // recipient's call privacy, blocks and the rate limit are enforced and
        // the callee is actually notified. The callee joins the existing
        // ringing document (the banner passes its id) instead of creating a
        // second one under a different id.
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
        callIdRef.current = callId;
        setStatus(CALL_STATUS.RINGING);

        // Peer connection using server-resolved STUN/TURN ICE configuration.
        const iceConfig = svc.getIceConfiguration(serverIceConfig);
        const pc = new RTCPeerConnection({ iceServers: iceConfig.iceServers });
        pcRef.current = pc;
        stream.getTracks().forEach((t) => pc.addTrack(t, stream));
        pc.ontrack = (e) => {
          if (remoteRef.current && e.streams[0]) remoteRef.current.srcObject = e.streams[0];
        };
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === 'connected') {
            connectedRef.current = true;
            setStatus(CALL_STATUS.ACTIVE);
            startTimer();
            if (callIdRef.current) {
              svc.updateCallSessionState(callIdRef.current, 'connected', 'webrtc_connected').catch(logIgnored('src/screens/CallScreen.jsx:160'));
            }
          } else if (['failed', 'disconnected'].includes(pc.connectionState) && !endedRef.current) {
            setError('Connection lost.');
          }
        };

        // Local ICE candidates → signaling doc.
        pc.onicecandidate = (e) => {
          if (e.candidate) svc.addIceCandidate(callId, e.candidate, user.uid).catch((err) => {
            console.warn('ICE candidate publish failed', err?.message);
          });
        };
        // Remote ICE candidates ← signaling doc.
        iceUnsubRef.current = await svc.subscribeToIce(callId, user.uid, async (candidate) => {
          try { await pc.addIceCandidate(candidate); } catch (e) { /* stale/duplicate candidate */ }
        });

        // Offer/answer/status exchange.
        unsubRef.current = await svc.subscribe(callId, async (data) => {
          if (CALL_TERMINAL_STATES.includes(data.status) && !endedRef.current) {
            const label =
              data.status === CALL_STATUS.REJECTED
                ? 'Call declined'
                : data.status === CALL_STATUS.CANCELLED
                  ? 'Call cancelled'
                  : data.status === CALL_STATUS.TIMED_OUT || data.status === CALL_STATUS.MISSED
                    ? 'No answer'
                    : 'Call ended';
            endCall();
            toast.info(label);
            return;
          }
          if (data.offer && !isCaller && !pc.currentRemoteDescription) {
            await pc.setRemoteDescription(data.offer);
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            await svc.setAnswer(callId, answer);
            await svc.respondToCall(callId, 'accept').catch((err) => {
              console.warn('Call accept could not be recorded', err?.message);
            });
            connectedRef.current = true;
            setStatus(CALL_STATUS.ACTIVE);
            startTimer();
          } else if (data.answer && isCaller && !pc.currentRemoteDescription) {
            await pc.setRemoteDescription(data.answer);
            connectedRef.current = true;
            setStatus(CALL_STATUS.ACTIVE);
            startTimer();
          }
        });

        if (isCaller) {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          await svc.setOffer(callId, offer);
        }
      } catch (err) {
        setError(err?.message || 'Could not start the call.');
        toast.error('Could not start the call.');
      }
    };
    init();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, user?.uid, isAudioCall, isIncoming, incomingCallId]);

  const toggleMute = () => {
    const audio = localStreamRef.current?.getAudioTracks()[0];
    if (audio) { audio.enabled = !audio.enabled; setMuted(!audio.enabled); }
  };
  const toggleCamera = () => {
    const video = localStreamRef.current?.getVideoTracks()[0];
    if (video) { video.enabled = !video.enabled; setCameraOff(!video.enabled); }
  };

  const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

  return (
    <div className="min-h-screen bg-[#03071B] text-white flex flex-col">
      {/* Header */}
      <div className="flex items-center gap-3 px-4 py-3 border-b border-white/10 bg-[#050B24]/80">
        <button type="button" onClick={() => { endCall(); navigate(-1); }} aria-label="Back" className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-arvdoul-purple">
          <ArrowLeft className="w-5 h-5" aria-hidden="true" />
        </button>
        <div>
          <p className="font-semibold">{peer?.name || 'Call'}</p>
          <p className="text-xs text-slate-400 tabular-nums">{status === 'active' ? fmt(elapsed) : status === 'ringing' ? 'Ringing…' : status}</p>
        </div>
      </div>

      {/* Video area */}
      <div className="flex-1 relative">
        {/* Remote video */}
        <video ref={remoteRef} autoPlay playsInline className="absolute inset-0 w-full h-full object-cover" />
        {status !== 'active' && !error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
            {peer?.avatar ? (
              <LazyImage src={peer.avatar} alt={peer.name} className="w-24 h-24 rounded-full object-cover" />
            ) : (
              <div className="w-24 h-24 rounded-full bg-arvdoul-gradient flex items-center justify-center text-4xl font-bold">
                {(peer?.name || 'U').charAt(0).toUpperCase()}
              </div>
            )}
            <p className="text-slate-300 text-sm">{error || (status === 'ringing' ? 'Waiting for answer…' : 'Connecting…')}</p>
          </div>
        )}

        {/* Local video (PiP) — hidden for audio-only calls */}
        {!isAudioCall && (
          <div className="absolute bottom-4 right-4 w-28 h-40 rounded-xl overflow-hidden border-2 border-white/20 bg-gray-900">
            <video ref={localRef} autoPlay playsInline muted className="w-full h-full object-cover" />
          </div>
        )}
      </div>

      {/* Controls */}
      <div className="flex items-center justify-center gap-6 py-6">
        <button type="button" onClick={toggleMute} aria-label={muted ? 'Unmute' : 'Mute'} className={cn('p-4 rounded-full transition', muted ? 'bg-red-500' : 'bg-white/10 hover:bg-white/20')}>
          {muted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
        </button>
        <button type="button" onClick={() => { endCall(); navigate(-1); }} aria-label="End call" className="p-5 rounded-full bg-red-500 hover:bg-red-600">
          <PhoneOff className="w-7 h-7" />
        </button>
        {!isAudioCall && (
          <button type="button" onClick={toggleCamera} aria-label={cameraOff ? 'Camera on' : 'Camera off'} className={cn('p-4 rounded-full transition', cameraOff ? 'bg-red-500' : 'bg-white/10 hover:bg-white/20')}>
            {cameraOff ? <VideoOff className="w-6 h-6" /> : <Video className="w-6 h-6" />}
          </button>
        )}
      </div>
    </div>
  );
}

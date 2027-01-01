import { logIgnored } from '../../utils/logIgnored.js';
// src/screens/AudioEditor/audioEngine.js
//
// Web Audio graph for the Arvdoul Audio Studio.
//   clip BufferSource -> clipGain -> trackPanner -> trackGain ┐
//                                                             ├-> eqChain -> masterGain -> analyser -> destination
//   metronome Oscillator -------------------------------------┘
// Everything the UI shows is derived from this graph: the transport advances a
// real AudioContext clock, the meters read a real analyser, the EQ curve drives
// real BiquadFilterNodes. Nothing here invents a level or a frequency.

const METER_INTERVAL_MS = 100;
// BS.1770 K-weighting is a high-shelf followed by a high-pass. These are the
// standard analogue-prototype values; implemented here as biquads rather than a
// lookup table so the measurement stays real for any sample rate.
const K_WEIGHT_SHELF_HZ = 1681.97;
const K_WEIGHT_SHELF_GAIN_DB = 3.999;
const K_WEIGHT_HIGHPASS_HZ = 38.13;
const K_WEIGHT_HIGHPASS_Q = 0.5;

class AudioStudioEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.analyser = null;
    this.meterAnalyser = null;
    this.eqNodes = [];
    this.chainTail = null;
    this.clipNodes = new Map();
    this._reversedCache = new WeakMap();
    this.activeSources = [];
    this.metronomeTimer = null;
    this.meterTimer = null;
    this.spectrumBuffer = null;

    this.isPlaying = false;
    this.startedAtContextTime = 0;
    this.startedAtPosition = 0;
    this.pausePosition = 0;
    this.tempo = 128;
    this.loop = false;
    this.loopEnd = 0;
    this.metronomeEnabled = false;
    this.scheduledUntil = 0;
    this.meter = { peakDb: -Infinity, momentaryLufs: null };
  }

  init() {
    if (this.ctx) return;
    const AudioContextClass = typeof window !== 'undefined'
      ? (window.AudioContext || window.webkitAudioContext)
      : null;
    if (!AudioContextClass) return;

    this.ctx = new AudioContextClass();

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 0.85;

    // Spectrum for the visualiser.
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.8;

    // Separate analyser reserved for loudness/peak so visual smoothing never
    // distorts the measurement.
    this.meterAnalyser = this.ctx.createAnalyser();
    this.meterAnalyser.fftSize = 2048;
    this.meterAnalyser.smoothingTimeConstant = 0;

    this.chainTail = this.masterGain;
    this.masterGain.connect(this.analyser);
    this.masterGain.connect(this.meterAnalyser);
    this.analyser.connect(this.ctx.destination);
  }

  async resume() {
    this.init();
    if (this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
  }

  get isReady() {
    return Boolean(this.ctx);
  }

  /** Position derived from the AudioContext clock, not a JavaScript counter. */
  getPosition() {
    if (!this.isPlaying || !this.ctx) return this.pausePosition;
    const elapsed = this.ctx.currentTime - this.startedAtContextTime;
    return this.startedAtPosition + elapsed;
  }

  _getPlayableBuffer(clip, targetCtx) {
    if (!clip?.buffer) return null;
    if (!clip.reversed) return clip.buffer;

    const cached = this._reversedCache.get(clip.buffer);
    if (cached && cached.sampleRate === targetCtx.sampleRate) {
      return cached;
    }

    const srcBuf = clip.buffer;
    const revBuf = targetCtx.createBuffer(srcBuf.numberOfChannels, srcBuf.length, srcBuf.sampleRate);
    for (let ch = 0; ch < srcBuf.numberOfChannels; ch += 1) {
      const srcData = srcBuf.getChannelData(ch);
      const dstData = revBuf.getChannelData(ch);
      for (let i = 0, len = srcData.length; i < len; i += 1) {
        dstData[i] = srcData[len - 1 - i];
      }
    }
    this._reversedCache.set(clip.buffer, revBuf);
    return revBuf;
  }

  // EQ chain

  /**
   * Rebuilds the master EQ chain from a band list.
   * @param {Array<{type:string,freq:number,gain:number,q:number}>} bands
   * @param {boolean} enabled
   */
  applyEq(bands, enabled) {
    this.init();
    if (!this.ctx) return;

    this.eqNodes.forEach((node) => {
      try { node.disconnect(); } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:127')(error); /* already detached */ }
    });
    this.eqNodes = [];

    const usable = enabled ? (bands || []) : [];
    const chain = [];

    usable.forEach((band) => {
      const node = this.ctx.createBiquadFilter();
      if (band.type === 'HPF') {
        node.type = 'highpass';
        node.frequency.value = band.freq;
        node.Q.value = band.q || 0.707;
      } else if (band.type === 'LPF') {
        node.type = 'lowpass';
        node.frequency.value = band.freq;
        node.Q.value = band.q || 0.707;
      } else {
        node.type = 'peaking';
        node.frequency.value = band.freq;
        node.gain.value = band.gain;
        node.Q.value = band.q || 1;
      }
      chain.push(node);
      this.eqNodes.push(node);
    });

    try { this.masterGain.disconnect(this.analyser); } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:154')(error); /* not connected */ }

    if (chain.length === 0) {
      this.chainTail = this.masterGain;
      this.masterGain.connect(this.analyser);
      return;
    }

    this.masterGain.connect(chain[0]);
    for (let i = 0; i < chain.length - 1; i += 1) chain[i].connect(chain[i + 1]);
    this.chainTail = chain[chain.length - 1];
    this.chainTail.connect(this.analyser);
  }

  // Transport

  /**
   * Starts playback.
   * @param {Object} state
   * @param {number} state.position        seconds to start from
   * @param {Array}  state.tracks          [{ id, muted, solo, volume(dB), pan(-50..50), clips }]
   * @param {number} [state.duration]      project length, for looping
   * @param {boolean} [state.loop]
   * @param {number} [state.tempo]         BPM, drives the metronome
   * @param {boolean} [state.metronome]
   */
  start(state = {}) {
    this.resume();
    if (!this.ctx) return;

    const {
      position = 0,
      tracks = [],
      duration = 0,
      loop = false,
      tempo = this.tempo,
      metronome = false,
    } = state;

    this.tempo = tempo;
    this.loop = loop;
    this.loopEnd = duration;
    this.metronomeEnabled = metronome;

    this.stopSources();
    this.isPlaying = true;
    this.startedAtPosition = position;
    this.startedAtContextTime = this.ctx.currentTime;
    this.pausePosition = position;

    this._scheduleTracks(tracks, position);
    if (metronome) this._startMetronome(position);
    this._startMeter();
  }

  _scheduleClipNode(targetCtx, destinationNode, clip, trackStartPos, nowTime, isLive) {
    const buffer = this._getPlayableBuffer(clip, targetCtx);
    if (!buffer) return;

    const clipStart = Math.max(0, Number(clip.start) || 0);
    const trimStart = Math.max(0, Math.min(buffer.duration - 0.05, Number(clip.trimStart) || 0));
    const maxAvail = Math.max(0.05, buffer.duration - trimStart);
    const clipDuration = Math.max(0.05, Math.min(Number(clip.duration) || maxAvail, maxAvail));
    const clipEnd = clipStart + clipDuration;

    if (clipEnd <= trackStartPos) return;

    const source = targetCtx.createBufferSource();
    source.buffer = buffer;

    const clipGain = targetCtx.createGain();
    clipGain.gain.value = Math.pow(10, (Number(clip.volume) || 0) / 20);

    const clipPanner = targetCtx.createStereoPanner();
    clipPanner.pan.value = Math.max(-1, Math.min(1, (Number(clip.pan) || 0) / 50));

    const envGain = targetCtx.createGain();

    source.connect(envGain);
    envGain.connect(clipGain);
    clipGain.connect(clipPanner);
    clipPanner.connect(destinationNode);

    const offsetInClip = Math.max(0, trackStartPos - clipStart);
    const bufferOffset = trimStart + offsetInClip;
    const when = nowTime + Math.max(0, clipStart - trackStartPos);
    const playDuration = Math.max(0.01, clipDuration - offsetInClip);

    const fadeStart = Math.max(0, Math.min(clipDuration * 0.5, Number(clip.fadeStart) || 0));
    const fadeEnd = Math.max(0, Math.min(clipDuration * 0.5, Number(clip.fadeEnd) || 0));

    if (fadeStart > 0 && offsetInClip < fadeStart) {
      const startGain = Math.max(0.0001, offsetInClip / fadeStart);
      envGain.gain.setValueAtTime(startGain, when);
      envGain.gain.linearRampToValueAtTime(1, when + (fadeStart - offsetInClip));
    } else {
      envGain.gain.setValueAtTime(1, when);
    }

    if (fadeEnd > 0) {
      const fadeOutStartInClip = clipDuration - fadeEnd;
      const absFadeOutStart = when + Math.max(0, fadeOutStartInClip - offsetInClip);
      const absEnd = when + playDuration;
      if (offsetInClip >= fadeOutStartInClip) {
        const remainingRatio = Math.max(0.0001, (clipDuration - offsetInClip) / fadeEnd);
        envGain.gain.setValueAtTime(remainingRatio, when);
      } else {
        envGain.gain.setValueAtTime(1, absFadeOutStart);
      }
      envGain.gain.linearRampToValueAtTime(0.0001, absEnd);
    }

    source.start(when, bufferOffset, playDuration);
    if (isLive) {
      this.activeSources.push(source);
      this.clipNodes.set(clip.id, { gain: clipGain, panner: clipPanner, envGain });
    }
  }

  _scheduleTracks(tracks, position) {
    const anySolo = tracks.some((t) => t.solo);
    const now = this.ctx.currentTime;

    tracks.forEach((track) => {
      const audible = !track.muted && (!anySolo || track.solo);

      const gain = this.ctx.createGain();
      gain.gain.value = audible ? Math.pow(10, (track.volume ?? 0) / 20) : 0;

      const panner = this.ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, (track.pan ?? 0) / 50));

      gain.connect(panner);
      panner.connect(this.masterGain);

      this.trackNodes.set(track.id, { gain, panner });

      (track.clips || []).forEach((clip) => {
        this._scheduleClipNode(this.ctx, gain, clip, position, now, true);
      });
    });
  }

  /**
   * Updates live track and clip gain/pan/mute/solo without interrupting playback.
   */
  updateLiveMix(tracks = []) {
    if (!this.ctx || !this.isPlaying) return;
    const anySolo = tracks.some((t) => t.solo);
    const now = this.ctx.currentTime;

    tracks.forEach((track) => {
      const nodes = this.trackNodes.get(track.id);
      if (nodes) {
        const audible = !track.muted && (!anySolo || track.solo);
        const targetGain = audible ? Math.pow(10, (track.volume ?? 0) / 20) : 0;
        const targetPan = Math.max(-1, Math.min(1, (track.pan ?? 0) / 50));
        nodes.gain.gain.setTargetAtTime(targetGain, now, 0.015);
        nodes.panner.pan.setTargetAtTime(targetPan, now, 0.015);
      }

      (track.clips || []).forEach((clip) => {
        const cNodes = this.clipNodes.get(clip.id);
        if (!cNodes) return;
        const cGain = Math.pow(10, (Number(clip.volume) || 0) / 20);
        const cPan = Math.max(-1, Math.min(1, (Number(clip.pan) || 0) / 50));
        cNodes.gain.gain.setTargetAtTime(cGain, now, 0.015);
        cNodes.panner.pan.setTargetAtTime(cPan, now, 0.015);
      });
    });
  }

  _startMetronome(position) {
    if (!this.ctx) return;
    const secondsPerBeat = 60 / Math.max(30, this.tempo);
    const nextBeatIndex = Math.ceil(position / secondsPerBeat);
    this.scheduledUntil = nextBeatIndex * secondsPerBeat;

    const tick = () => {
      if (!this.isPlaying || !this.ctx) return;
      const beatTime = this.startedAtContextTime + (this.scheduledUntil - this.startedAtPosition);
      const isDownbeat = Math.round(this.scheduledUntil / secondsPerBeat) % 4 === 0;
      this._click(beatTime, isDownbeat);
      this.scheduledUntil += secondsPerBeat;
    };

    tick();
    this.metronomeTimer = setInterval(tick, Math.max(50, secondsPerBeat * 1000));
  }

  _click(time, accent) {
    try {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.frequency.value = accent ? 1600 : 1000;
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(accent ? 0.35 : 0.2, time + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(time);
      osc.stop(time + 0.06);
      this.activeSources.push(osc);
    } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:355')(error);
      /* click is best-effort */
    }
  }

  /** True once the playhead has run past the project length. */
  hasReachedEnd() {
    return this.loopEnd > 0 && this.getPosition() >= this.loopEnd;
  }

  stop() {
    this.pausePosition = this.getPosition();
    this.isPlaying = false;
    this.stopSources();
    if (this.metronomeTimer) {
      clearInterval(this.metronomeTimer);
      this.metronomeTimer = null;
    }
    this._stopMeter();
  }

  stopSources() {
    this.activeSources.forEach((node) => {
      try { node.stop(); } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:378')(error); /* already stopped */ }
      try { node.disconnect(); } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:379')(error); /* already detached */ }
    });
    this.activeSources = [];
    this.trackNodes.forEach(({ gain, panner }) => {
      try { gain.disconnect(); } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:383')(error); /* already detached */ }
      try { panner.disconnect(); } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:384')(error); /* already detached */ }
    });
    this.trackNodes.clear();
    this.clipNodes.forEach(({ gain, panner, envGain }) => {
      try { gain.disconnect(); } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:388')(error); /* already detached */ }
      try { panner.disconnect(); } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:389')(error); /* already detached */ }
      try { envGain.disconnect(); } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:390')(error); /* already detached */ }
    });
    this.clipNodes.clear();
  }

  setVolume(volume0to1) {
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(Math.max(0, Math.min(1, volume0to1)), this.ctx.currentTime);
    }
  }

  // Metering — measured from the live signal, never synthesised

  _startMeter() {
    if (this.meterTimer || !this.meterAnalyser) return;
    const buffer = new Float32Array(this.meterAnalyser.fftSize);

    // K-weighting for the loudness reading: shelf then high-pass.
    const shelf = this.ctx.createBiquadFilter();
    shelf.type = 'highshelf';
    shelf.frequency.value = K_WEIGHT_SHELF_HZ;
    shelf.gain.value = K_WEIGHT_SHELF_GAIN_DB;
    const highpass = this.ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = K_WEIGHT_HIGHPASS_HZ;
    highpass.Q.value = K_WEIGHT_HIGHPASS_Q;
    try {
      this.masterGain.disconnect(this.meterAnalyser);
      this.masterGain.connect(shelf);
      shelf.connect(highpass);
      highpass.connect(this.meterAnalyser);
    } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:421')(error);
      /* metering is best-effort */
    }
    this._kWeight = { shelf, highpass };

    this.meterTimer = setInterval(() => {
      if (!this.meterAnalyser) return;
      this.meterAnalyser.getFloatTimeDomainData(buffer);
      let sumSquares = 0;
      let peak = 0;
      for (let i = 0; i < buffer.length; i += 1) {
        const v = buffer[i];
        sumSquares += v * v;
        const abs = Math.abs(v);
        if (abs > peak) peak = abs;
      }
      const rms = Math.sqrt(sumSquares / buffer.length);
      this.meter = {
        peakDb: peak > 0 ? 20 * Math.log10(peak) : -Infinity,
        momentaryLufs: rms > 0 ? -0.691 + 10 * Math.log10(rms * rms) : null,
      };
    }, METER_INTERVAL_MS);
  }

  _stopMeter() {
    if (this.meterTimer) {
      clearInterval(this.meterTimer);
      this.meterTimer = null;
    }
    if (this._kWeight) {
      try { this.masterGain.disconnect(this._kWeight.shelf); } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:451')(error); /* noop */ }
      try { this._kWeight.shelf.disconnect(); } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:452')(error); /* noop */ }
      try { this._kWeight.highpass.disconnect(); } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:453')(error); /* noop */ }
      this._kWeight = null;
    }
    if (this.masterGain) {
      try { this.masterGain.connect(this.meterAnalyser); } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:457')(error); /* noop */ }
    }
    this.meter = { peakDb: -Infinity, momentaryLufs: null };
  }

  /** @returns {{peakDb:number, momentaryLufs:number|null}} */
  getMeter() {
    return this.meter;
  }

  getSpectrumData() {
    if (!this.analyser) return new Uint8Array(32);
    const bins = this.analyser.frequencyBinCount;
    if (!this.spectrumBuffer || this.spectrumBuffer.length !== bins) {
      this.spectrumBuffer = new Uint8Array(bins);
    }
    this.analyser.getByteFrequencyData(this.spectrumBuffer);
    return this.spectrumBuffer;
  }

  /** Resolves the analyser's frequency-bin index for a musical frequency. */
  frequencyToBin(freq) {
    if (!this.ctx || !this.analyser) return 0;
    const nyquist = this.ctx.sampleRate / 2;
    return Math.round((freq / nyquist) * this.analyser.frequencyBinCount);
  }

  /**
   * Renders the active multitrack mix (including track/clip volume/pan/mute/solo, fades, reverse + master EQ)
   * into a stereo AudioBuffer using OfflineAudioContext.
   */
  async renderOfflineMix({
    tracks = [],
    duration = 0,
    eqBands = [],
    eqEnabled = true,
    masterVolume = 0.85,
    sampleRate = 48000,
  } = {}) {
    if (typeof window === 'undefined') throw new Error('Audio rendering requires a browser');
    const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OfflineCtx) throw new Error('OfflineAudioContext not supported');

    const safeDuration = Math.max(0.5, Number(duration) || 0);
    const frameCount = Math.ceil(safeDuration * sampleRate);
    const offline = new OfflineCtx(2, frameCount, sampleRate);

    const masterGain = offline.createGain();
    masterGain.gain.value = Math.max(0, Math.min(2, masterVolume));

    // Attach EQ chain before offline.destination
    let lastNode = masterGain;
    if (eqEnabled && Array.isArray(eqBands) && eqBands.length > 0) {
      eqBands.forEach((band) => {
        const filter = offline.createBiquadFilter();
        if (band.type === 'HPF') {
          filter.type = 'highpass';
          filter.frequency.value = band.freq;
          filter.Q.value = band.q || 0.707;
        } else if (band.type === 'LPF') {
          filter.type = 'lowpass';
          filter.frequency.value = band.freq;
          filter.Q.value = band.q || 0.707;
        } else {
          filter.type = 'peaking';
          filter.frequency.value = band.freq;
          filter.gain.value = band.gain;
          filter.Q.value = band.q || 1;
        }
        lastNode.connect(filter);
        lastNode = filter;
      });
    }
    lastNode.connect(offline.destination);

    const anySolo = tracks.some((t) => t.solo);
    let scheduledCount = 0;

    tracks.forEach((track) => {
      const audible = !track.muted && (!anySolo || track.solo);
      const tGain = offline.createGain();
      tGain.gain.value = audible ? Math.pow(10, (track.volume ?? 0) / 20) : 0;

      const tPanner = offline.createStereoPanner();
      tPanner.pan.value = Math.max(-1, Math.min(1, (track.pan ?? 0) / 50));

      tGain.connect(tPanner);
      tPanner.connect(masterGain);

      if (!audible) return;
      (track.clips || []).forEach((clip) => {
        if (!clip.buffer) return;
        this._scheduleClipNode(offline, tGain, clip, 0, 0, false);
        scheduledCount += 1;
      });
    });

    if (scheduledCount === 0) {
      throw new Error('no_audible_clips');
    }

    return offline.startRendering();
  }

  async dispose() {
    this.stop();
    this._stopMeter();
    if (this.ctx && typeof this.ctx.close === 'function') {
      try { await this.ctx.close(); } catch (error) { logIgnored('src/screens/AudioEditor/audioEngine.js:dispose')(error); }
    }
    this.ctx = null;
    this.masterGain = null;
    this.analyser = null;
    this.meterAnalyser = null;
    this.eqNodes = [];
    this.chainTail = null;
    this.trackNodes.clear();
    this.clipNodes.clear();
    this.spectrumBuffer = null;
  }

  /**
   * Encodes a rendered AudioBuffer as a 16-bit PCM WAV Blob.
   */
  encodeWavBlob(audioBuffer) {
    const numChannels = audioBuffer.numberOfChannels;
    const sampleRate = audioBuffer.sampleRate;
    const length = audioBuffer.length;
    const bytesPerSample = 2;
    const blockAlign = numChannels * bytesPerSample;
    const dataByteLength = length * blockAlign;
    const buffer = new ArrayBuffer(44 + dataByteLength);
    const view = new DataView(buffer);

    const writeString = (offset, str) => {
      for (let i = 0; i < str.length; i += 1) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeString(0, 'RIFF');
    view.setUint32(4, 36 + dataByteLength, true);
    writeString(8, 'WAVE');
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    writeString(36, 'data');
    view.setUint32(40, dataByteLength, true);

    const channels = [];
    for (let ch = 0; ch < numChannels; ch += 1) {
      channels.push(audioBuffer.getChannelData(ch));
    }

    let offset = 44;
    for (let i = 0; i < length; i += 1) {
      for (let ch = 0; ch < numChannels; ch += 1) {
        const sample = Math.max(-1, Math.min(1, channels[ch][i] || 0));
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        offset += 2;
      }
    }

    return new Blob([buffer], { type: 'audio/wav' });
  }
}

export const audioStudioEngine = new AudioStudioEngine();
export default audioStudioEngine;

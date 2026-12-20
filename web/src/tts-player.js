// Real-time WebAudio TTS playback queue + AnalyserNode lip-sync + sentence chunker.

const SENTENCE_RE = /([.!?\n]+)(\s+|$)/;

export function cleanTextForSpeech(raw, stripCode = true) {
  if (!raw) return '';
  let text = String(raw);
  if (stripCode) {
    text = text.replace(/```[\s\S]*?```/g, ' ');
  }
  // Strip MEDIA: lines and inline markdown
  text = text
    .replace(/\[mood:[a-zA-Z_]+(?::[0-9.]+)?\]/g, ' ')
    .replace(/^MEDIA:.*$/gm, ' ')
    .replace(/::preview\{[^}]*\}/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*_~#>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text;
}

function base64ToArrayBuffer(b64) {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

function audioBufferToWav(buffer) {
  const numChannels = Math.min(2, buffer.numberOfChannels || 1);
  const sampleRate = buffer.sampleRate;
  const length = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = length * blockAlign;
  const out = new ArrayBuffer(44 + dataSize);
  const dv = new DataView(out);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i += 1) dv.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  dv.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, numChannels, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * blockAlign, true);
  dv.setUint16(32, blockAlign, true);
  dv.setUint16(34, 16, true);
  writeStr(36, 'data');
  dv.setUint32(40, dataSize, true);
  const channels = [];
  for (let c = 0; c < numChannels; c += 1) channels.push(buffer.getChannelData(c));
  let off = 44;
  for (let i = 0; i < length; i += 1) {
    for (let c = 0; c < numChannels; c += 1) {
      const s = Math.max(-1, Math.min(1, channels[c][i]));
      dv.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      off += 2;
    }
  }
  return out;
}

function patchWavSampleRate(arrayBuffer, pitchRatio) {
  if (!arrayBuffer || arrayBuffer.byteLength < 44) return null;
  const copy = arrayBuffer.slice(0);
  const dv = new DataView(copy);
  // Check 'RIFF' and 'WAVE'
  if (dv.getUint32(0, false) !== 0x52494646 || dv.getUint32(8, false) !== 0x57415645) {
    return null;
  }
  let pos = 12;
  while (pos + 8 <= copy.byteLength) {
    const chunkId = dv.getUint32(pos, false);
    const chunkSize = dv.getUint32(pos + 4, true);
    if (chunkId === 0x666d7420 && pos + 24 <= copy.byteLength) {
      // 'fmt ' chunk
      const origSr = dv.getUint32(pos + 12, true);
      const blockAlign = dv.getUint16(pos + 20, true);
      if (!origSr || !blockAlign) return null;
      const newSr = Math.max(8000, Math.min(96000, Math.round(origSr * pitchRatio)));
      dv.setUint32(pos + 12, newSr, true);
      dv.setUint32(pos + 16, newSr * blockAlign, true);
      return { buffer: copy, actualRatio: newSr / origSr };
    }
    pos += 8 + chunkSize + (chunkSize & 1);
  }
  return null;
}

export function createTtsPlayer({
  synthesize,
  onLipSync,
  onPlayingChange,
  onError,
}) {
  let audioCtx = null;
  let gainNode = null;
  let analyser = null;
  let freqData = null;
  let rafId = 0;
  let currentSource = null;
  let mediaEl = null;
  let mediaSrc = null;
  let currentBlobUrl = '';
  let currentPitchRatio = 1.0;
  let cancelMediaPlay = null;
  let playing = false;
  let disposed = false;
  let generation = 0;

  let enabled = true;
  let muted = false;
  let volume = 0.9;
  let speed = 1.0;
  let pitch = 0.0;
  let voice = 'azelma';
  let stripCode = true;
  let lipGate = 0.095;
  let lipSmoothing = 0.45;
  let lipMaxStack = 0.55;

  // Streaming sentence buffer
  let streamBuf = '';
  let inCodeFence = false;
  let queue = []; // Array<{ text, promise }>
  let draining = false;

  function ensureAudio() {
    if (audioCtx) {
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      return audioCtx;
    }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    audioCtx = new Ctx();
    audioCtx.__hermesAvatarOwn = true;
    gainNode = audioCtx.createGain();
    gainNode.gain.value = muted ? 0 : volume;
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = lipSmoothing;
    freqData = new Uint8Array(analyser.frequencyBinCount);
    analyser.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    return audioCtx;
  }

  function setPlaying(next) {
    if (playing === next) return;
    playing = next;
    onPlayingChange?.(next);
    if (!next) {
      onLipSync?.({ aa: 0, ih: 0, ou: 0, active: false });
    }
  }

  function bandAvg(binStart, binEnd) {
    if (!freqData) return 0;
    const s = Math.max(0, Math.min(freqData.length - 1, binStart));
    const e = Math.max(s + 1, Math.min(freqData.length, binEnd));
    let sum = 0;
    for (let i = s; i < e; i += 1) sum += freqData[i];
    return sum / ((e - s) * 255);
  }

  function tickLipSync() {
    if (disposed || !playing || !analyser || !audioCtx) {
      rafId = 0;
      return;
    }
    rafId = requestAnimationFrame(tickLipSync);
    analyser.getByteFrequencyData(freqData);

    const nyquist = audioCtx.sampleRate / 2;
    const hzPerBin = nyquist / analyser.frequencyBinCount;
    const toBin = (hz) => Math.round(hz / hzPerBin);

    // Formant energy bands for vowel blendshapes (soft-knee gate -> smooth close)
    const low = bandAvg(toBin(140), toBin(420));     // rounded ou
    const mid = bandAvg(toBin(420), toBin(1200));    // open jaw aa
    const high = bandAvg(toBin(1300), toBin(3200));  // front vowel / consonant ih

    const gate = lipGate;
    const shape = (v, gain) => {
      const x = Math.min(1, Math.max(0, (v - gate) * gain));
      return Math.pow(x, 1.4);
    };
    let aa = shape(mid * 0.72 + low * 0.28, 1.45);
    let ih = shape(high, 1.15) * 0.3;
    let ou = shape(Math.max(0, low - high * 0.4), 1.2) * 0.42;

    // Normalize total vowel stack so mouth opens naturally instead of unhinging
    const sum = aa + ih + ou;
    const maxStack = lipMaxStack;
    if (sum > maxStack) {
      const s = maxStack / sum;
      aa *= s;
      ih *= s;
      ou *= s;
    }

    onLipSync?.({ aa, ih, ou, active: true });
  }

  function startLipLoop() {
    if (!rafId && !disposed) {
      rafId = requestAnimationFrame(tickLipSync);
    }
  }

  function stopLipLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function ensureMediaEl(ctx) {
    if (mediaEl) return mediaEl;
    if (typeof Audio === 'undefined' || !ctx || !analyser) return null;
    try {
      const el = new Audio();
      el.preload = 'auto';
      mediaSrc = ctx.createMediaElementSource(el);
      mediaSrc.connect(analyser);
      mediaEl = el;
      return el;
    } catch {
      return null;
    }
  }

  function releaseBlobUrl() {
    if (currentBlobUrl) {
      try {
        URL.revokeObjectURL(currentBlobUrl);
      } catch {
        // ignore
      }
      currentBlobUrl = '';
    }
  }

  function playAudioBuffer(buffer, gen, applyFallbackTransform = false) {
    return new Promise((resolve) => {
      if (disposed || gen !== generation) {
        resolve();
        return;
      }
      const ctx = ensureAudio();
      if (!ctx) {
        resolve();
        return;
      }
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      if (applyFallbackTransform) {
        src.playbackRate.value = speed;
        if (src.detune) src.detune.value = pitch * 100;
      }
      src.connect(analyser);
      currentSource = src;
      setPlaying(true);
      startLipLoop();
      src.onended = () => {
        if (currentSource === src) currentSource = null;
        resolve();
      };
      try {
        src.start(0);
      } catch {
        if (currentSource === src) currentSource = null;
        resolve();
      }
    });
  }

  function playWithMediaElement(ab, gen, mime = 'audio/wav') {
    const ctx = ensureAudio();
    const el = ensureMediaEl(ctx);
    if (!el) return Promise.resolve(false);

    const needPitch = Math.abs(pitch) > 0.05;
    let mediaBuf = ab;
    let actualRatio = 1.0;
    if (needPitch) {
      const patched = patchWavSampleRate(ab, Math.pow(2, pitch / 12));
      if (!patched) return Promise.resolve(false);
      mediaBuf = patched.buffer;
      actualRatio = patched.actualRatio;
    }

    return new Promise((resolve) => {
      if (disposed || gen !== generation) {
        resolve(true);
        return;
      }
      releaseBlobUrl();
      const blob = new Blob([mediaBuf], { type: mime || 'audio/wav' });
      const url = URL.createObjectURL(blob);
      currentBlobUrl = url;
      currentPitchRatio = actualRatio;

      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        el.onended = null;
        el.onerror = null;
        if (cancelMediaPlay === abortFn) cancelMediaPlay = null;
        releaseBlobUrl();
        resolve(ok);
      };
      const abortFn = () => {
        try {
          el.pause();
          el.removeAttribute('src');
          el.load();
        } catch {
          // ignore
        }
        finish(true);
      };
      cancelMediaPlay = abortFn;

      el.onended = () => finish(true);
      el.onerror = () => finish(false);
      const rate = Math.max(0.25, Math.min(4.0, speed / actualRatio));
      el.defaultPlaybackRate = rate;
      el.src = url;
      el.preservesPitch = true;
      el.mozPreservesPitch = true;
      el.webkitPreservesPitch = true;
      el.playbackRate = rate;
      setPlaying(true);
      startLipLoop();
      const p = el.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => finish(false));
      }
    });
  }

  async function drainQueue() {
    if (draining || disposed) return;
    draining = true;
    const myGen = generation;
    try {
      while (queue.length > 0 && !disposed && myGen === generation) {
        const item = queue.shift();
        let res;
        try {
          res = await item.promise;
        } catch (err) {
          onError?.(err);
          continue;
        }
        if (disposed || myGen !== generation) break;
        if (!res?.audio_b64 && !res?.arrayBuffer) continue;
        const ctx = ensureAudio();
        if (!ctx) continue;
        try {
          const ab = res.arrayBuffer || base64ToArrayBuffer(res.audio_b64);
          const mime = res.mime || 'audio/wav';
          const useTransform = Math.abs(speed - 1.0) > 0.005 || Math.abs(pitch) > 0.05;
          const needPitch = Math.abs(pitch) > 0.05;
          let decoded = null;
          if (useTransform) {
            let mediaBuf = ab;
            let mediaMime = mime;
            if (needPitch && mime !== 'audio/wav') {
              decoded = await ctx.decodeAudioData(ab.slice(0));
              if (disposed || myGen !== generation) break;
              mediaBuf = audioBufferToWav(decoded);
              mediaMime = 'audio/wav';
            }
            const ok = await playWithMediaElement(mediaBuf, myGen, mediaMime);
            if (ok || disposed || myGen !== generation) continue;
          }
          if (!decoded) {
            decoded = await ctx.decodeAudioData(ab.slice(0));
            if (disposed || myGen !== generation) break;
          }
          await playAudioBuffer(decoded, myGen, useTransform);
        } catch (err) {
          onError?.(err);
        }
      }
    } finally {
      draining = false;
      if (queue.length === 0 || myGen !== generation) {
        stopLipLoop();
        setPlaying(false);
      } else {
        drainQueue();
      }
    }
  }

  function enqueueSentence(rawSentence) {
    if (disposed || !enabled || muted) return;
    const clean = cleanTextForSpeech(rawSentence, stripCode);
    if (!clean || clean.length < 2) return;
    const myGen = generation;
    // Start synthesis immediately (prefetches while previous sentence plays)
    const promise = Promise.resolve().then(() => {
      if (disposed || myGen !== generation) return null;
      return synthesize(clean, voice);
    });
    queue.push({ text: clean, promise });
    drainQueue();
  }

  function extractReadySentences(force = false) {
    if (!streamBuf) return;
    while (true) {
      const match = SENTENCE_RE.exec(streamBuf);
      if (!match) break;
      const cut = match.index + match[0].length;
      const chunk = streamBuf.slice(0, cut).trim();
      if (!force && chunk.length < 18 && streamBuf.length < 140) {
        break;
      }
      streamBuf = streamBuf.slice(cut);
      if (chunk) enqueueSentence(chunk);
    }
    // Prevent overly long run-on sentences from delaying first audio
    if (!force && streamBuf.length >= 160) {
      const splitAt = Math.max(streamBuf.lastIndexOf(', ', 160), streamBuf.lastIndexOf(' ', 160));
      if (splitAt > 40) {
        const chunk = streamBuf.slice(0, splitAt + 1).trim();
        streamBuf = streamBuf.slice(splitAt + 1);
        if (chunk) enqueueSentence(chunk);
      }
    }
    if (force && streamBuf.trim()) {
      const rem = streamBuf.trim();
      streamBuf = '';
      enqueueSentence(rem);
    }
  }

  return {
    startMessage() {
      streamBuf = '';
      inCodeFence = false;
    },
    pushDelta(delta) {
      if (disposed || !enabled || muted || !delta) return;
      const s = String(delta);
      if (stripCode) {
        // Track fenced code blocks across streaming chunks
        const parts = s.split('```');
        for (let i = 0; i < parts.length; i += 1) {
          if (!inCodeFence) streamBuf += parts[i];
          if (i < parts.length - 1) inCodeFence = !inCodeFence;
        }
      } else {
        streamBuf += s;
      }
      extractReadySentences(false);
    },
    flush() {
      if (disposed || !enabled || muted) {
        streamBuf = '';
        return;
      }
      extractReadySentences(true);
    },
    speakText(text) {
      if (disposed) return;
      const wasMuted = muted;
      const wasEnabled = enabled;
      if (wasMuted) {
        muted = false;
        if (gainNode) gainNode.gain.value = volume;
      }
      if (!wasEnabled) enabled = true;
      enqueueSentence(text);
      if (!wasEnabled) enabled = wasEnabled;
    },
    stop() {
      generation += 1;
      streamBuf = '';
      inCodeFence = false;
      queue = [];
      if (currentSource) {
        try {
          currentSource.stop();
        } catch {
          // ignore
        }
        currentSource = null;
      }
      if (cancelMediaPlay) {
        cancelMediaPlay();
      } else if (mediaEl) {
        try {
          mediaEl.pause();
        } catch {
          // ignore
        }
      }
      releaseBlobUrl();
      stopLipLoop();
      setPlaying(false);
    },
    setEnabled(v) {
      enabled = Boolean(v);
      if (!enabled) this.stop();
    },
    setMuted(v) {
      muted = Boolean(v);
      if (gainNode) gainNode.gain.value = muted ? 0 : volume;
      if (muted) this.stop();
    },
    setVolume(v) {
      volume = Math.max(0, Math.min(1, Number(v) || 0.9));
      if (gainNode && !muted) gainNode.gain.value = volume;
    },
    setSpeed(v) {
      const n = Number(v);
      speed = Number.isFinite(n) ? Math.max(0.6, Math.min(1.8, n)) : 1.0;
      if (mediaEl && !mediaEl.paused) {
        mediaEl.playbackRate = Math.max(0.25, Math.min(4.0, speed / (currentPitchRatio || 1.0)));
      }
    },
    setPitch(v) {
      const n = Number(v);
      pitch = Number.isFinite(n) ? Math.max(-6, Math.min(6, n)) : 0.0;
      if (currentSource?.detune) {
        try {
          currentSource.detune.value = pitch * 100;
        } catch {
          // ignore
        }
      }
    },
    setVoice(v) {
      if (v) voice = String(v);
    },
    setStripCode(v) {
      stripCode = Boolean(v);
    },
    setLipConfig({ gate, smoothing, maxStack } = {}) {
      if (gate !== undefined) lipGate = Math.max(0.01, Math.min(0.3, Number(gate) || 0.095));
      if (smoothing !== undefined) {
        lipSmoothing = Math.max(0, Math.min(0.9, Number(smoothing) || 0.45));
        if (analyser) analyser.smoothingTimeConstant = lipSmoothing;
      }
      if (maxStack !== undefined) lipMaxStack = Math.max(0.2, Math.min(1.0, Number(maxStack) || 0.55));
    },
    isPlaying() {
      return playing;
    },
    dispose() {
      disposed = true;
      this.stop();
      if (audioCtx) {
        audioCtx.close().catch(() => {});
        audioCtx = null;
      }
    },
  };
}

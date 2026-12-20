// Unified bridge between Hermes Desktop's built-in 'Talk to Hermes' voice mode
// and the Hermes Avatar VRM plugin.
//
// Responsibilities:
// 1. Observe [data-slot="portal-voice-strip"] & [data-slot="portal-voice-glow"] in the
//    Electron renderer DOM to mirror live voice conversation state (listening,
//    transcribing, thinking, speaking, muted, micLevel).
// 2. Expose startTalk / toggleMute / endTalk controls so the Avatar HUD can drive
//    Talk to Hermes directly.
// 3. Passively tap external WebAudio connections to AudioDestinationNode (ignoring
//    Avatar's own AudioContext marked with __hermesAvatarOwn) with an AnalyserNode
//    so Talk to Hermes's live speech drives real-time VRM vowel lip-sync.

const TAP_KEY = '__hermesAvatarAudioTap';

function ensureAudioTap() {
  if (typeof window === 'undefined' || typeof AudioNode === 'undefined') return null;
  if (window[TAP_KEY]) return window[TAP_KEY];

  const state = {
    contexts: new Set(), // Set<{ ctx, analyser, freqData }>
    byCtx: new WeakMap(),
  };

  const origConnect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function patchedConnect(...args) {
    const result = origConnect.apply(this, args);
    try {
      const dest = args[0];
      if (
        dest &&
        typeof AudioDestinationNode !== 'undefined' &&
        dest instanceof AudioDestinationNode &&
        dest.context &&
        !dest.context.__hermesAvatarOwn &&
        !(this instanceof AnalyserNode)
      ) {
        const ctx = dest.context;
        let entry = state.byCtx.get(ctx);
        if (!entry) {
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          analyser.smoothingTimeConstant = 0.45;
          entry = {
            ctx,
            analyser,
            freqData: new Uint8Array(analyser.frequencyBinCount),
          };
          state.byCtx.set(ctx, entry);
          state.contexts.add(entry);
        }
        origConnect.call(this, entry.analyser);
      }
    } catch {
      // Passive tap: never interfere with host audio playback
    }
    return result;
  };

  state.origConnect = origConnect;
  window[TAP_KEY] = state;
  return state;
}

function findVoiceStrip() {
  if (typeof document === 'undefined') return null;
  return document.querySelector('[data-slot="portal-voice-strip"]');
}

function findVoiceGlow() {
  if (typeof document === 'undefined') return null;
  return document.querySelector('[data-slot="portal-voice-glow"]');
}

function findTalkStartButton() {
  if (typeof document === 'undefined') return null;
  return (
    document.querySelector('button.portal-composer-talk') ||
    document.querySelector('button[aria-label="Talk to Hermes"]')
  );
}

function inferPhase(active, speaking, muted, statusText) {
  if (!active) return 'idle';
  if (speaking) return 'speaking';
  if (muted) return 'muted';
  const s = String(statusText || '').toLowerCase();
  if (/transcrib|yazıya|çevir|dönüştür|文字起こし|转录/.test(s)) return 'transcribing';
  if (/think|düşün|考え|思考/.test(s)) return 'thinking';
  return 'listening';
}

function readMicLevel() {
  const glow = findVoiceGlow();
  if (!glow) return 0;
  const raw = glow.style?.getPropertyValue('--voice-glow-scale');
  const scale = parseFloat(raw);
  if (!Number.isFinite(scale)) return 0;
  // portal-voice-strip.tsx sets --voice-glow-scale: 0.25 + normalized * 0.9
  return Math.max(0, Math.min(1, (scale - 0.25) / 0.9));
}

function bandAvg(freqData, binStart, binEnd) {
  const s = Math.max(0, Math.min(freqData.length - 1, binStart));
  const e = Math.max(s + 1, Math.min(freqData.length, binEnd));
  let sum = 0;
  for (let i = s; i < e; i += 1) sum += freqData[i];
  return sum / ((e - s) * 255);
}

export const IDLE_TALK_STATE = Object.freeze({
  active: false,
  canStart: false,
  muted: false,
  speaking: false,
  phase: 'idle',
  statusText: '',
  micLevel: 0,
  hasAudioTap: false,
});

export function createTalkBridge({ onStateChange, onLipSync, getLipConfig } = {}) {
  const tap = ensureAudioTap();
  let disposed = false;
  let current = { ...IDLE_TALK_STATE };
  let observer = null;
  let pollTimer = null;
  let rafId = 0;
  let lastAudioEnergyAt = 0;

  function emitIfChanged(next) {
    const changed =
      next.active !== current.active ||
      next.canStart !== current.canStart ||
      next.muted !== current.muted ||
      next.speaking !== current.speaking ||
      next.phase !== current.phase ||
      next.statusText !== current.statusText ||
      next.hasAudioTap !== current.hasAudioTap ||
      Math.abs(next.micLevel - current.micLevel) > 0.04;
    if (!changed) return;
    const prev = current;
    current = next;
    onStateChange?.(next, prev);
  }

  function stopLipLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function sampleLipSync() {
    if (disposed || !current.active || !current.speaking) {
      rafId = 0;
      return;
    }
    rafId = requestAnimationFrame(sampleLipSync);
    if (!tap || tap.contexts.size === 0) return;

    const cfg = getLipConfig?.() || {};
    const gate = Math.max(0.01, Math.min(0.4, Number(cfg.gate ?? 0.095)));
    const smoothing = Math.max(0.05, Math.min(0.95, Number(cfg.smoothing ?? 0.45)));
    const maxStack = Math.max(0.2, Math.min(1.2, Number(cfg.maxStack ?? 0.55)));

    let bestEnergy = 0;
    let best = null;
    for (const entry of [...tap.contexts]) {
      if (entry.ctx.state === 'closed') {
        tap.contexts.delete(entry);
        continue;
      }
      if (entry.ctx.state !== 'running') continue;
      entry.analyser.smoothingTimeConstant = smoothing;
      entry.analyser.getByteFrequencyData(entry.freqData);
      const nyquist = entry.ctx.sampleRate / 2;
      const hzPerBin = nyquist / entry.analyser.frequencyBinCount;
      const toBin = (hz) => Math.round(hz / hzPerBin);

      const low = bandAvg(entry.freqData, toBin(140), toBin(420));
      const mid = bandAvg(entry.freqData, toBin(420), toBin(1200));
      const high = bandAvg(entry.freqData, toBin(1300), toBin(3200));
      const energy = low + mid + high;
      if (energy > bestEnergy) {
        bestEnergy = energy;
        best = { low, mid, high };
      }
    }

    const now = performance.now();
    if (best && bestEnergy > 0.03) {
      lastAudioEnergyAt = now;
    }
    const tapLive = now - lastAudioEnergyAt < 1800;
    if (tapLive !== current.hasAudioTap) {
      emitIfChanged({ ...current, hasAudioTap: tapLive });
    }
    if (!tapLive) {
      onLipSync?.({ aa: 0, ih: 0, ou: 0, active: false });
      return;
    }

    const { low, mid, high } = best || { low: 0, mid: 0, high: 0 };
    const shape = (v, gain) => {
      const x = Math.min(1, Math.max(0, (v - gate) * gain));
      return Math.pow(x, 1.4);
    };
    let aa = shape(mid * 0.72 + low * 0.28, 1.45);
    let ih = shape(high, 1.15) * 0.3;
    let ou = shape(Math.max(0, low - high * 0.4), 1.2) * 0.42;
    const sum = aa + ih + ou;
    if (sum > maxStack) {
      const s = maxStack / sum;
      aa *= s;
      ih *= s;
      ou *= s;
    }
    onLipSync?.({ aa, ih, ou, active: true });
  }

  function scan() {
    if (disposed) return;
    const strip = findVoiceStrip();
    const active = Boolean(strip);
    const muted = Boolean(strip && strip.hasAttribute('data-muted'));
    const speaking = Boolean(strip && strip.hasAttribute('data-speaking'));
    const statusText = strip
      ? String(strip.querySelector('[data-slot="portal-voice-status"]')?.textContent || '').trim()
      : '';
    const phase = inferPhase(active, speaking, muted, statusText);
    const micLevel = active && !muted ? readMicLevel() : 0;
    const canStart = active || Boolean(findTalkStartButton());
    const hasAudioTap = active && speaking ? current.hasAudioTap : false;

    emitIfChanged({
      active,
      canStart,
      muted,
      speaking,
      phase,
      statusText,
      micLevel,
      hasAudioTap,
    });

    if (active && speaking) {
      if (!rafId) rafId = requestAnimationFrame(sampleLipSync);
    } else {
      if (rafId) {
        stopLipLoop();
        onLipSync?.({ aa: 0, ih: 0, ou: 0, active: false });
      }
    }
  }

  if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.body) {
    observer = new MutationObserver(() => scan());
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-speaking', 'data-muted', 'data-slot', 'style'],
    });
  }
  if (typeof window !== 'undefined') {
    pollTimer = window.setInterval(scan, 250);
    scan();
  }

  return {
    getState: () => current,
    startTalk() {
      if (findVoiceStrip()) return true;
      const btn = findTalkStartButton();
      if (!btn || btn.disabled) return false;
      btn.click();
      window.setTimeout(scan, 60);
      return true;
    },
    toggleMute() {
      const strip = findVoiceStrip();
      if (!strip) return false;
      const btn = strip.querySelector('button[aria-pressed]');
      if (!btn || btn.disabled) return false;
      btn.click();
      window.setTimeout(scan, 60);
      return true;
    },
    endTalk() {
      const strip = findVoiceStrip();
      if (!strip) return false;
      const btn = strip.querySelector('button.portal-voice-end');
      if (!btn || btn.disabled) return false;
      btn.click();
      window.setTimeout(scan, 60);
      return true;
    },
    toggleTalk() {
      return findVoiceStrip() ? this.endTalk() : this.startTalk();
    },
    dispose() {
      disposed = true;
      stopLipLoop();
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (pollTimer) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
      onLipSync?.({ aa: 0, ih: 0, ou: 0, active: false });
    },
  };
}

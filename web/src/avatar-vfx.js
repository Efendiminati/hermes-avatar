import * as THREE from 'three';

function makeCanvasTexture(size, drawFn) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    drawFn(ctx, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function drawAngerVein(ctx, s) {
  // Classic 4-arc anime anger cross-pop mark
  ctx.save();
  ctx.translate(s / 2, s / 2);
  ctx.rotate(-0.18);
  const r = s * 0.24;
  const offset = s * 0.12;
  const drawArcs = (strokeStyle, lineWidth) => {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    for (let i = 0; i < 4; i += 1) {
      ctx.save();
      ctx.rotate((i * Math.PI) / 2);
      ctx.beginPath();
      ctx.arc(offset, offset, r, Math.PI * 1.05, Math.PI * 1.45);
      ctx.stroke();
      ctx.restore();
    }
  };
  drawArcs('#7f1d1d', s * 0.145);
  drawArcs('#ef4444', s * 0.09);
  drawArcs('#fca5a5', s * 0.025);
  ctx.restore();
}

function drawZzz(ctx, s) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  ctx.rotate(-0.12);
  ctx.font = `900 ${Math.round(s * 0.68)}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#312e81';
  ctx.lineWidth = s * 0.12;
  ctx.strokeText('Z', 0, 2);
  const grad = ctx.createLinearGradient(0, -s * 0.3, 0, s * 0.3);
  grad.addColorStop(0, '#eef2ff');
  grad.addColorStop(1, '#a5b4fc');
  ctx.fillStyle = grad;
  ctx.fillText('Z', 0, 2);
  ctx.restore();
}

function drawSparkle(ctx, s) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  const outer = s * 0.42;
  const inner = s * 0.11;
  // Soft glow
  const glow = ctx.createRadialGradient(0, 0, 2, 0, 0, outer);
  glow.addColorStop(0, 'rgba(254, 240, 138, 0.9)');
  glow.addColorStop(0.5, 'rgba(250, 204, 21, 0.35)');
  glow.addColorStop(1, 'rgba(250, 204, 21, 0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, 0, outer, 0, Math.PI * 2);
  ctx.fill();

  // 4-point star
  ctx.beginPath();
  for (let i = 0; i < 8; i += 1) {
    const rad = i % 2 === 0 ? outer : inner;
    const ang = (i * Math.PI) / 4;
    const x = Math.cos(ang) * rad;
    const y = Math.sin(ang) * rad;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = '#fef08a';
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = s * 0.035;
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(0, 0, inner * 0.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawExclamation(ctx, s) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  ctx.rotate(0.1);
  ctx.font = `900 ${Math.round(s * 0.78)}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#7c2d12';
  ctx.lineWidth = s * 0.13;
  ctx.strokeText('!', 0, 2);
  const grad = ctx.createLinearGradient(0, -s * 0.35, 0, s * 0.35);
  grad.addColorStop(0, '#fef08a');
  grad.addColorStop(0.6, '#facc15');
  grad.addColorStop(1, '#f97316');
  ctx.fillStyle = grad;
  ctx.fillText('!', 0, 2);
  ctx.restore();
}

function drawSweatdrop(ctx, s) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  ctx.beginPath();
  ctx.moveTo(0, -s * 0.38);
  ctx.bezierCurveTo(s * 0.28, -s * 0.02, s * 0.3, s * 0.32, 0, s * 0.36);
  ctx.bezierCurveTo(-s * 0.3, s * 0.32, -s * 0.28, -s * 0.02, 0, -s * 0.38);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, -s * 0.35, 0, s * 0.36);
  grad.addColorStop(0, '#e0f2fe');
  grad.addColorStop(0.45, '#38bdf8');
  grad.addColorStop(1, '#0284c7');
  ctx.fillStyle = grad;
  ctx.strokeStyle = '#0c4a6e';
  ctx.lineWidth = s * 0.065;
  ctx.fill();
  ctx.stroke();
  // Highlight
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.beginPath();
  ctx.ellipse(-s * 0.08, s * 0.06, s * 0.045, s * 0.1, -0.25, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawGloomLines(ctx, s) {
  ctx.save();
  ctx.lineCap = 'round';
  const xs = [0.24, 0.42, 0.58, 0.76];
  const hs = [0.55, 0.72, 0.64, 0.5];
  for (let i = 0; i < xs.length; i += 1) {
    const x = s * xs[i];
    const top = s * 0.14;
    const bot = top + s * hs[i];
    const grad = ctx.createLinearGradient(0, top, 0, bot);
    grad.addColorStop(0, 'rgba(30, 58, 138, 0.9)');
    grad.addColorStop(0.7, 'rgba(96, 165, 250, 0.65)');
    grad.addColorStop(1, 'rgba(96, 165, 250, 0)');
    ctx.strokeStyle = grad;
    ctx.lineWidth = s * 0.055;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bot);
    ctx.stroke();
  }
  ctx.restore();
}

function drawThinkDot(ctx, s) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  const grad = ctx.createRadialGradient(-s * 0.06, -s * 0.06, 2, 0, 0, s * 0.34);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.55, '#93c5fd');
  grad.addColorStop(1, '#3b82f6');
  ctx.fillStyle = grad;
  ctx.strokeStyle = '#1e3a8a';
  ctx.lineWidth = s * 0.07;
  ctx.beginPath();
  ctx.arc(0, 0, s * 0.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function makeSprite(texture) {
  const mat = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    opacity: 0,
    depthTest: false,
    depthWrite: false,
  });
  const sp = new THREE.Sprite(mat);
  sp.visible = false;
  sp.renderOrder = 20;
  return sp;
}

export function createAvatarVfx(scene) {
  const group = new THREE.Group();
  group.name = 'hermes-avatar-vfx';
  scene.add(group);

  const textures = {
    angry: makeCanvasTexture(128, drawAngerVein),
    zzz: makeCanvasTexture(128, drawZzz),
    sparkle: makeCanvasTexture(128, drawSparkle),
    surprised: makeCanvasTexture(128, drawExclamation),
    sweat: makeCanvasTexture(128, drawSweatdrop),
    gloom: makeCanvasTexture(128, drawGloomLines),
    thinkDot: makeCanvasTexture(64, drawThinkDot),
  };

  const angrySprite = makeSprite(textures.angry);
  const zzzSprites = [0, 1, 2, 3].map(() => makeSprite(textures.zzz));
  const sparkleSprites = [0, 1, 2, 3].map(() => makeSprite(textures.sparkle));
  const surprisedSprite = makeSprite(textures.surprised);
  const sweatSprite = makeSprite(textures.sweat);
  const gloomSprite = makeSprite(textures.gloom);
  const thinkSprites = [0, 1, 2].map(() => makeSprite(textures.thinkDot));

  const allSprites = [
    angrySprite,
    ...zzzSprites,
    ...sparkleSprites,
    surprisedSprite,
    sweatSprite,
    gloomSprite,
    ...thinkSprites,
  ];
  for (const sp of allSprites) group.add(sp);

  const headPos = new THREE.Vector3(0, 1.45, 0);
  const camRight = new THREE.Vector3(1, 0, 0);
  const camUp = new THREE.Vector3(0, 1, 0);
  const camForward = new THREE.Vector3(0, 0, 1);

  let lastEffect = null;
  let effectAge = 0;
  let globalTime = 0;

  function setAnchorPos(sp, rx, uy, fz) {
    sp.position.copy(headPos)
      .addScaledVector(camRight, rx)
      .addScaledVector(camUp, uy)
      .addScaledVector(camForward, fz);
  }

  function hideAll() {
    for (const sp of allSprites) {
      sp.visible = false;
      sp.material.opacity = 0;
    }
  }

  function update(dt, { vrm, camera, effect, intensity = 1, enabled = true } = {}) {
    globalTime += dt;
    if (!enabled || !vrm || !effect) {
      lastEffect = null;
      effectAge = 0;
      hideAll();
      return;
    }

    if (effect !== lastEffect) {
      lastEffect = effect;
      effectAge = 0;
      hideAll();
    } else {
      effectAge += dt;
    }

    const headBone = vrm.humanoid?.getNormalizedBoneNode('head');
    if (headBone) {
      headBone.getWorldPosition(headPos);
    } else {
      headPos.set(0, 1.45, 0);
    }

    if (camera) {
      camera.matrixWorld.extractBasis(camRight, camUp, camForward);
    } else {
      camRight.set(1, 0, 0);
      camUp.set(0, 1, 0);
      camForward.set(0, 0, 1);
    }

    const k = Math.max(0.2, Math.min(1, Number(intensity) || 1));
    const fadeIn = Math.min(1, effectAge / 0.18);

    if (effect === 'angry') {
      const pop = effectAge < 0.22 ? 0.6 + 0.55 * Math.sin((effectAge / 0.22) * Math.PI * 0.75) : 1;
      const pulse = 1 + Math.sin(globalTime * 15) * 0.13;
      const size = 0.088 * pop * pulse * (0.8 + 0.25 * k);
      angrySprite.visible = true;
      angrySprite.material.opacity = fadeIn * 0.96;
      angrySprite.scale.set(size, size, 1);
      setAnchorPos(angrySprite, 0.105, 0.125, 0.08);
      return;
    }

    if (effect === 'sleep') {
      const cycle = 3.2;
      for (let i = 0; i < zzzSprites.length; i += 1) {
        const sp = zzzSprites[i];
        const phase = ((effectAge / cycle) + i / zzzSprites.length) % 1;
        const alpha =
          phase < 0.15
            ? phase / 0.15
            : phase > 0.75
              ? (1 - phase) / 0.25
              : 1;
        const size = (0.042 + phase * 0.068) * (0.85 + 0.15 * k);
        const rx = 0.11 + phase * 0.12 + Math.sin(phase * Math.PI * 2 + i) * 0.022;
        const uy = 0.09 + phase * 0.24;
        sp.visible = true;
        sp.material.opacity = alpha * fadeIn * 0.92;
        sp.scale.set(size, size, 1);
        setAnchorPos(sp, rx, uy, 0.06);
      }
      return;
    }

    if (effect === 'happy') {
      const offsets = [
        { rx: -0.15, uy: 0.15, phase: 0.0, base: 0.068 },
        { rx: 0.16, uy: 0.18, phase: 0.28, base: 0.076 },
        { rx: -0.18, uy: 0.02, phase: 0.55, base: 0.056 },
        { rx: 0.18, uy: 0.04, phase: 0.8, base: 0.06 },
      ];
      for (let i = 0; i < sparkleSprites.length; i += 1) {
        const sp = sparkleSprites[i];
        const o = offsets[i];
        const twinkle = 0.45 + 0.55 * Math.sin(globalTime * 6.5 + o.phase * Math.PI * 2);
        const bob = Math.sin(globalTime * 2.6 + o.phase * 6) * 0.02;
        const size = o.base * (0.65 + 0.55 * twinkle) * (0.8 + 0.2 * k);
        sp.visible = true;
        sp.material.opacity = fadeIn * (0.35 + 0.65 * twinkle);
        sp.scale.set(size, size, 1);
        setAnchorPos(sp, o.rx, o.uy + bob, 0.06);
      }
      return;
    }

    if (effect === 'surprised') {
      const t = Math.min(1, effectAge / 0.24);
      const bounce = t < 1 ? Math.sin(t * Math.PI * 0.72) * 1.18 : 1 + Math.sin(globalTime * 8) * 0.04;
      const size = 0.115 * bounce * (0.85 + 0.2 * k);
      surprisedSprite.visible = true;
      surprisedSprite.material.opacity = fadeIn * 0.98;
      surprisedSprite.scale.set(size, size, 1);
      setAnchorPos(surprisedSprite, 0.135, 0.185 + (bounce - 1) * 0.04, 0.08);
      return;
    }

    if (effect === 'sad') {
      const dropPhase = (effectAge * 0.55) % 1;
      const dropAlpha = dropPhase < 0.15 ? dropPhase / 0.15 : dropPhase > 0.8 ? (1 - dropPhase) / 0.2 : 1;
      sweatSprite.visible = true;
      sweatSprite.material.opacity = fadeIn * dropAlpha * 0.92;
      sweatSprite.scale.set(0.062, 0.072, 1);
      setAnchorPos(sweatSprite, 0.125, 0.105 - dropPhase * 0.075, 0.07);

      gloomSprite.visible = true;
      gloomSprite.material.opacity = fadeIn * 0.55 * (0.85 + 0.15 * Math.sin(globalTime * 2.2));
      gloomSprite.scale.set(0.18, 0.11, 1);
      setAnchorPos(gloomSprite, -0.02, 0.215, 0.05);
      return;
    }

    if (effect === 'thinking') {
      for (let i = 0; i < thinkSprites.length; i += 1) {
        const sp = thinkSprites[i];
        const wave = Math.max(0, Math.sin(globalTime * 4.2 - i * 0.85));
        const size = 0.028 + wave * 0.014;
        sp.visible = true;
        sp.material.opacity = fadeIn * (0.35 + 0.65 * wave);
        sp.scale.set(size, size, 1);
        setAnchorPos(sp, 0.11 + i * 0.042, 0.165 + wave * 0.016, 0.07);
      }
    }
  }

  function dispose() {
    scene.remove(group);
    for (const sp of allSprites) {
      sp.material.dispose();
    }
    for (const tex of Object.values(textures)) {
      tex.dispose();
    }
  }

  return { update, dispose };
}

export function createSnoreSynth() {
  let audioCtx = null;
  let noiseBuffer = null;
  let activeGain = null;
  let disposed = false;

  function ensureContext() {
    if (disposed || typeof window === 'undefined') return null;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) {
      try {
        audioCtx = new Ctx();
      } catch {
        return null;
      }
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    if (audioCtx.state !== 'running') return null;
    if (!noiseBuffer) {
      const len = Math.floor(audioCtx.sampleRate * 1.6);
      noiseBuffer = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i += 1) {
        const white = Math.random() * 2 - 1;
        // Soft pink-ish filtered noise
        last = (last + 0.06 * white) / 1.06;
        data[i] = last * 2.8;
      }
    }
    return audioCtx;
  }

  function triggerBreath(volume = 0.8) {
    const ctx = ensureContext();
    if (!ctx || !noiseBuffer) return;
    const vol = Math.max(0, Math.min(1, Number(volume) || 0.8));
    if (vol <= 0.01) return;

    const now = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, now);
    master.connect(ctx.destination);
    activeGain = master;

    // Soft cozy inhale snore (~0.85s): bandpass noise + subtle 24Hz fluttered low tone
    const inhaleGain = 0.13 * vol;
    master.gain.exponentialRampToValueAtTime(Math.max(0.0002, inhaleGain), now + 0.24);
    master.gain.setValueAtTime(Math.max(0.0002, inhaleGain * 0.9), now + 0.62);
    master.gain.exponentialRampToValueAtTime(0.0001, now + 0.95);

    // Noise layer
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(240, now);
    bp.frequency.linearRampToValueAtTime(320, now + 0.7);
    bp.Q.value = 3.2;

    // Subtle snore flutter via LFO on a quiet triangle oscillator
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(102, now);
    osc.frequency.linearRampToValueAtTime(118, now + 0.75);

    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 23;
    const lfoDepth = ctx.createGain();
    lfoDepth.gain.value = 0.14;

    const oscGain = ctx.createGain();
    oscGain.gain.value = 0.22;
    lfo.connect(lfoDepth);
    lfoDepth.connect(oscGain.gain);

    const oscFilter = ctx.createBiquadFilter();
    oscFilter.type = 'lowpass';
    oscFilter.frequency.value = 280;

    src.connect(bp);
    bp.connect(master);
    osc.connect(oscFilter);
    oscFilter.connect(oscGain);
    oscGain.connect(master);

    src.start(now);
    src.stop(now + 1.0);
    osc.start(now);
    osc.stop(now + 1.0);
    lfo.start(now);
    lfo.stop(now + 1.0);

    // Tiny soft exhale puff (~0.4s later)
    const exStart = now + 1.15;
    const exSrc = ctx.createBufferSource();
    exSrc.buffer = noiseBuffer;
    const exBp = ctx.createBiquadFilter();
    exBp.type = 'bandpass';
    exBp.frequency.value = 460;
    exBp.Q.value = 2.0;
    const exGain = ctx.createGain();
    exGain.gain.setValueAtTime(0.0001, exStart);
    exGain.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.045 * vol), exStart + 0.14);
    exGain.gain.exponentialRampToValueAtTime(0.0001, exStart + 0.48);
    exSrc.connect(exBp);
    exBp.connect(exGain);
    exGain.connect(ctx.destination);
    exSrc.start(exStart);
    exSrc.stop(exStart + 0.52);
  }

  function stop() {
    if (activeGain && audioCtx) {
      try {
        activeGain.gain.cancelScheduledValues(audioCtx.currentTime);
        activeGain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
      } catch {
        // ignore
      }
      activeGain = null;
    }
  }

  function dispose() {
    disposed = true;
    stop();
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
  }

  return { triggerBreath, stop, dispose };
}

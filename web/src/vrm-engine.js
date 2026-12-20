import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { VRMAnimationLoaderPlugin, createVRMAnimationClip } from '@pixiv/three-vrm-animation';
import { createAvatarVfx, createSnoreSynth } from './avatar-vfx.js';

export const GESTURE_PRESETS = ['wave', 'nod', 'shake', 'bow', 'cheer'];

export const DEFAULT_SETTINGS = {
  default_model: '',
  background: 'studio',
  background_color: '#111318',
  exposure: 1.05,
  camera_distance: 1.25,
  camera_y_offset: 0.0,
  idle_breathing: true,
  idle_blink: true,
  idle_sway: true,
  idle_sleep_enabled: true,
  idle_sleep_delay_s: 30,
  idle_sleep_snore: true,
  vfx_enabled: true,
  look_at_cursor: true,
  click_interactions: true,
  relaxed_arms: true,
  default_expression: 'neutral',
  tts_enabled: true,
  tts_voice: 'azelma',
  tts_auto_language: true,
  tts_voice_en: 'edge:EmmaMultilingual',
  tts_voice_tr: 'edge:tr-Emel',
  tts_volume: 0.9,
  tts_speed: 1.0,
  tts_pitch: 0.0,
  tts_lip_scale: 0.85,
  tts_lip_gate: 0.095,
  tts_lip_smoothing: 0.45,
  tts_lip_attack: 18,
  tts_lip_release: 9.5,
  tts_lip_max_stack: 0.55,
  tts_speech_mode: 'smart',
  tts_auto_speak: true,
  tts_strip_code: true,
  emotion_enabled: true,
  emotion_model: 'qwen3.5:4b',
  emotion_intensity: 0.85,
  emotion_duration_s: 5.5,
  display_mode: 'pane',
  last_visible_mode: 'pane',
  overlay_x: 16,
  overlay_bottom: 28,
  overlay_width: 260,
  overlay_height: 340,
  appearance_overrides: {},
};

export const EXPRESSIONS = ['neutral', 'happy', 'relaxed', 'surprised', 'sad', 'angry'];

export function backgroundCss(settings) {
  if (settings.background === 'transparent') return 'transparent';
  if (settings.background === 'midnight') {
    return 'radial-gradient(circle at 50% 20%, #141826 0%, #090b10 75%)';
  }
  if (settings.background === 'solid') {
    return settings.background_color || '#111318';
  }
  return 'radial-gradient(circle at 50% 25%, #1d2230 0%, #111318 72%)';
}

export function createVrmEngine({ canvas, container, onStatus, onFps, onInspect, onSleepChange, onAnimationChange, onInteraction } = {}) {
  const settings = { ...DEFAULT_SETTINGS };

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = settings.exposure;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 30);
  camera.position.set(0, 1.42, 1.35);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.target.set(0, 1.34, 0);
  controls.minDistance = 0.45;
  controls.maxDistance = 4.5;
  controls.update();

  // 3-point studio lighting
  const hemi = new THREE.HemisphereLight(0xeef4ff, 0x262a38, 1.15);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.45);
  keyLight.position.set(1.2, 2.2, 2.0);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x8fb3ff, 0.65);
  rimLight.position.set(-1.6, 1.8, -1.8);
  scene.add(rimLight);

  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));

  let currentVrm = null;
  let currentModelLabel = '';
  const trackedMaterials = new Map();
  const trackedMeshes = new Map();
  const baseFrameTarget = new THREE.Vector3(0, 1.35, 0);
  let manualExpr = 'neutral';
  let reactionExpr = null;
  let reactionIntensity = 0.9;
  let reactionUntil = 0;
  let agentState = 'idle'; // idle | listening | thinking | working | speaking
  let listeningLevel = 0;
  let speakPulse = 0;
  let lipAa = 0;
  let lipIh = 0;
  let lipOu = 0;
  let lipTarget = { aa: 0, ih: 0, ou: 0, active: false };
  let mouthFallback = true;
  const exprWeights = {
    happy: 0,
    relaxed: 0,
    surprised: 0,
    sad: 0,
    angry: 0,
  };
  let mouthWeight = 0;

  // Blink state
  let blinkTimer = 2.4;
  let blinkPhase = 0;
  const BLINK_DURATION = 0.14;

  // Sleep behavior + anime VFX + procedural snore
  const vfx = createAvatarVfx(scene);
  const snoreSynth = createSnoreSynth();
  let idleElapsed = 0;
  let forcedSleep = false;
  let sleepWeight = 0;
  let isSleeping = false;
  let snoreTimer = 0.6;
  let audioMuted = false;
  let audioVolume = settings.tts_volume ?? 0.9;

  function setSleepingFlag(next) {
    if (next === isSleeping) return;
    isSleeping = next;
    if (!next) snoreSynth.stop();
    onSleepChange?.(next);
  }

  function wakeUp() {
    idleElapsed = 0;
    forcedSleep = false;
    snoreSynth.stop();
    if (isSleeping) setSleepingFlag(false);
  }

  // Cursor lookAt target + raycaster for click interactions (headpat / poke)
  const lookTarget = new THREE.Object3D();
  lookTarget.position.set(0, 1.45, 2.0);
  scene.add(lookTarget);
  let targetGazeX = 0;
  let targetGazeY = 0;
  let gazeX = 0;
  let gazeY = 0;
  const raycaster = new THREE.Raycaster();
  const ndcPointer = new THREE.Vector2();
  const tmpHeadPos = new THREE.Vector3();
  const tmpCamRight = new THREE.Vector3();
  const tmpCamUp = new THREE.Vector3();
  const tmpCamFwd = new THREE.Vector3();
  let pointerDownInfo = null;
  let pokeTimestamps = [];

  // VRMA AnimationMixer + built-in procedural gesture state
  const vrmaLoader = new GLTFLoader();
  vrmaLoader.register((parser) => new VRMAnimationLoaderPlugin(parser));
  let mixer = null;
  let currentAction = null;
  let activeAnimationName = '';
  let activeGesture = null; // { name, startedAt, durationMs }

  function setActiveAnim(name) {
    const next = name || '';
    if (next === activeAnimationName) return;
    activeAnimationName = next;
    onAnimationChange?.(next);
  }

  function stopAnimation() {
    if (currentAction) {
      try {
        currentAction.fadeOut(0.2);
        currentAction.stop();
      } catch {
        // ignore
      }
      currentAction = null;
    }
    activeGesture = null;
    setActiveAnim('');
  }

  function playGesture(name, durationMs = 2200) {
    const clean = String(name || '').trim().toLowerCase();
    if (!clean || clean === 'stop' || clean === 'none') {
      stopAnimation();
      return;
    }
    wakeUp();
    if (currentAction) {
      currentAction.stop();
      currentAction = null;
    }
    const dur =
      clean === 'nod' ? 1400 : clean === 'shake' ? 1500 : clean === 'bow' ? 2100 : durationMs;
    activeGesture = { name: clean, startedAt: performance.now(), durationMs: dur };
    setActiveAnim(clean);
  }

  async function playVrmaBuffer(buffer, name = 'animation.vrma', { loop = false } = {}) {
    if (!currentVrm || !mixer) return false;
    wakeUp();
    activeGesture = null;
    const gltf = await new Promise((resolve, reject) => {
      vrmaLoader.parse(buffer, '', resolve, reject);
    });
    if (disposed || !currentVrm || !mixer) return false;
    const vrmAnim = gltf.userData?.vrmAnimations?.[0];
    if (!vrmAnim) throw new Error('File does not contain a VRM animation');
    const clip = createVRMAnimationClip(vrmAnim, currentVrm);
    if (currentAction) {
      currentAction.fadeOut(0.2);
    }
    const action = mixer.clipAction(clip);
    action.reset();
    action.clampWhenFinished = !loop;
    action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    action.fadeIn(0.2).play();
    currentAction = action;
    setActiveAnim(name);
    return true;
  }

  function triggerHeadpat() {
    wakeUp();
    reactionExpr = 'happy';
    reactionIntensity = 1.0;
    reactionUntil = performance.now() + 3600;
    playGesture('nod', 1500);
    onInteraction?.('headpat');
  }

  function triggerPoke() {
    wakeUp();
    const now = performance.now();
    pokeTimestamps = pokeTimestamps.filter((ts) => now - ts < 6500);
    pokeTimestamps.push(now);
    if (pokeTimestamps.length >= 3) {
      pokeTimestamps = [];
      reactionExpr = 'angry';
      reactionIntensity = 0.95;
      reactionUntil = now + 4500;
      playGesture('shake', 1400);
      onInteraction?.('poke-angry');
    } else {
      reactionExpr = 'surprised';
      reactionIntensity = 0.9;
      reactionUntil = now + 2600;
      onInteraction?.('poke');
    }
  }

  function handleWindowPointerMove(e) {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    targetGazeX = Math.max(-1.2, Math.min(1.2, nx));
    targetGazeY = Math.max(-1.0, Math.min(1.0, ny));
  }
  window.addEventListener('pointermove', handleWindowPointerMove, { passive: true });

  function handleCanvasPointerDown(e) {
    pointerDownInfo = { x: e.clientX, y: e.clientY, t: performance.now() };
    if (isSleeping || forcedSleep || sleepWeight > 0.15) {
      wakeUp();
    } else {
      idleElapsed = 0;
    }
  }

  function handleCanvasPointerUp(e) {
    const down = pointerDownInfo;
    pointerDownInfo = null;
    if (!down || !settings.click_interactions || !currentVrm || !canvas) return;
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    if (Math.hypot(dx, dy) > 6 || performance.now() - down.t > 380) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    ndcPointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    ndcPointer.y = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    raycaster.setFromCamera(ndcPointer, camera);
    const hits = raycaster.intersectObject(currentVrm.scene, true).filter((h) => h.object.visible);
    if (!hits.length) return;
    const headBone = currentVrm.humanoid?.getNormalizedBoneNode('head');
    if (headBone) {
      headBone.getWorldPosition(tmpHeadPos);
      if (hits[0].point.y >= tmpHeadPos.y + 0.04) {
        triggerHeadpat();
      } else {
        triggerPoke();
      }
    } else {
      triggerHeadpat();
    }
  }
  canvas?.addEventListener('pointerdown', handleCanvasPointerDown);
  canvas?.addEventListener('pointerup', handleCanvasPointerUp);

  let disposed = false;
  let rafId = 0;
  const clock = new THREE.Clock();
  let elapsed = 0;
  let frames = 0;
  let fpsAccum = 0;

  function resize() {
    if (disposed || !container) return;
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  const ro = new ResizeObserver(resize);
  if (container) ro.observe(container);
  resize();

  function applyCameraFraming() {
    const targetY = baseFrameTarget.y + settings.camera_y_offset;
    controls.target.set(baseFrameTarget.x, targetY, baseFrameTarget.z);
    camera.position.set(baseFrameTarget.x, targetY + 0.06, settings.camera_distance);
    controls.update();
  }

  function frameAvatar(vrm) {
    const head = vrm.humanoid?.getNormalizedBoneNode('head');
    const chest =
      vrm.humanoid?.getNormalizedBoneNode('upperChest') ||
      vrm.humanoid?.getNormalizedBoneNode('chest');
    const targetPos = new THREE.Vector3(0, 1.35, 0);
    if (head) {
      head.getWorldPosition(targetPos);
      if (chest) {
        const chestPos = new THREE.Vector3();
        chest.getWorldPosition(chestPos);
        targetPos.y = THREE.MathUtils.lerp(chestPos.y, targetPos.y, 0.65);
      }
    }
    baseFrameTarget.copy(targetPos);
    applyCameraFraming();
  }

  function classifyMaterialCategory(name) {
    const s = String(name || '').toLowerCase();
    if (/(eye|iris|pupil|lash|brow|sclera|highlight)/.test(s)) return 'eye';
    if (/(hair|ahoge|bangs|ponytail|twin)/.test(s)) return 'hair';
    if (/(skin|face|body|head|ear|neck|hand|arm|leg)/.test(s)) return 'skin';
    if (/(cloth|top|shirt|tshirt|jacket|coat|hoodie|dress|skirt|pant|bottom|shoe|boot|sock|tie|ribbon|hat|cap|glass|acc|outfit|wear|suit)/.test(s)) return 'outfit';
    return 'other';
  }

  function inspectCurrentVrm(vrm, label) {
    trackedMaterials.clear();
    trackedMeshes.clear();
    currentModelLabel = label || '';
    if (!vrm?.scene) {
      onInspect?.({ model: '', materials: [], meshes: [] });
      return;
    }
    const seenMats = new Set();
    let matIdx = 0;
    let meshIdx = 0;
    vrm.scene.traverse((obj) => {
      if (!obj.isMesh) return;
      const rawMeshName = (obj.name || '').trim() || `Mesh_${meshIdx + 1}`;
      let meshKey = rawMeshName;
      let suffix = 2;
      while (trackedMeshes.has(meshKey)) {
        meshKey = `${rawMeshName} (${suffix++})`;
      }
      trackedMeshes.set(meshKey, {
        key: meshKey,
        name: rawMeshName,
        mesh: obj,
        origVisible: obj.visible !== false,
      });
      meshIdx += 1;

      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat || seenMats.has(mat)) continue;
        seenMats.add(mat);
        const rawName = (mat.name || '').trim() || `${rawMeshName}_mat_${matIdx + 1}`;
        matIdx += 1;
        const key = rawName;
        const origColor = mat.color?.isColor ? mat.color.clone() : null;
        const origShade = mat.shadeColorFactor?.isColor ? mat.shadeColorFactor.clone() : null;
        if (!trackedMaterials.has(key)) {
          trackedMaterials.set(key, {
            key,
            name: rawName,
            category: classifyMaterialCategory(rawName),
            defaultColorHex: origColor ? `#${origColor.getHexString()}` : '#ffffff',
            instances: [],
          });
        }
        trackedMaterials.get(key).instances.push({ mat, origColor, origShade });
      }
    });
    onInspect?.(getAppearanceInfo());
  }

  function getAppearanceInfo() {
    const order = { eye: 0, hair: 1, skin: 2, outfit: 3, other: 4 };
    const materials = Array.from(trackedMaterials.values())
      .map((m) => ({
        key: m.key,
        name: m.name,
        category: m.category,
        defaultColor: m.defaultColorHex,
      }))
      .sort((a, b) => (order[a.category] ?? 9) - (order[b.category] ?? 9) || a.name.localeCompare(b.name));
    const meshes = Array.from(trackedMeshes.values()).map((m) => ({
      key: m.key,
      name: m.name,
      visible: m.mesh.visible,
    }));
    return { model: currentModelLabel, materials, meshes };
  }

  function applyAppearanceOverrides() {
    if (!currentVrm) return;
    const ov = (settings.appearance_overrides && currentModelLabel)
      ? settings.appearance_overrides[currentModelLabel]
      : null;
    const matOverrides = ov?.materials || {};
    const hiddenSet = new Set(Array.isArray(ov?.hidden_meshes) ? ov.hidden_meshes : []);

    for (const [key, entry] of trackedMaterials.entries()) {
      const hex = matOverrides[key];
      const hasHex = typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex);
      for (const inst of entry.instances) {
        const { mat, origColor, origShade } = inst;
        if (hasHex && mat.color?.isColor) {
          const targetCol = new THREE.Color(hex);
          mat.color.copy(targetCol);
          if (mat.shadeColorFactor?.isColor) {
            if (origColor && origShade && (origColor.r + origColor.g + origColor.b) > 0.08) {
              mat.shadeColorFactor.setRGB(
                Math.min(1, (origShade.r / Math.max(0.05, origColor.r)) * targetCol.r),
                Math.min(1, (origShade.g / Math.max(0.05, origColor.g)) * targetCol.g),
                Math.min(1, (origShade.b / Math.max(0.05, origColor.b)) * targetCol.b)
              );
            } else {
              mat.shadeColorFactor.copy(targetCol).multiplyScalar(0.72);
            }
          }
          mat.needsUpdate = true;
        } else {
          if (origColor && mat.color?.isColor) mat.color.copy(origColor);
          if (origShade && mat.shadeColorFactor?.isColor) mat.shadeColorFactor.copy(origShade);
        }
      }
    }

    for (const [key, entry] of trackedMeshes.entries()) {
      entry.mesh.visible = hiddenSet.has(key) ? false : entry.origVisible;
    }
  }

  function mountGltf(gltf, label) {
    const vrm = gltf.userData.vrm;
    if (!vrm) throw new Error('File is not a valid VRM');

    VRMUtils.removeUnnecessaryVertices(gltf.scene);
    VRMUtils.combineSkeletons(gltf.scene);
    VRMUtils.rotateVRM0(vrm);

    if (currentVrm) {
      scene.remove(currentVrm.scene);
      VRMUtils.deepDispose(currentVrm.scene);
    }

    vrm.scene.traverse((obj) => {
      obj.frustumCulled = false;
    });

    scene.add(vrm.scene);
    currentVrm = vrm;
    stopAnimation();
    mixer = new THREE.AnimationMixer(vrm.scene);
    mixer.addEventListener('finished', () => {
      currentAction = null;
      setActiveAnim('');
    });
    if (vrm.lookAt) {
      vrm.lookAt.target = lookTarget;
    }
    inspectCurrentVrm(vrm, label);
    applyAppearanceOverrides();
    applyPose(vrm, 0);
    vrm.update(0);
    frameAvatar(vrm);

    const ver = vrm.meta?.metaVersion === '1' ? 'VRM 1.0' : 'VRM 0.x';
    const title = vrm.meta?.name || vrm.meta?.title || label;
    onStatus?.('ready', `${title} (${ver})`);
    return { title, ver };
  }

  async function loadUrl(url, label = 'avatar.vrm') {
    onStatus?.('loading', `Loading ${label}...`);
    try {
      const gltf = await loader.loadAsync(url);
      if (disposed) return null;
      return mountGltf(gltf, label);
    } catch (err) {
      console.error('[hermes-avatar] VRM load error:', err);
      onStatus?.('error', `Load failed: ${err.message}`);
      throw err;
    }
  }

  async function loadArrayBuffer(buffer, label = 'avatar.vrm') {
    onStatus?.('loading', `Loading ${label}...`);
    try {
      const gltf = await new Promise((resolve, reject) => {
        loader.parse(buffer, '', resolve, reject);
      });
      if (disposed) return null;
      return mountGltf(gltf, label);
    } catch (err) {
      console.error('[hermes-avatar] VRM parse error:', err);
      onStatus?.('error', `Load failed: ${err.message}`);
      throw err;
    }
  }

  function applyPose(vrm, t) {
    const h = vrm.humanoid;
    if (!h) return;

    const lUpper = h.getNormalizedBoneNode('leftUpperArm');
    const rUpper = h.getNormalizedBoneNode('rightUpperArm');
    const lLower = h.getNormalizedBoneNode('leftLowerArm');
    const rLower = h.getNormalizedBoneNode('rightLowerArm');
    const spine = h.getNormalizedBoneNode('spine');
    const chest = h.getNormalizedBoneNode('chest');
    const neck = h.getNormalizedBoneNode('neck');
    const head = h.getNormalizedBoneNode('head');

    const awakeFactor = 1 - sleepWeight;
    const awakeBreath = settings.idle_breathing ? Math.sin(t * 1.7) : 0;
    const sleepBreath = Math.sin(t * 1.15);
    const breath = awakeBreath * awakeFactor + sleepBreath * 1.75 * sleepWeight;
    const sway = (settings.idle_sway ? Math.sin(t * 0.65) : 0) * awakeFactor;

    // State-driven procedural posture offsets
    let neckY = sway * 0.045;
    let neckZ = (settings.idle_sway ? Math.sin(t * 0.45) * 0.02 : 0) * awakeFactor;
    let headX = (settings.idle_sway ? Math.sin(t * 0.9) * 0.018 : 0) * awakeFactor;
    let spineX = breath * 0.014;

    // Sleep posture: head droop, gentle side tilt, slumped shoulders, slow breathing bob
    if (sleepWeight > 0.001) {
      headX += (0.24 + Math.sin(t * 1.15 - 0.55) * 0.032) * sleepWeight;
      neckZ += (0.14 + Math.sin(t * 0.57) * 0.018) * sleepWeight;
      spineX += 0.055 * sleepWeight;
    }

    const reactionActive = Boolean(reactionExpr && performance.now() < reactionUntil);
    if (reactionActive) {
      const k = Math.max(0.25, Math.min(1, reactionIntensity));
      if (reactionExpr === 'sad') {
        headX += 0.13 * k;
        neckZ += 0.05 * k;
        spineX += 0.04 * k;
      } else if (reactionExpr === 'happy') {
        headX += (-0.045 + Math.sin(t * 3.6) * 0.018) * k;
        neckZ += -0.055 * k;
        spineX += -0.02 * k;
      } else if (reactionExpr === 'relaxed') {
        headX += 0.02 * k;
        neckZ += 0.045 * k;
      } else if (reactionExpr === 'surprised') {
        headX += -0.08 * k;
        spineX += -0.04 * k;
      } else if (reactionExpr === 'angry') {
        headX += 0.06 * k;
        neckZ += -0.03 * k;
        spineX += 0.05 * k;
      }
    } else if (agentState === 'listening') {
      const pulse = Math.min(1, Math.max(0, listeningLevel));
      neckZ += -0.068 - pulse * 0.035;
      neckY += Math.sin(t * 1.15) * 0.025;
      headX += -0.022 + Math.sin(t * 2.5) * (0.012 + pulse * 0.026);
      spineX += -0.018 - pulse * 0.014;
    } else if (agentState === 'thinking') {
      neckZ += 0.085;
      neckY += 0.05 + Math.sin(t * 1.1) * 0.03;
      headX += -0.055 + Math.sin(t * 1.3) * 0.015;
    } else if (agentState === 'working') {
      spineX += 0.045;
      neckY += Math.sin(t * 2.2) * 0.065;
      headX += 0.045 + Math.sin(t * 3.1) * 0.02;
    } else if (agentState === 'speaking') {
      neckY += Math.sin(t * 1.9) * 0.055;
      neckZ += Math.sin(t * 1.4) * 0.035;
      headX += Math.sin(t * 3.8) * 0.028;
    }

    // Cursor gaze subtle head/neck follow
    if (settings.look_at_cursor && awakeFactor > 0.05) {
      neckY += gazeX * 0.22 * awakeFactor;
      headX += -gazeY * 0.14 * awakeFactor;
    }

    let lUpperZ = settings.relaxed_arms ? -1.18 + breath * 0.015 : 0;
    let lUpperX = settings.relaxed_arms ? 0.06 : 0;
    let rUpperZ = settings.relaxed_arms ? 1.18 - breath * 0.015 : 0;
    let rUpperX = settings.relaxed_arms ? 0.06 : 0;
    let lLowerY = settings.relaxed_arms ? 0.18 : 0;
    let rLowerY = settings.relaxed_arms ? -0.18 : 0;
    let rLowerZ = 0;
    let lLowerZ = 0;

    // Procedural gesture presets (wave | nod | shake | bow | cheer)
    if (activeGesture) {
      const gElapsed = performance.now() - activeGesture.startedAt;
      if (gElapsed >= activeGesture.durationMs) {
        activeGesture = null;
        if (!currentAction) setActiveAnim('');
      } else {
        const p = gElapsed / activeGesture.durationMs;
        const env = p < 0.15 ? p / 0.15 : p > 0.82 ? (1 - p) / 0.18 : 1;
        const g = activeGesture.name;
        if (g === 'wave') {
          rUpperZ = THREE.MathUtils.lerp(rUpperZ, -0.75, env);
          rUpperX = THREE.MathUtils.lerp(rUpperX, -0.35, env);
          rLowerZ = Math.sin(p * Math.PI * 6) * 0.42 * env;
          neckZ += -0.09 * env;
        } else if (g === 'nod') {
          headX += Math.sin(p * Math.PI * 4) * 0.22 * env;
        } else if (g === 'shake') {
          neckY += Math.sin(p * Math.PI * 6) * 0.28 * env;
        } else if (g === 'bow') {
          spineX += 0.34 * env;
          headX += 0.22 * env;
        } else if (g === 'cheer') {
          lUpperZ = THREE.MathUtils.lerp(lUpperZ, 0.9, env);
          rUpperZ = THREE.MathUtils.lerp(rUpperZ, -0.9, env);
          lLowerZ = Math.sin(p * Math.PI * 6) * 0.25 * env;
          rLowerZ = -Math.sin(p * Math.PI * 6) * 0.25 * env;
          spineX += -0.05 * env;
          headX += -0.08 * env;
        }
      }
    }

    if (lUpper) {
      lUpper.rotation.z = lUpperZ;
      lUpper.rotation.x = lUpperX;
    }
    if (rUpper) {
      rUpper.rotation.z = rUpperZ;
      rUpper.rotation.x = rUpperX;
    }
    if (lLower) {
      lLower.rotation.y = lLowerY;
      lLower.rotation.z = lLowerZ;
    }
    if (rLower) {
      rLower.rotation.y = rLowerY;
      rLower.rotation.z = rLowerZ;
    }

    if (spine) spine.rotation.x = spineX;
    if (chest) chest.rotation.x = breath * 0.018;
    if (neck) {
      neck.rotation.y = neckY;
      neck.rotation.z = neckZ;
    }
    if (head) {
      head.rotation.x = headX;
    }
  }

  function updateExpressions(vrm, dt) {
    const em = vrm.expressionManager;
    if (!em) return;

    // Determine target emotion: transient reaction > manual override > agent state hint
    let activeExpr = manualExpr;
    let activeGoal = 0.85;
    if (reactionExpr && performance.now() < reactionUntil) {
      activeExpr = reactionExpr;
      activeGoal = reactionIntensity;
    } else {
      reactionExpr = null;
      if (manualExpr === 'neutral') {
        if (agentState === 'listening') {
          activeExpr = 'happy';
          activeGoal = 0.14 + Math.min(1, Math.max(0, listeningLevel)) * 0.14;
        } else if (agentState === 'working') {
          activeExpr = 'surprised';
          activeGoal = 0.16;
        } else if (agentState === 'thinking') {
          activeExpr = 'relaxed';
          activeGoal = 0.25;
        } else if (sleepWeight > 0.15) {
          activeExpr = 'relaxed';
          activeGoal = 0.28 * sleepWeight;
        }
      }
    }

    const speed = Math.min(1, dt * 8);
    for (const name of Object.keys(exprWeights)) {
      const goal = activeExpr === name ? activeGoal : 0;
      exprWeights[name] += (goal - exprWeights[name]) * speed;
      try {
        em.setValue(name, exprWeights[name]);
      } catch {
        // preset optional
      }
    }

    // Real-time WebAudio AnalyserNode lip-sync (or procedural fallback when TTS audio is inactive)
    speakPulse = Math.max(0, speakPulse - dt * 2.5);
    let targetAa = 0;
    let targetIh = 0;
    let targetOu = 0;
    if (lipTarget.active) {
      const sc = Math.max(0.2, Math.min(1.5, Number(settings.tts_lip_scale ?? 0.85)));
      targetAa = Math.min(0.65, lipTarget.aa * sc);
      targetIh = Math.min(0.45, lipTarget.ih * sc);
      targetOu = Math.min(0.4, lipTarget.ou * sc);
    } else if (mouthFallback && agentState === 'speaking') {
      targetAa = 0.06 + 0.18 * Math.abs(Math.sin(elapsed * 14.5)) * (0.5 + 0.5 * speakPulse);
      targetOu = targetAa * 0.25;
    } else if (sleepWeight > 0.45) {
      const inhale = Math.max(0, Math.sin(elapsed * 1.15));
      targetOu = 0.07 * inhale * sleepWeight;
    }
    const atkRate = Math.max(4, Math.min(40, Number(settings.tts_lip_attack ?? 18)));
    const relRate = Math.max(2, Math.min(35, Number(settings.tts_lip_release ?? 9.5)));
    const atk = Math.min(1, dt * atkRate);
    const rel = Math.min(1, dt * relRate);
    lipAa += (targetAa - lipAa) * (targetAa > lipAa ? atk : rel);
    lipIh += (targetIh - lipIh) * (targetIh > lipIh ? atk : rel);
    lipOu += (targetOu - lipOu) * (targetOu > lipOu ? atk : rel);
    if (lipAa < 0.002) lipAa = 0;
    if (lipIh < 0.002) lipIh = 0;
    if (lipOu < 0.002) lipOu = 0;
    mouthWeight = lipAa;
    try {
      em.setValue('aa', lipAa);
      em.setValue('ih', lipIh);
      em.setValue('ou', lipOu);
      em.setValue('oh', 0);
    } catch {
      // ignore
    }

    // Natural randomized blink
    let finalBlink = 0;
    if (settings.idle_blink) {
      blinkTimer -= dt;
      if (blinkTimer <= 0 && blinkPhase === 0) {
        blinkPhase = 0.0001;
      }
      let blinkWeight = 0;
      if (blinkPhase > 0) {
        blinkPhase += dt;
        const half = BLINK_DURATION * 0.5;
        if (blinkPhase < half) {
          blinkWeight = blinkPhase / half;
        } else if (blinkPhase < BLINK_DURATION) {
          blinkWeight = 1 - (blinkPhase - half) / half;
        } else {
          blinkPhase = 0;
          blinkTimer = 2.2 + Math.random() * 3.8;
        }
      }
      const lidGuard = Math.max(0, 1 - exprWeights.happy * 0.85);
      finalBlink = blinkWeight * lidGuard;
    }
    if (sleepWeight > 0.001) {
      finalBlink = Math.max(finalBlink, Math.min(1, sleepWeight * 1.15));
    }
    try {
      em.setValue('blink', finalBlink);
    } catch {
      try {
        em.setValue('blinkLeft', finalBlink);
        em.setValue('blinkRight', finalBlink);
      } catch {
        // ignore
      }
    }
  }

  function updateBehaviorsAndVfx(dt) {
    const reactionActive = Boolean(reactionExpr && performance.now() < reactionUntil);
    const busyNow = agentState !== 'idle' || reactionActive || lipTarget.active;
    if (busyNow) {
      if (isSleeping || forcedSleep) {
        wakeUp();
      } else {
        idleElapsed = 0;
      }
    } else if (settings.idle_sleep_enabled) {
      idleElapsed += dt;
    } else {
      idleElapsed = 0;
      if (isSleeping && !forcedSleep) setSleepingFlag(false);
    }

    const delayS = Math.max(5, Number(settings.idle_sleep_delay_s) || 30);
    const wantSleep = !busyNow && (forcedSleep || (Boolean(settings.idle_sleep_enabled) && idleElapsed >= delayS));
    const targetSleep = wantSleep ? 1 : 0;
    const rate = wantSleep ? 0.65 : 6.5;
    sleepWeight += (targetSleep - sleepWeight) * Math.min(1, dt * rate);
    if (sleepWeight < 0.002 && !wantSleep) sleepWeight = 0;
    if (sleepWeight > 0.998 && wantSleep) sleepWeight = 1;
    setSleepingFlag(sleepWeight > 0.45);

    // Snore audio synced to sleep breathing (~every 3.4s)
    if (isSleeping && settings.idle_sleep_snore && !audioMuted) {
      snoreTimer -= dt;
      if (snoreTimer <= 0) {
        snoreSynth.triggerBreath(audioVolume);
        snoreTimer = 3.2 + Math.random() * 0.6;
      }
    } else {
      snoreTimer = 0.55;
    }

    // Determine active head-anchored VFX
    let activeEffect = null;
    let effectIntensity = 1;
    const vfxExprs = new Set(['angry', 'happy', 'surprised', 'sad']);
    if (isSleeping) {
      activeEffect = 'sleep';
      effectIntensity = sleepWeight;
    } else if (reactionActive && vfxExprs.has(reactionExpr)) {
      activeEffect = reactionExpr;
      effectIntensity = reactionIntensity;
    } else if (vfxExprs.has(manualExpr)) {
      activeEffect = manualExpr;
      effectIntensity = 0.9;
    } else if (agentState === 'thinking') {
      activeEffect = 'thinking';
      effectIntensity = 0.9;
    }

    vfx.update(dt, {
      vrm: currentVrm,
      camera,
      effect: activeEffect,
      intensity: effectIntensity,
      enabled: Boolean(settings.vfx_enabled),
    });
  }

  function updateLookAt(dt) {
    const active = Boolean(settings.look_at_cursor) && !isSleeping;
    const goalX = active ? targetGazeX : 0;
    const goalY = active ? targetGazeY : 0;
    const k = Math.min(1, dt * 8);
    gazeX += (goalX - gazeX) * k;
    gazeY += (goalY - gazeY) * k;
    if (!currentVrm) return;
    const headBone = currentVrm.humanoid?.getNormalizedBoneNode('head');
    if (headBone) headBone.getWorldPosition(tmpHeadPos);
    else tmpHeadPos.set(0, 1.45, 0);
    camera.matrixWorld.extractBasis(tmpCamRight, tmpCamUp, tmpCamFwd);
    lookTarget.position
      .copy(tmpHeadPos)
      .addScaledVector(tmpCamFwd, 1.8)
      .addScaledVector(tmpCamRight, gazeX * 0.75)
      .addScaledVector(tmpCamUp, gazeY * 0.55);
  }

  function animate() {
    if (disposed) return;
    rafId = requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.1);
    elapsed += dt;

    if (currentVrm) {
      updateLookAt(dt);
      if (currentAction && mixer) {
        mixer.update(dt);
      } else {
        applyPose(currentVrm, elapsed);
      }
      updateExpressions(currentVrm, dt);
      currentVrm.update(dt);
      updateBehaviorsAndVfx(dt);
    }

    controls.update();
    renderer.render(scene, camera);

    frames += 1;
    fpsAccum += dt;
    if (fpsAccum >= 0.5) {
      onFps?.(Math.round(frames / fpsAccum));
      frames = 0;
      fpsAccum = 0;
    }
  }

  animate();

  return {
    loadUrl,
    loadArrayBuffer,
    setSettings(patch, reframe = false) {
      Object.assign(settings, patch);
      renderer.toneMappingExposure = settings.exposure;
      if (patch.tts_volume !== undefined) audioVolume = Number(patch.tts_volume) || 0.9;
      if (patch.idle_sleep_enabled === false && !forcedSleep) wakeUp();
      if (patch.idle_sleep_snore === false) snoreSynth.stop();
      if (patch.default_expression) manualExpr = patch.default_expression;
      if (patch.appearance_overrides !== undefined) applyAppearanceOverrides();
      if (reframe) applyCameraFraming();
    },
    getAppearanceInfo,
    getSettings() {
      return { ...settings };
    },
    setExpression(name) {
      manualExpr = name || 'neutral';
      if (manualExpr !== 'neutral') wakeUp();
    },
    triggerReaction(name, durationOrOpts = 6000, intensity = 0.9) {
      if (!name || name === 'neutral') {
        reactionExpr = null;
        reactionUntil = 0;
        return;
      }
      wakeUp();
      let dur = 6000;
      let strength = intensity;
      if (durationOrOpts && typeof durationOrOpts === 'object') {
        dur = Number(durationOrOpts.durationMs) || 6000;
        strength = durationOrOpts.intensity ?? 0.9;
      } else {
        dur = Number(durationOrOpts) || 6000;
      }
      reactionExpr = name;
      reactionIntensity = Math.max(0.1, Math.min(1, Number(strength) || 0.9));
      reactionUntil = performance.now() + Math.max(500, dur);
    },
    setAgentState(nextState) {
      const prev = agentState;
      agentState = nextState || 'idle';
      if (agentState !== 'idle') wakeUp();
      else if (prev !== 'idle') idleElapsed = 0;
      if (agentState === 'speaking') speakPulse = 1;
    },
    setListeningLevel(level) {
      listeningLevel = Math.max(0, Math.min(1, Number(level) || 0));
    },
    setAudioState({ muted, volume } = {}) {
      if (muted !== undefined) {
        audioMuted = Boolean(muted);
        if (audioMuted) snoreSynth.stop();
      }
      if (volume !== undefined) audioVolume = Math.max(0, Math.min(1, Number(volume) || 0.9));
    },
    wake() {
      wakeUp();
    },
    forceSleep() {
      stopAnimation();
      reactionExpr = null;
      reactionUntil = 0;
      manualExpr = 'neutral';
      forcedSleep = true;
      idleElapsed = Math.max(5, Number(settings.idle_sleep_delay_s) || 30);
    },
    playVrmaBuffer,
    playGesture,
    stopAnimation,
    triggerHeadpat,
    triggerPoke,
    setLipSync(levels) {
      if (!levels || !levels.active) {
        lipTarget = { aa: 0, ih: 0, ou: 0, active: false };
        return;
      }
      lipTarget = {
        aa: Math.max(0, Math.min(1, Number(levels.aa) || 0)),
        ih: Math.max(0, Math.min(1, Number(levels.ih) || 0)),
        ou: Math.max(0, Math.min(1, Number(levels.ou) || 0)),
        active: true,
      };
    },
    setMouthFallback(enabled) {
      mouthFallback = Boolean(enabled);
    },
    pulseSpeak() {
      speakPulse = 1;
    },
    resetCamera() {
      applyCameraFraming();
    },
    setOrbitEnabled(enabled) {
      controls.enabled = Boolean(enabled);
    },
    dispose() {
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', handleWindowPointerMove);
      canvas?.removeEventListener('pointerdown', handleCanvasPointerDown);
      canvas?.removeEventListener('pointerup', handleCanvasPointerUp);
      stopAnimation();
      scene.remove(lookTarget);
      vfx.dispose();
      snoreSynth.dispose();
      ro.disconnect();
      controls.dispose();
      if (currentVrm) {
        scene.remove(currentVrm.scene);
        VRMUtils.deepDispose(currentVrm.scene);
        currentVrm = null;
      }
      renderer.dispose();
    },
  };
}

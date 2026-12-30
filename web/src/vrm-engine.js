import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { VRMAnimationLoaderPlugin, createVRMAnimationClip } from '@pixiv/three-vrm-animation';
import { createAvatarVfx, createSnoreSynth } from './avatar-vfx.js';
import { createAsciiView } from './ascii-view.js';

export const GESTURE_PRESETS = ['wave', 'nod', 'shake', 'bow', 'cheer'];

// Voices that speak Turkish: Edge's tr-* and the Turkish Pocket TTS ones (azelma-tr).
export const isTurkishVoice = (v) => v.startsWith('edge:tr-') || v.endsWith('-tr');

export const DEFAULT_SETTINGS = {
  default_model: '',
  background: 'studio',
  background_color: '#111318',
  exposure: 1.05,
  camera_distance: 1.25,
  camera_y_offset: 0.0,
  ascii: false, // drawn with terminal characters
  ascii_detail: 34, // rows of characters
  idle_breathing: true,
  idle_blink: true,
  idle_sway: true,
  idle_sleep_enabled: true,
  idle_sleep_delay_s: 30,
  idle_sleep_snore: true,
  idle_bored_face: true,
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
  const asciiView = createAsciiView({ canvas, container });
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
    // Deeply asleep -> stretch + yawn on the way up (a gesture started right after overrides it)
    if (sleepWeight > 0.6 && !activeGesture && !currentAction) {
      activeGesture = { name: 'wake', startedAt: performance.now(), durationMs: 1900 };
    }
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

  // --- Procedural motion system ----------------------------------------------
  // Every agent state has a blend weight eased toward 0/1, so switching states
  // flows instead of snapping. Pose = relaxed base + organic idle layer +
  // weighted state layers, then reactions/gaze/gestures, then the sleep pose
  // blended over everything by sleepWeight.
  // Forward bend signs for the normalized rig (avatar faces +Z).
  const ARM_FWD = -1; // upperArm.rotation.x that swings the arm forward
  const L_ELBOW = -1; // leftLowerArm.rotation.y that bends the forearm forward
  const R_ELBOW = 1; // rightLowerArm.rotation.y that bends the forearm forward
  const L_INWARD = -1; // leftUpperArm.rotation.y that twists a bent forearm across the body
  const R_INWARD = 1; // rightUpperArm.rotation.y, same
  const PRONATE = 1.3; // lowerArm.rotation.x (YZX order) turning a forward forearm palm-down, both sides
  // hand.rotation.z flexes the fingers down: +z right hand, -z left hand
  const POSE_KEYS = [
    'spineX', 'spineY', 'spineZ', 'chestX', 'chestY', 'chestZ',
    'neckX', 'neckY', 'neckZ', 'headX', 'headY', 'headZ',
    'lShZ', 'rShZ', 'lUpX', 'lUpY', 'lUpZ', 'rUpX', 'rUpY', 'rUpZ',
    'lLoX', 'lLoY', 'lLoZ', 'rLoX', 'rLoY', 'rLoZ', 'lHandX', 'lHandZ', 'rHandX', 'rHandZ',
    'lCurl', 'rCurl', // finger curl 0 = flat .. 1 = fist
  ];
  const IDLE_ACTIONS = ['glance', 'tilt', 'stretch', 'shift', 'hands', 'look_around'];
  const smooth01 = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  const envelope = (age, dur, fadeIn, fadeOut) =>
    Math.min(smooth01(age / fadeIn), smooth01((dur - age) / fadeOut));
  // Layered incommensurate sines: cheap organic noise in about [-1, 1]
  const wob = (t, s) =>
    Math.sin(t * 0.71 + s) * 0.5 + Math.sin(t * 1.33 + s * 2.1) * 0.3 + Math.sin(t * 2.17 + s * 3.7) * 0.2;

  const stateW = { idle: 1, listening: 0, thinking: 0, working: 0, speaking: 0 };
  let idleAction = null; // { name, age, dur, side }
  let idleActionW = 0;
  let idleActionTimer = 5 + Math.random() * 5;
  let thinkSide = 1;
  let thinkSideW = 1;
  let thinkSwapTimer = 4;
  let workGlance = null; // { age, dur }
  let workGlanceW = 0;
  let workGlanceTimer = 3.5;
  let sleepJerk = 0;
  let sleepJerkPeriod = 10;
  let sleepJerkTimer = 10;
  let gestureEnv = 0;
  let boredW = 0; // half-lidded, slightly droopy idle face

  function updateMotion(dt) {
    const k = Math.min(1, dt * 3.2);
    for (const s of Object.keys(stateW)) {
      stateW[s] += ((agentState === s ? 1 : 0) - stateW[s]) * k;
    }

    // Idle fidgets: one small action every 7-15 s while nothing else is going on
    const reactionActive = Boolean(reactionExpr && performance.now() < reactionUntil);
    const calm =
      agentState === 'idle' && !activeGesture && !reactionActive && sleepWeight < 0.05 && settings.idle_sway;
    if (idleAction) {
      idleAction.age += dt;
      const env = envelope(idleAction.age, idleAction.dur, 0.45, 0.6);
      idleActionW = calm ? env : Math.max(0, idleActionW - dt * 3);
      if (idleAction.age >= idleAction.dur || (!calm && idleActionW <= 0)) {
        idleAction = null;
        idleActionW = 0;
        idleActionTimer = 7 + Math.random() * 8;
      }
    } else if (calm) {
      idleActionTimer -= dt;
      if (idleActionTimer <= 0) {
        const name = IDLE_ACTIONS[Math.floor(Math.random() * IDLE_ACTIONS.length)];
        const dur = name === 'look_around' ? 3.4 : name === 'stretch' ? 2.8 : 2.2 + Math.random() * 0.8;
        idleAction = { name, age: 0, dur, side: Math.random() < 0.5 ? -1 : 1 };
      }
    }

    // Thinking: switch the pondering side now and then
    thinkSwapTimer -= dt;
    if (thinkSwapTimer <= 0) {
      thinkSide *= -1;
      thinkSwapTimer = 4 + Math.random() * 3;
    }
    thinkSideW += (thinkSide - thinkSideW) * Math.min(1, dt * 1.1);

    // Working: glance up from the "keyboard" every few seconds
    if (workGlance) {
      workGlance.age += dt;
      workGlanceW = envelope(workGlance.age, workGlance.dur, 0.25, 0.35);
      if (workGlance.age >= workGlance.dur) {
        workGlance = null;
        workGlanceW = 0;
      }
    } else if (stateW.working > 0.5) {
      workGlanceTimer -= dt;
      if (workGlanceTimer <= 0) {
        workGlance = { age: 0, dur: 1.1 + Math.random() * 0.6 };
        workGlanceTimer = 3.5 + Math.random() * 4;
      }
    }

    // Sleep: head sinks slowly, then a small nodding-off jerk resets it
    sleepJerk = Math.max(0, sleepJerk - dt * 2.2);
    if (isSleeping) {
      sleepJerkTimer -= dt;
      if (sleepJerkTimer <= 0) {
        sleepJerk = 1;
        sleepJerkPeriod = 9 + Math.random() * 7;
        sleepJerkTimer = sleepJerkPeriod;
      }
    } else {
      sleepJerkTimer = sleepJerkPeriod;
    }
  }

  // Finger curl, ported from MoneyPrinterTurbo vrm_avatar scene.js (spec.hands 'relaxed').
  // Fingers point along +X (left) / -X (right) in the normalized rig, so curling is a roll about
  // Z. Each finger curls a bit more than the one before it (index -> little) and drifts on its
  // own, so a hand at rest never sits flat and open.
  const FINGERS = ['Index', 'Middle', 'Ring', 'Little'];
  function curlHand(bone, side, curl, t) {
    const sgn = side === 'left' ? -1 : 1;
    const c0 = Math.max(0, Math.min(1, curl));
    FINGERS.forEach((f, k) => {
      const drift = 0.06 * Math.sin(t * (0.9 + k * 0.23) + k * 1.7 + (side === 'left' ? 0 : 2.4));
      const c = Math.max(0, Math.min(1, c0 + (k - 1) * 0.08 + drift));
      const spread = (k - 1.5) * 0.04 * (1 - c);
      const pr = bone(`${side}${f}Proximal`);
      const im = bone(`${side}${f}Intermediate`);
      const di = bone(`${side}${f}Distal`);
      if (pr) pr.rotation.set(0, spread, sgn * c * (1.15 + k * 0.05));
      if (im) im.rotation.set(0, 0, sgn * c * 1.35);
      if (di) di.rotation.set(0, 0, sgn * c * 0.9);
    });
    const tm = bone(`${side}ThumbMetacarpal`);
    const tp = bone(`${side}ThumbProximal`);
    const td = bone(`${side}ThumbDistal`);
    if (tm) tm.rotation.set(0, sgn * -0.35 * c0, sgn * 0.2 * c0);
    if (tp) tp.rotation.set(0, sgn * -0.45 * c0, 0);
    if (td) td.rotation.set(0, sgn * -0.4 * c0, 0);
  }

  function applyPose(vrm, t) {
    const h = vrm.humanoid;
    if (!h) return;
    const bone = (n) => h.getNormalizedBoneNode(n);

    const awake = 1 - sleepWeight;
    const swayOn = settings.idle_sway ? 1 : 0;
    const armsOn = settings.relaxed_arms ? 1 : 0;
    const breath = settings.idle_breathing ? Math.sin(t * 1.7) : 0;
    const P = {};
    for (const key of POSE_KEYS) P[key] = 0;
    const mix = (key, target, w) => {
      P[key] += (target - P[key]) * w;
    };

    // Relaxed base: arms close to the body, elbows softly bent forward
    P.lUpZ = -1.24 * armsOn;
    P.rUpZ = 1.24 * armsOn;
    P.lCurl = 0.55;
    P.rCurl = 0.55;
    P.lUpX = 0.04 * ARM_FWD * armsOn;
    P.rUpX = 0.04 * ARM_FWD * armsOn;
    P.lLoY = 0.22 * L_ELBOW * armsOn;
    P.rLoY = 0.22 * R_ELBOW * armsOn;

    // Organic idle layer: breathing through chest and shoulders, weight shift, drift
    P.chestX += breath * 0.02;
    P.spineX += breath * 0.01;
    P.lShZ += breath * 0.014;
    P.rShZ -= breath * 0.014;
    P.lUpZ += breath * 0.012 * armsOn;
    P.rUpZ -= breath * 0.012 * armsOn;
    const shift = wob(t * 0.32, 1) * swayOn;
    P.spineZ += shift * 0.028;
    P.chestZ -= shift * 0.012;
    P.neckZ -= shift * 0.016;
    P.spineY += wob(t * 0.21, 9) * 0.03 * swayOn;
    P.neckY += wob(t * 0.27, 4) * 0.05 * swayOn;
    P.headX += wob(t * 0.31, 7) * 0.022 * swayOn;
    P.lUpX += wob(t * 0.4, 2) * 0.025 * swayOn * armsOn;
    P.rUpX += wob(t * 0.4, 5) * 0.025 * swayOn * armsOn;

    // Idle fidget actions
    const wIdle = stateW.idle * idleActionW;
    if (idleAction && wIdle > 0.001) {
      const a = idleAction;
      const s = a.side;
      if (a.name === 'glance') {
        P.neckY += 0.4 * s * wIdle;
        P.headX += -0.04 * wIdle;
      } else if (a.name === 'tilt') {
        P.neckZ += 0.19 * s * wIdle;
        P.headZ += 0.08 * s * wIdle;
        P.headX += -0.05 * wIdle;
      } else if (a.name === 'stretch') {
        mix('lUpZ', -0.95, wIdle);
        mix('rUpZ', 0.95, wIdle);
        P.lUpX += -0.3 * ARM_FWD * wIdle;
        P.rUpX += -0.3 * ARM_FWD * wIdle;
        P.chestX += -0.09 * wIdle;
        P.spineX += -0.04 * wIdle;
        P.headX += -0.14 * wIdle;
        P.lShZ += 0.08 * wIdle;
        P.rShZ -= 0.08 * wIdle;
      } else if (a.name === 'shift') {
        P.spineZ += 0.07 * s * wIdle;
        P.chestZ += -0.03 * s * wIdle;
        P.neckZ += -0.05 * s * wIdle;
      } else if (a.name === 'hands') {
        mix('lUpX', 0.3 * ARM_FWD, wIdle);
        mix('rUpX', 0.3 * ARM_FWD, wIdle);
        mix('lUpY', 0.3 * L_INWARD, wIdle);
        mix('rUpY', 0.3 * R_INWARD, wIdle);
        mix('lLoY', 1.5 * L_ELBOW, wIdle);
        mix('rLoY', 1.5 * R_ELBOW, wIdle);
        mix('lLoX', PRONATE, wIdle);
        mix('rLoX', PRONATE, wIdle);
        // Checking her nails: fingers flex up and down
        P.lHandZ += (0.35 + Math.sin(t * 2.6) * 0.15) * wIdle;
        mix('lCurl', 0.3, wIdle);
        mix('rCurl', 0.3, wIdle);
        P.rHandZ += (-0.35 - Math.sin(t * 2.6 + 1.2) * 0.15) * wIdle;
        P.headX += 0.3 * wIdle;
        P.neckY += 0.08 * s * wIdle;
      } else if (a.name === 'look_around') {
        P.neckY += Math.sin(a.age * 1.9) * 0.36 * s * wIdle;
        P.headX += (-0.04 + Math.sin(a.age * 1.3) * 0.04) * wIdle;
      }
    }

    // Listening: lean in, head tilted toward the speaker, hands loosely together
    const wL = stateW.listening;
    if (wL > 0.001) {
      const pulse = Math.min(1, Math.max(0, listeningLevel));
      P.neckZ += (-0.068 - pulse * 0.035) * wL;
      P.neckY += Math.sin(t * 1.15) * 0.025 * wL;
      P.headX += (-0.022 + Math.sin(t * 2.5) * (0.012 + pulse * 0.026)) * wL;
      P.spineX += (-0.018 - pulse * 0.014) * wL;
      if (armsOn) {
        mix('lUpZ', -1.32, wL);
        mix('rUpZ', 1.32, wL);
        mix('lUpX', 0.22 * ARM_FWD, wL);
        mix('rUpX', 0.22 * ARM_FWD, wL);
        mix('lUpY', 0.55 * L_INWARD, wL);
        mix('rUpY', 0.55 * R_INWARD, wL);
        mix('lLoY', 1.05 * L_ELBOW, wL);
        mix('rLoY', 1.05 * R_ELBOW, wL);
      }
    }

    // Thinking: hand on chin, other arm folded under it, eyes up, slow side swaps
    const wT = stateW.thinking;
    if (wT > 0.001) {
      const side = thinkSideW;
      P.neckZ += 0.11 * side * wT;
      P.neckY += (0.1 * side + Math.sin(t * 0.8) * 0.025) * wT;
      P.headX += (-0.1 + Math.sin(t * 1.1) * 0.015) * wT;
      P.spineX += 0.015 * wT;
      P.spineZ += -0.025 * side * wT;
      if (armsOn) {
        mix('rUpZ', 1.2, wT);
        mix('rUpX', 0.42 * ARM_FWD, wT);
        mix('rUpY', 0.6 * R_INWARD, wT);
        mix('rLoY', 2.3 * R_ELBOW, wT);
        mix('rHandZ', -0.5, wT);
        mix('rCurl', 0.5, wT);
        mix('lCurl', 0.4, wT);
        // Pondering chin tap in short bursts
        P.rHandZ += Math.sin(t * 7.5) * 0.08 * Math.max(0, Math.sin(t * 0.9)) * wT;
        mix('lUpZ', -1.28, wT);
        mix('lUpX', 0.12 * ARM_FWD, wT);
        mix('lUpY', 0.75 * L_INWARD, wT);
        mix('lLoY', 1.45 * L_ELBOW, wT);
      }
    }

    // Working ("terminal"): typing pose, eyes down scanning lines, glancing up
    const wW = stateW.working;
    if (wW > 0.001) {
      const p = (t * 0.42) % 1;
      const scan = p < 0.84 ? p / 0.84 - 0.5 : 0.5 - (p - 0.84) / 0.16;
      const g = workGlanceW;
      P.headX += (0.26 - 0.32 * g) * wW;
      P.neckY += scan * 0.13 * (1 - g) * wW;
      P.spineX += 0.05 * wW;
      if (armsOn) {
        mix('lUpZ', -1.3, wW);
        mix('rUpZ', 1.3, wW);
        mix('lUpX', 0.35 * ARM_FWD, wW);
        mix('rUpX', 0.35 * ARM_FWD, wW);
        mix('lUpY', 0.35 * L_INWARD, wW);
        mix('rUpY', 0.35 * R_INWARD, wW);
        mix('lLoY', 1.35 * L_ELBOW, wW);
        mix('rLoY', 1.35 * R_ELBOW, wW);
        mix('lLoX', PRONATE, wW);
        mix('rLoX', PRONATE, wW);
        // Key taps: sharp finger-down pulses in bursts, hands out of phase
        const typing = 1 - g * 0.85;
        const tapL = Math.pow(Math.max(0, Math.sin(t * 13)), 3) * Math.max(0, Math.sin(t * 1.7));
        const tapR = Math.pow(Math.max(0, Math.sin(t * 15 + 1)), 3) * Math.max(0, Math.sin(t * 1.7 + 2.2));
        mix('lCurl', 0.28, wW);
        mix('rCurl', 0.28, wW);
        P.lCurl += tapL * 0.12 * typing * wW;
        P.rCurl += tapR * 0.12 * typing * wW;
        P.lHandZ += (0.08 - tapL * 0.22) * typing * wW;
        P.rHandZ += (-0.08 + tapR * 0.22) * typing * wW;
        P.lUpY += Math.sin(t * 0.9) * 0.05 * typing * wW;
        P.rUpY += Math.sin(t * 0.9 + 1.5) * 0.05 * typing * wW;
      }
    }

    // Speaking: nods on emphasis, alternating "explaining" hand gestures
    const wS = stateW.speaking;
    if (wS > 0.001) {
      P.headX += (-mouthWeight * 0.09 + Math.sin(t * 3.8) * 0.018) * wS;
      P.neckY += wob(t * 0.9, 3) * 0.08 * wS;
      P.neckZ += wob(t * 0.7, 6) * 0.05 * wS;
      P.spineX += -mouthWeight * 0.02 * wS;
      if (armsOn) {
        // Each hand comes up to "explain" for a beat, then drops; right hand leads
        const gr = smooth01(wob(t * 0.6, 11) * 1.8 + 0.15) * wS;
        const gl = smooth01(wob(t * 0.6, 17) * 1.8 - 0.35) * wS;
        mix('rUpX', 0.4 * ARM_FWD, gr);
        mix('rUpY', 0.25 * R_INWARD, gr);
        mix('rLoY', 1.25 * R_ELBOW, gr);
        mix('rLoX', -0.5, gr);
        mix('rUpZ', 1.12, gr);
        P.rHandZ += -0.25 * gr;
        mix('lUpX', 0.35 * ARM_FWD, gl);
        mix('lUpY', 0.25 * L_INWARD, gl);
        mix('lLoY', 1.15 * L_ELBOW, gl);
        mix('lLoX', -0.5, gl);
        mix('rCurl', 0.22, gr);
        mix('lCurl', 0.22, gl);
        P.lHandZ += 0.25 * gl;
      }
    }

    // Transient emotion reactions
    const reactionActive = Boolean(reactionExpr && performance.now() < reactionUntil);
    if (reactionActive) {
      const k = Math.max(0.25, Math.min(1, reactionIntensity));
      if (reactionExpr === 'sad') {
        P.headX += 0.13 * k;
        P.neckZ += 0.05 * k;
        P.spineX += 0.04 * k;
        P.lShZ -= 0.05 * k;
        P.rShZ += 0.05 * k;
      } else if (reactionExpr === 'happy') {
        P.headX += (-0.045 + Math.sin(t * 3.6) * 0.018) * k;
        P.neckZ += -0.055 * k;
        P.spineX += -0.02 * k;
        P.spineZ += Math.sin(t * 3.6) * 0.02 * k;
      } else if (reactionExpr === 'relaxed') {
        P.headX += 0.02 * k;
        P.neckZ += 0.045 * k;
      } else if (reactionExpr === 'surprised') {
        P.headX += -0.08 * k;
        P.spineX += -0.04 * k;
        P.lShZ += 0.06 * k;
        P.rShZ -= 0.06 * k;
      } else if (reactionExpr === 'angry') {
        P.headX += 0.06 * k;
        P.neckZ += -0.03 * k;
        P.spineX += 0.05 * k;
      }
    }

    // Head follows the (cursor or state-biased) gaze
    if (awake > 0.05) {
      P.neckY += gazeX * 0.22 * awake;
      P.headX += -gazeY * 0.14 * awake;
    }

    // Sleep pose blended over everything: limp arms, sinking head, dozing sway
    if (sleepWeight > 0.001) {
      const sb = Math.sin(t * 1.15);
      const sink = 1 - sleepJerkTimer / Math.max(1, sleepJerkPeriod);
      const S = {};
      for (const key of POSE_KEYS) S[key] = 0;
      S.headX = 0.26 + sink * 0.12 - sleepJerk * 0.22 + Math.sin(t * 1.15 - 0.55) * 0.03;
      S.headZ = 0.04;
      S.neckZ = 0.14 + Math.sin(t * 0.57) * 0.02;
      S.neckY = 0.04;
      S.spineX = 0.06 + sb * 0.018;
      S.spineZ = Math.sin(t * 0.3) * 0.03;
      S.chestX = sb * 0.034;
      S.lShZ = -0.05 + sb * 0.022;
      S.rShZ = 0.05 - sb * 0.022;
      S.lUpZ = -1.36 * armsOn;
      S.rUpZ = 1.36 * armsOn;
      S.lLoY = 0.12 * L_ELBOW * armsOn;
      S.rLoY = 0.12 * R_ELBOW * armsOn;
      S.lHandZ = -0.12 * armsOn;
      S.rHandZ = 0.12 * armsOn;
      S.lCurl = 0.62;
      S.rCurl = 0.62;
      for (const key of POSE_KEYS) P[key] += (S[key] - P[key]) * sleepWeight;
    }

    // Procedural gesture presets (wave | nod | shake | bow | cheer | wake)
    gestureEnv = 0;
    if (activeGesture) {
      const gElapsed = performance.now() - activeGesture.startedAt;
      if (gElapsed >= activeGesture.durationMs) {
        activeGesture = null;
        if (!currentAction) setActiveAnim('');
      } else {
        const p = gElapsed / activeGesture.durationMs;
        const env = p < 0.15 ? p / 0.15 : p > 0.82 ? (1 - p) / 0.18 : 1;
        gestureEnv = env;
        const g = activeGesture.name;
        if (g === 'wave') {
          mix('rUpZ', -0.75, env);
          mix('rUpX', -0.35, env);
          P.rLoZ = Math.sin(p * Math.PI * 6) * 0.42 * env;
          P.neckZ += -0.09 * env;
        } else if (g === 'nod') {
          P.headX += Math.sin(p * Math.PI * 4) * 0.22 * env;
        } else if (g === 'shake') {
          P.neckY += Math.sin(p * Math.PI * 6) * 0.28 * env;
        } else if (g === 'bow') {
          P.spineX += 0.34 * env;
          P.headX += 0.22 * env;
        } else if (g === 'cheer') {
          mix('lUpZ', 0.9, env);
          mix('rUpZ', -0.9, env);
          P.lLoZ = Math.sin(p * Math.PI * 6) * 0.25 * env;
          P.rLoZ = -Math.sin(p * Math.PI * 6) * 0.25 * env;
          P.spineX += -0.05 * env;
          P.headX += -0.08 * env;
        } else if (g === 'wake') {
          // Woken up: right arm stretches overhead, left hand covers the yawn
          mix('rUpZ', -1.05, env);
          mix('rUpX', 0.15 * ARM_FWD, env);
          mix('rLoY', 0.45 * R_ELBOW, env);
          mix('lUpZ', -1.2, env);
          mix('lUpX', 0.42 * ARM_FWD, env);
          mix('lUpY', 0.62 * L_INWARD, env);
          mix('lLoY', 2.35 * L_ELBOW, env);
          mix('lHandZ', 0.5, env);
          mix('rCurl', 0.12, env);
          mix('lCurl', 0.35, env);
          P.chestX += -0.1 * env;
          P.spineX += -0.05 * env;
          P.headX += -0.2 * env;
          P.neckZ += Math.sin(p * Math.PI * 2) * 0.06 * env;
        }
      }
    }

    const setRot = (node, x, y, z, order = 'XYZ') => {
      if (node) node.rotation.set(x, y, z, order);
    };
    setRot(bone('spine'), P.spineX, P.spineY, P.spineZ);
    setRot(bone('chest'), P.chestX, P.chestY, P.chestZ);
    setRot(bone('neck'), P.neckX, P.neckY, P.neckZ);
    setRot(bone('head'), P.headX, P.headY, P.headZ);
    setRot(bone('leftShoulder'), 0, 0, P.lShZ);
    setRot(bone('rightShoulder'), 0, 0, P.rShZ);
    setRot(bone('leftUpperArm'), P.lUpX, P.lUpY, P.lUpZ);
    setRot(bone('rightUpperArm'), P.rUpX, P.rUpY, P.rUpZ);
    setRot(bone('leftLowerArm'), P.lLoX, P.lLoY, P.lLoZ, 'YZX');
    setRot(bone('rightLowerArm'), P.rLoX, P.rLoY, P.rLoZ, 'YZX');
    setRot(bone('leftHand'), P.lHandX, 0, P.lHandZ);
    setRot(bone('rightHand'), P.rHandX, 0, P.rHandZ);
    curlHand(bone, 'left', P.lCurl, t);
    curlHand(bone, 'right', P.rCurl, t);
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
        } else if (boredW > 0.01) {
          // Bored: brows droop a touch (the lids are lowered below, with the blink)
          activeExpr = 'sad';
          activeGoal = 0.3 * boredW;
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
    if (activeGesture?.name === 'wake') {
      // Yawn: mouth opens wide through the middle of the stretch
      const yawn = gestureEnv * Math.sin(Math.min(1, (performance.now() - activeGesture.startedAt) / activeGesture.durationMs) * Math.PI);
      targetAa = Math.max(targetAa, 0.75 * yawn);
      targetOu = Math.max(targetOu, 0.3 * yawn);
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
    // Bored idle face: eased in after a few calm seconds, out at once on any activity
    const reactionNow = Boolean(reactionExpr && performance.now() < reactionUntil);
    const boredGoal =
      settings.idle_bored_face && agentState === 'idle' && manualExpr === 'neutral' && !reactionNow &&
      !activeGesture && !lipTarget.active
        ? 1
        : 0;
    boredW += (boredGoal - boredW) * Math.min(1, dt * (boredGoal ? 0.8 : 6));
    if (boredW > 0.001) {
      // Half-lidded eyes that sag a little lower now and then; normal blinks still close them fully
      const lid = (0.4 + Math.max(0, Math.sin(elapsed * 0.37)) * 0.08) * boredW;
      finalBlink = lid + (1 - lid) * finalBlink;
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
    // States steer the eyes: thinking looks up to the side, working looks down at the "keys"
    const focus = Math.min(0.85, stateW.thinking + stateW.working * (1 - workGlanceW));
    let biasX = stateW.thinking * 0.55 * thinkSideW;
    let biasY = stateW.thinking * 0.6 + stateW.working * (-0.55 + workGlanceW * 0.75);
    if (idleAction && (idleAction.name === 'glance' || idleAction.name === 'look_around')) {
      const sweep = idleAction.name === 'glance' ? 1 : Math.sin(idleAction.age * 1.9);
      biasX += idleActionW * stateW.idle * idleAction.side * sweep * 0.8;
    }
    if (isSleeping) {
      biasX = 0;
      biasY = 0;
    }
    const cursorK = active ? 1 - focus : 0;
    const goalX = targetGazeX * cursorK + biasX;
    const goalY = targetGazeY * cursorK + biasY;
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
      updateMotion(dt);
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
    asciiView.draw(dt, agentState === 'working');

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
      asciiView.set({ on: patch.ascii, detail: patch.ascii_detail });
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
    /** Starts one idle move now: glance, tilt, stretch, shift, hands or look_around. */
    fidget(name, side = 1) {
      if (!IDLE_ACTIONS.includes(name)) return;
      idleAction = { name, age: 0, dur: name === 'look_around' ? 3.4 : name === 'stretch' ? 2.8 : 2.4, side };
    },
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
      asciiView.dispose();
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

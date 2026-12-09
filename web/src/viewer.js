import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';

const canvas = document.getElementById('avatar-canvas');
const stage = document.getElementById('stage');
const statusDot = document.getElementById('status-dot');
const statusText = document.getElementById('status-text');
const fpsText = document.getElementById('fps-text');
const modelSelect = document.getElementById('model-select');
const exprButtons = document.getElementById('expr-buttons');
const dropOverlay = document.getElementById('drop-overlay');
const settingsToggle = document.getElementById('settings-toggle');
const settingsDrawer = document.getElementById('settings-drawer');
const resetBtn = document.getElementById('reset-settings');
const uploadBtn = document.getElementById('upload-btn');
const uploadInput = document.getElementById('upload-input');
const bgSelect = document.getElementById('bg-select');
const bgColor = document.getElementById('bg-color');
const exposureRange = document.getElementById('exposure-range');
const exposureVal = document.getElementById('exposure-val');
const zoomRange = document.getElementById('zoom-range');
const zoomVal = document.getElementById('zoom-val');
const yOffsetRange = document.getElementById('yoffset-range');
const yOffsetVal = document.getElementById('yoffset-val');
const optBreath = document.getElementById('opt-breath');
const optBlink = document.getElementById('opt-blink');
const optSway = document.getElementById('opt-sway');
const optArms = document.getElementById('opt-arms');

const settings = {
  default_model: '',
  background: 'studio',
  background_color: '#111318',
  exposure: 1.05,
  camera_distance: 1.25,
  camera_y_offset: 0.0,
  idle_breathing: true,
  idle_blink: true,
  idle_sway: true,
  relaxed_arms: true,
  default_expression: 'neutral',
};

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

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
let baseFrameTarget = new THREE.Vector3(0, 1.35, 0);
let targetExpr = 'neutral';
const exprWeights = {
  happy: 0,
  relaxed: 0,
  surprised: 0,
  sad: 0,
  angry: 0,
};

// Blink state
let blinkTimer = 2.4;
let blinkPhase = 0; // 0 = open, >0 = closing/opening
const BLINK_DURATION = 0.14;
let saveTimer = null;

function setStatus(state, text) {
  statusDot.className = `dot ${state}`;
  statusText.textContent = text;
}

function applyBackground() {
  if (settings.background === 'transparent') {
    document.body.style.background = 'transparent';
  } else if (settings.background === 'midnight') {
    document.body.style.background = 'radial-gradient(circle at 50% 20%, #141826 0%, #090b10 75%)';
  } else if (settings.background === 'solid') {
    document.body.style.background = settings.background_color || '#111318';
  } else {
    document.body.style.background = 'radial-gradient(circle at 50% 25%, #1d2230 0%, #111318 72%)';
  }
}

function applyCameraFraming() {
  const targetY = baseFrameTarget.y + settings.camera_y_offset;
  controls.target.set(baseFrameTarget.x, targetY, baseFrameTarget.z);
  camera.position.set(baseFrameTarget.x, targetY + 0.06, settings.camera_distance);
  controls.update();
}

function syncControlsFromSettings() {
  bgSelect.value = settings.background;
  bgColor.value = settings.background_color;
  bgColor.style.display = settings.background === 'solid' ? 'inline-block' : 'none';
  exposureRange.value = String(settings.exposure);
  exposureVal.textContent = settings.exposure.toFixed(2);
  zoomRange.value = String(settings.camera_distance);
  zoomVal.textContent = settings.camera_distance.toFixed(2);
  yOffsetRange.value = String(settings.camera_y_offset);
  yOffsetVal.textContent = settings.camera_y_offset.toFixed(2);
  optBreath.checked = Boolean(settings.idle_breathing);
  optBlink.checked = Boolean(settings.idle_blink);
  optSway.checked = Boolean(settings.idle_sway);
  optArms.checked = Boolean(settings.relaxed_arms);
  setExpression(settings.default_expression || 'neutral', false);
}

function applyAllSettings(reframe = false) {
  applyBackground();
  renderer.toneMappingExposure = settings.exposure;
  if (reframe) applyCameraFraming();
}

function scheduleSave(patchObj) {
  Object.assign(settings, patchObj);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await fetch('./settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
      });
    } catch (err) {
      console.warn('[hermes-avatar] settings save failed:', err);
    }
  }, 180);
}

function setExpression(name, persist = true) {
  targetExpr = name;
  for (const b of exprButtons.querySelectorAll('button[data-expr]')) {
    b.classList.toggle('active', b.dataset.expr === name);
  }
  if (persist) scheduleSave({ default_expression: name });
}

function resize() {
  const w = Math.max(1, stage.clientWidth);
  const h = Math.max(1, stage.clientHeight);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(stage);
resize();

function frameAvatar(vrm) {
  const head = vrm.humanoid?.getNormalizedBoneNode('head');
  const chest = vrm.humanoid?.getNormalizedBoneNode('upperChest') || vrm.humanoid?.getNormalizedBoneNode('chest');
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

function applyRelaxedPose(vrm, t) {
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

  const breath = settings.idle_breathing ? Math.sin(t * 1.7) : 0;
  const sway = settings.idle_sway ? Math.sin(t * 0.65) : 0;

  if (lUpper) {
    lUpper.rotation.z = settings.relaxed_arms ? -1.18 + breath * 0.015 : 0;
    lUpper.rotation.x = settings.relaxed_arms ? 0.06 : 0;
  }
  if (rUpper) {
    rUpper.rotation.z = settings.relaxed_arms ? 1.18 - breath * 0.015 : 0;
    rUpper.rotation.x = settings.relaxed_arms ? 0.06 : 0;
  }
  if (lLower) lLower.rotation.y = settings.relaxed_arms ? 0.18 : 0;
  if (rLower) rLower.rotation.y = settings.relaxed_arms ? -0.18 : 0;

  if (spine) spine.rotation.x = breath * 0.014;
  if (chest) chest.rotation.x = breath * 0.018;
  if (neck) {
    neck.rotation.y = sway * 0.045;
    neck.rotation.z = settings.idle_sway ? Math.sin(t * 0.45) * 0.02 : 0;
  }
  if (head) {
    head.rotation.x = settings.idle_sway ? Math.sin(t * 0.9) * 0.018 : 0;
  }
}

function updateExpressions(vrm, dt) {
  const em = vrm.expressionManager;
  if (!em) return;

  // Smooth blend toward target emotion
  const speed = Math.min(1, dt * 8);
  for (const name of Object.keys(exprWeights)) {
    const goal = targetExpr === name ? 0.85 : 0;
    exprWeights[name] += (goal - exprWeights[name]) * speed;
    try {
      em.setValue(name, exprWeights[name]);
    } catch {
      // Model may not define every preset
    }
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

async function loadVrm(url, label) {
  setStatus('loading', `Loading ${label}...`);
  try {
    const gltf = await loader.loadAsync(url);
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
    applyRelaxedPose(vrm, 0);
    vrm.update(0);
    frameAvatar(vrm);

    const ver = vrm.meta?.metaVersion === '1' ? 'VRM 1.0' : 'VRM 0.x';
    const title = vrm.meta?.name || vrm.meta?.title || label;
    setStatus('', `${title} (${ver})`);
  } catch (err) {
    console.error('[hermes-avatar] VRM load error:', err);
    setStatus('error', `Load failed: ${err.message}`);
  }
}

async function refreshModels(preferName = '') {
  const res = await fetch('./models');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const models = data.models || [];
  modelSelect.replaceChildren();
  if (models.length === 0) {
    setStatus('error', 'No .vrm in assets/models');
    return null;
  }
  for (const m of models) {
    const opt = document.createElement('option');
    opt.value = m.url;
    opt.textContent = m.name;
    modelSelect.appendChild(opt);
  }
  const params = new URLSearchParams(window.location.search);
  const requested = preferName || params.get('model') || settings.default_model;
  const initial = models.find((m) => m.name === requested) || models[0];
  modelSelect.value = initial.url;
  return initial;
}

async function uploadAndLoadVrm(file) {
  if (!file || !file.name.toLowerCase().endsWith('.vrm')) return;
  setStatus('loading', `Uploading ${file.name}...`);
  try {
    const form = new FormData();
    form.append('file', file, file.name);
    const res = await fetch('./models/upload', { method: 'POST', body: form });
    if (!res.ok) throw new Error(`Upload HTTP ${res.status}`);
    const data = await res.json();
    const savedName = data.model?.name || file.name;
    settings.default_model = savedName;
    const chosen = await refreshModels(savedName);
    if (chosen) await loadVrm(chosen.url, chosen.name);
  } catch (err) {
    console.warn('[hermes-avatar] upload failed, using local blob:', err);
    const blobUrl = URL.createObjectURL(file);
    await loadVrm(blobUrl, file.name);
  }
}

async function initModels() {
  try {
    const sRes = await fetch('./settings');
    if (sRes.ok) {
      const sData = await sRes.json();
      if (sData.settings) Object.assign(settings, sData.settings);
    }
  } catch {
    // defaults
  }
  syncControlsFromSettings();
  applyAllSettings(false);
  try {
    const initial = await refreshModels();
    if (initial) await loadVrm(initial.url, initial.name);
  } catch (err) {
    console.error('[hermes-avatar] model list error:', err);
    setStatus('error', `API error: ${err.message}`);
  }
}

settingsToggle.addEventListener('click', () => {
  const open = settingsDrawer.classList.toggle('open');
  settingsToggle.classList.toggle('active', open);
});

resetBtn.addEventListener('click', async () => {
  try {
    const res = await fetch('./settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reset: true }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.settings) Object.assign(settings, data.settings);
      syncControlsFromSettings();
      applyAllSettings(true);
    }
  } catch (err) {
    console.warn('[hermes-avatar] reset failed:', err);
  }
});

uploadBtn.addEventListener('click', () => uploadInput.click());
uploadInput.addEventListener('change', () => {
  const file = uploadInput.files?.[0];
  if (file) uploadAndLoadVrm(file);
  uploadInput.value = '';
});

bgSelect.addEventListener('change', () => {
  bgColor.style.display = bgSelect.value === 'solid' ? 'inline-block' : 'none';
  scheduleSave({ background: bgSelect.value });
  applyBackground();
});
bgColor.addEventListener('input', () => {
  scheduleSave({ background_color: bgColor.value });
  applyBackground();
});
exposureRange.addEventListener('input', () => {
  const v = parseFloat(exposureRange.value);
  exposureVal.textContent = v.toFixed(2);
  scheduleSave({ exposure: v });
  renderer.toneMappingExposure = v;
});
zoomRange.addEventListener('input', () => {
  const v = parseFloat(zoomRange.value);
  zoomVal.textContent = v.toFixed(2);
  scheduleSave({ camera_distance: v });
  applyCameraFraming();
});
yOffsetRange.addEventListener('input', () => {
  const v = parseFloat(yOffsetRange.value);
  yOffsetVal.textContent = v.toFixed(2);
  scheduleSave({ camera_y_offset: v });
  applyCameraFraming();
});
optBreath.addEventListener('change', () => scheduleSave({ idle_breathing: optBreath.checked }));
optBlink.addEventListener('change', () => scheduleSave({ idle_blink: optBlink.checked }));
optSway.addEventListener('change', () => scheduleSave({ idle_sway: optSway.checked }));
optArms.addEventListener('change', () => scheduleSave({ relaxed_arms: optArms.checked }));

modelSelect.addEventListener('change', () => {
  const opt = modelSelect.selectedOptions[0];
  if (!opt) return;
  scheduleSave({ default_model: opt.textContent });
  loadVrm(opt.value, opt.textContent);
});

exprButtons.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-expr]');
  if (btn) setExpression(btn.dataset.expr, true);
});

// Drag-and-drop local .vrm support (persists to assets/models)
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropOverlay.classList.add('visible');
});
window.addEventListener('dragleave', (e) => {
  if (e.relatedTarget === null) dropOverlay.classList.remove('visible');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dropOverlay.classList.remove('visible');
  const file = e.dataTransfer?.files?.[0];
  if (file) uploadAndLoadVrm(file);
});

// Render loop
const clock = new THREE.Clock();
let elapsed = 0;
let frames = 0;
let fpsAccum = 0;

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.1);
  elapsed += dt;

  if (currentVrm) {
    applyRelaxedPose(currentVrm, elapsed);
    updateExpressions(currentVrm, dt);
    currentVrm.update(dt);
  }

  controls.update();
  renderer.render(scene, camera);

  frames += 1;
  fpsAccum += dt;
  if (fpsAccum >= 0.5) {
    fpsText.textContent = `${Math.round(frames / fpsAccum)} fps`;
    frames = 0;
    fpsAccum = 0;
  }
}

animate();
initModels();

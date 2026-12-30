import { useEffect, useRef, useState } from 'react';
import {
  host,
  atom,
  useValue,
  PANES_AREA,
  ROUTES_AREA,
  SIDEBAR_NAV_AREA,
  STATUSBAR_AREAS,
  PALETTE_AREA,
} from '@hermes/plugin-sdk';
import {
  DEFAULT_SETTINGS,
  EXPRESSIONS,
  backgroundCss,
  createVrmEngine,
  isTurkishVoice,
} from './vrm-engine.js';
import { createTtsPlayer } from './tts-player.js';
import { createTalkBridge, IDLE_TALK_STATE } from './talk-bridge.js';
import {
  EMOTION_MODELS,
  classifyEmotion,
  summarizeAndClassify,
  needsSpeechSummary,
  extractFirstSentences,
  parseInlineMoodTag,
} from './emotion-engine.js';
import { AvatarSettingsPage } from './avatar-settings-page.jsx';

const ID = 'hermes-avatar';
const EDGE_VOICES = [
  'edge:tr-Emel', 'edge:tr-Ahmet',
  'edge:AvaMultilingual', 'edge:EmmaMultilingual',
  'edge:AndrewMultilingual', 'edge:BrianMultilingual',
];
const POCKET_VOICES = [
  'azelma-tr',
  'azelma', 'fantine', 'eve', 'anna', 'jane', 'mary', 'vera', 'eponine',
  'alba', 'cosette', 'marius', 'george', 'charles', 'jean', 'javert', 'michael', 'paul',
];

const $agentState = atom('idle'); // idle | thinking | working | speaking
const $isSleeping = atom(false);
const $animations = atom([]);
const $activeAnimation = atom('');
const $modelCatalog = atom([]);
const $customVoices = atom([]);
const $activeTool = atom('');
const $settingsOpen = atom(false);
const $resetCamSeq = atom(0);
const $exprOverride = atom('neutral');
const $speakTick = atom(0);
const $ttsMuted = atom(false);
const $ttsPlaying = atom(false);
const $lastMood = atom(null);
const $settings = atom({ ...DEFAULT_SETTINGS });
const $models = atom([]);
const $selectedModel = atom('');
const $modelInspect = atom({ model: '', materials: [], meshes: [] });
const $ttsReady = atom(false);
const $ttsVoices = atom([...EDGE_VOICES, ...POCKET_VOICES]);
const $backendOffline = atom(false);
const $talkState = atom({ ...IDLE_TALK_STATE });

let pluginCtx = null;
let disposePane = null;
let activeTtsPlayer = null;
let activeEngine = null;
let activeTalkBridge = null;
let activeSettings = { ...DEFAULT_SETTINGS };
let activeSaveTimer = null;
let pendingServerPatch = {};
let serverSettingsSynced = false;
let localSettingsDirty = false;
const LOCAL_DISPLAY_KEYS = [
  'display_mode',
  'last_visible_mode',
  'overlay_x',
  'overlay_bottom',
  'overlay_width',
  'overlay_height',
];

function syncPaneRegistration(mode, { reveal = false } = {}) {
  if (!pluginCtx) return;
  const wantPane = (mode || 'pane') === 'pane';
  if (wantPane) {
    if (!disposePane) {
      disposePane = pluginCtx.register({
        id: 'pane',
        area: PANES_AREA,
        title: 'Avatar',
        data: {
          placement: 'right',
          dock: { pane: 'workspace', pos: 'right' },
          width: '360px',
        },
        render: () => <AvatarPane mode="pane" />,
      });
      host.undismissPane?.(`${ID}:pane`);
    }
    if (reveal) {
      if (typeof host.revealPane === 'function') host.revealPane(`${ID}:pane`);
      else host.undismissPane?.(`${ID}:pane`);
    }
  } else if (disposePane) {
    disposePane();
    disposePane = null;
  }
}

function setDisplayMode(nextMode) {
  const valid = nextMode === 'floating' || nextMode === 'hidden' ? nextMode : 'pane';
  const patch = { display_mode: valid };
  if (valid !== 'hidden') patch.last_visible_mode = valid;
  patchSharedSettings(patch);
  if (valid === 'pane') syncPaneRegistration('pane', { reveal: true });
}

function toggleAvatarVisible() {
  const cur = $settings.get();
  if ((cur.display_mode || 'pane') === 'hidden') {
    const restore = cur.last_visible_mode === 'floating' ? 'floating' : 'pane';
    setDisplayMode(restore);
  } else {
    setDisplayMode('hidden');
  }
}

function toggleTransparentOverlay() {
  const cur = $settings.get();
  setDisplayMode((cur.display_mode || 'pane') === 'floating' ? 'pane' : 'floating');
}

function resetOverlayGeometry() {
  patchSharedSettings({
    overlay_x: 16,
    overlay_bottom: 28,
    overlay_width: 260,
    overlay_height: 340,
  });
}
let activeHandlers = {
  selectModel: null,
  uploadVrm: null,
  resetSettings: null,
};
let hadMessageDeltas = false;
let replyTextBuf = '';
let earlyClassified = false;
let classifyGen = 0;

function persistSharedSettings(next, reframe = false, serverPatch = next) {
  localSettingsDirty = true;
  $settings.set(next);
  activeSettings = next;
  activeEngine?.setSettings(next, reframe);
  syncPaneRegistration(next.display_mode || 'pane');
  try {
    pluginCtx?.storage?.set('settings', next);
  } catch {
    // ignore
  }
  Object.assign(pendingServerPatch, serverPatch);
  clearTimeout(activeSaveTimer);
  activeSaveTimer = setTimeout(() => {
    const body = pendingServerPatch;
    pendingServerPatch = {};
    pluginCtx
      ?.rest('/settings', { method: 'POST', body, timeoutMs: 8000 })
      .catch(() => {});
  }, 200);
}

function patchSharedSettings(partial, reframe = false) {
  persistSharedSettings({ ...$settings.get(), ...partial }, reframe, partial);
}

function applyEmotionResult(res) {
  if (!res) return;
  $lastMood.set(res);
  if (activeSettings.emotion_enabled && res.emotion && res.emotion !== 'neutral') {
    const strength = Math.max(0.2, Math.min(1.0, Number(activeSettings.emotion_intensity ?? 0.85)));
    const durMs = Math.round(Math.max(1.5, Math.min(15, Number(activeSettings.emotion_duration_s ?? 5.5))) * 1000);
    activeEngine?.triggerReaction(res.emotion, {
      intensity: Math.min(1.0, res.intensity * strength),
      durationMs: durMs,
    });
  }
}

async function runAutoEmotion(text) {
  if (!activeSettings.emotion_enabled) return;
  const snippet = String(text || '').trim();
  if (snippet.length < 4) return;
  const myGen = classifyGen;
  try {
    const res = await classifyEmotion({
      text: snippet,
      model: activeSettings.emotion_model || 'qwen3.5:4b',
      restFn: pluginCtx ? (p, o) => pluginCtx.rest(p, o) : null,
    });
    if (!res || myGen !== classifyGen) return;
    applyEmotionResult(res);
  } catch {
    // Keep chat & avatar responsive if Ollama is offline
  }
}

async function speakReplySmart(fullText) {
  const snippet = String(fullText || '').trim();
  if (snippet.length < 2) return;
  const talkActive = Boolean($talkState.get()?.active);
  const autoTtsOn = Boolean(!talkActive && activeSettings.tts_enabled && activeSettings.tts_auto_speak && !$ttsMuted.get());
  const mode = activeSettings.tts_speech_mode || 'smart';
  const myGen = classifyGen;

  if (mode === 'first') {
    if (autoTtsOn) {
      const shortText = extractFirstSentences(snippet, 2);
      if (shortText) activeTtsPlayer?.speakText(shortText);
    }
    runAutoEmotion(snippet);
    return;
  }

  if (mode === 'smart') {
    if (!needsSpeechSummary(snippet)) {
      if (autoTtsOn) activeTtsPlayer?.speakText(snippet);
      runAutoEmotion(snippet);
      return;
    }
    try {
      const res = await summarizeAndClassify({
        text: snippet,
        model: activeSettings.emotion_model || 'qwen3.5:4b',
        restFn: pluginCtx ? (p, o) => pluginCtx.rest(p, o) : null,
      });
      if (myGen !== classifyGen) return;
      if (res) {
        applyEmotionResult(res);
        if (autoTtsOn && res.speech) {
          activeTtsPlayer?.speakText(res.speech);
        }
        return;
      }
    } catch {
      // Fall back to first 2 clean sentences if Ollama is offline
    }
    if (autoTtsOn) {
      const fallback = extractFirstSentences(snippet, 2);
      if (fallback) activeTtsPlayer?.speakText(fallback);
    }
    return;
  }
}

function extractPayloadText(payload) {
  if (!payload) return '';
  if (typeof payload === 'string') return payload;
  return String(
    payload.delta ?? payload.text ?? payload.content ?? payload.chunk ?? ''
  );
}

async function synthesizeSpeech(text, voice) {
  const isEdge = typeof voice === 'string' && voice.startsWith('edge:');
  if (pluginCtx?.rest) {
    try {
      const res = await pluginCtx.rest('/tts/speak', {
        method: 'POST',
        body: { text, voice },
        timeoutMs: 45000,
      });
      if (res?.audio_b64) return res;
    } catch (err) {
      // The local fallback below only knows the English voices
      if (isEdge || isTurkishVoice(voice || '')) throw err;
      // Gateway may not have restarted yet; fall back to local pocket-tts server
    }
  }
  if (isEdge) {
    throw new Error('Edge TTS requires the Hermes plugin backend');
  }
  const fd = new FormData();
  fd.append('text', text);
  if (voice) fd.append('voice_url', voice);
  const resp = await fetch('http://127.0.0.1:8766/tts', {
    method: 'POST',
    body: fd,
  });
  if (!resp.ok) throw new Error(`Pocket TTS HTTP ${resp.status}`);
  return { arrayBuffer: await resp.arrayBuffer() };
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

function useEffectiveState() {
  const rawState = useValue($agentState);
  const activeTool = useValue($activeTool);
  const talk = useValue($talkState);
  const busy = useValue(host.state.busy);
  const awaiting = useValue(host.state.awaitingResponse);

  useEffect(() => {
    if (!busy && !awaiting && rawState !== 'idle') {
      $agentState.set('idle');
      $activeTool.set('');
    }
  }, [busy, awaiting, rawState]);

  let state = rawState;
  if (talk.active) {
    if (talk.speaking) state = 'speaking';
    else if (rawState === 'working') state = 'working';
    else if (talk.phase === 'thinking' || talk.phase === 'transcribing' || awaiting || busy) state = 'thinking';
    else if (talk.phase === 'listening') state = 'listening';
    else state = 'idle';
  } else if (state === 'idle' && (awaiting || busy)) {
    state = 'thinking';
  }
  return { state, activeTool, talk };
}

const STATE_META = {
  idle: { label: 'Idle', color: '#4ade80' },
  listening: { label: 'Listening', color: '#34d399' },
  sleeping: { label: 'Sleeping', color: '#818cf8' },
  thinking: { label: 'Thinking', color: '#60a5fa' },
  working: { label: 'Working', color: '#facc15' },
  speaking: { label: 'Speaking', color: '#c084fc' },
};

function clampOverlayRect(rect) {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const width = Math.max(140, Math.min(Math.min(720, vw - 24), Number(rect.width) || 260));
  const height = Math.max(160, Math.min(Math.min(880, vh - 56), Number(rect.height) || 340));
  const x = Math.max(0, Math.min(Math.max(0, vw - 64), Number(rect.x) ?? 16));
  const bottom = Math.max(0, Math.min(Math.max(0, vh - 72), Number(rect.bottom) ?? 28));
  return { x: Math.round(x), bottom: Math.round(bottom), width: Math.round(width), height: Math.round(height) };
}

function FloatingAvatarOverlay() {
  const settings = useValue($settings);
  const ttsMuted = useValue($ttsMuted);
  const ttsPlaying = useValue($ttsPlaying);
  const { state, talk } = useEffectiveState();
  const meta = STATE_META[state] || STATE_META.idle;

  const [hovered, setHovered] = useState(false);
  const [orbitUnlocked, setOrbitUnlocked] = useState(false);
  const [interacting, setInteracting] = useState(null); // null | 'drag' | 'resize'
  const [liveRect, setLiveRect] = useState(() =>
    clampOverlayRect({
      x: settings.overlay_x,
      bottom: settings.overlay_bottom,
      width: settings.overlay_width,
      height: settings.overlay_height,
    })
  );

  const overlayRef = useRef(null);
  const gestureRef = useRef(null);
  const liveRectRef = useRef(liveRect);
  liveRectRef.current = liveRect;

  useEffect(() => {
    const onWinPointerDown = (e) => {
      const el = overlayRef.current;
      if (!el || !(e.target instanceof Node) || !el.contains(e.target)) return;
      if (e.target instanceof Element && e.target.closest('input, select, textarea')) return;
      // Prevent SortableStatusChip's dnd-kit PointerSensor from starting a chip drag
      // when dragging/clicking the fixed overlay (dnd-kit ignores defaultPrevented).
      e.preventDefault();
    };
    window.addEventListener('pointerdown', onWinPointerDown, true);
    return () => window.removeEventListener('pointerdown', onWinPointerDown, true);
  }, []);

  useEffect(() => {
    if (gestureRef.current) return;
    setLiveRect(
      clampOverlayRect({
        x: settings.overlay_x,
        bottom: settings.overlay_bottom,
        width: settings.overlay_width,
        height: settings.overlay_height,
      })
    );
  }, [settings.overlay_x, settings.overlay_bottom, settings.overlay_width, settings.overlay_height]);

  useEffect(() => {
    const onWinResize = () => setLiveRect((cur) => clampOverlayRect(cur));
    window.addEventListener('resize', onWinResize);
    return () => window.removeEventListener('resize', onWinResize);
  }, []);

  function startMove(e) {
    if (e.button !== 0) return;
    if (e.target.closest('[data-avatar-no-drag]')) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    gestureRef.current = {
      kind: 'drag',
      startX: e.clientX,
      startY: e.clientY,
      origin: { ...liveRectRef.current },
    };
    setInteracting('drag');
  }

  function startResize(corner, e) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    gestureRef.current = {
      kind: 'resize',
      corner,
      startX: e.clientX,
      startY: e.clientY,
      origin: { ...liveRectRef.current },
    };
    setInteracting('resize');
  }

  function onPointerMove(e) {
    const g = gestureRef.current;
    if (!g) return;
    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    if (g.kind === 'drag') {
      setLiveRect(
        clampOverlayRect({
          ...g.origin,
          x: g.origin.x + dx,
          bottom: g.origin.bottom - dy,
        })
      );
    } else if (g.kind === 'resize') {
      if (g.corner === 'tr') {
        setLiveRect(
          clampOverlayRect({
            ...g.origin,
            width: g.origin.width + dx,
            height: g.origin.height - dy,
          })
        );
      } else if (g.corner === 'br') {
        const nextH = Math.max(160, Math.min(880, g.origin.height + dy));
        const appliedDy = nextH - g.origin.height;
        setLiveRect(
          clampOverlayRect({
            ...g.origin,
            width: g.origin.width + dx,
            height: nextH,
            bottom: g.origin.bottom - appliedDy,
          })
        );
      }
    }
  }

  function endGesture(e) {
    if (!gestureRef.current) return;
    gestureRef.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    setInteracting(null);
    const r = liveRectRef.current;
    patchSharedSettings({
      overlay_x: r.x,
      overlay_bottom: r.bottom,
      overlay_width: r.width,
      overlay_height: r.height,
    });
  }

  const showChrome = hovered || Boolean(interacting);

  return (
    <div
      ref={overlayRef}
      data-hermes-avatar-overlay="floating"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onPointerDown={!orbitUnlocked ? startMove : undefined}
      onPointerMove={onPointerMove}
      onPointerUp={endGesture}
      onPointerCancel={endGesture}
      style={{
        position: 'fixed',
        left: liveRect.x,
        bottom: liveRect.bottom,
        width: liveRect.width,
        height: liveRect.height,
        zIndex: 60,
        background: 'transparent',
        border: showChrome
          ? '1px dashed rgba(124, 156, 255, 0.5)'
          : '1px solid transparent',
        borderRadius: 12,
        pointerEvents: 'auto',
        userSelect: 'none',
        touchAction: 'none',
        cursor: interacting === 'drag' ? 'grabbing' : !orbitUnlocked ? 'grab' : 'default',
        transition: interacting ? 'none' : 'border-color 140ms ease',
      }}
    >
      <AvatarPane mode="floating" orbitUnlocked={orbitUnlocked} />

      {/* Hover-only floating mini-bar */}
      <div
        onPointerDown={orbitUnlocked ? startMove : undefined}
        style={{
          position: 'absolute',
          top: 6,
          left: '50%',
          transform: 'translateX(-50%)',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 3,
          padding: '3px 6px',
          borderRadius: 999,
          background: 'rgba(17, 19, 24, 0.86)',
          border: '1px solid rgba(255,255,255,0.14)',
          backdropFilter: 'blur(10px)',
          boxShadow: '0 4px 16px rgba(0,0,0,0.35)',
          opacity: showChrome ? 1 : 0,
          pointerEvents: showChrome ? 'auto' : 'none',
          transition: 'opacity 140ms ease',
          cursor: 'grab',
          zIndex: 5,
        }}
      >
        <span
          title={`Avatar: ${meta.label} (drag to move)`}
          style={{
            width: 7,
            height: 7,
            borderRadius: '50%',
            background: meta.color,
            marginRight: 2,
            flexShrink: 0,
          }}
        />
        <button
          type="button"
          data-avatar-no-drag="1"
          title={orbitUnlocked ? 'Camera Orbit ON (click to drag/move avatar)' : 'Move Mode (click to unlock 3D camera orbit)'}
          onClick={() => setOrbitUnlocked((v) => !v)}
          style={{
            ...overlayIconBtnStyle,
            background: orbitUnlocked ? 'rgba(124,156,255,0.28)' : 'transparent',
            color: orbitUnlocked ? '#c7d2fe' : '#d1d5db',
          }}
        >
          {orbitUnlocked ? '🎥' : '✋'}
        </button>
        {talk.active ? (
          <>
            <button
              type="button"
              data-avatar-no-drag="1"
              title={talk.muted ? 'Unmute mic (Talk to Hermes)' : 'Mute mic (Talk to Hermes)'}
              onClick={() => activeTalkBridge?.toggleMute()}
              style={{
                ...overlayIconBtnStyle,
                background: talk.muted ? 'rgba(248,113,113,0.24)' : 'rgba(52,211,153,0.24)',
                color: talk.muted ? '#fca5a5' : '#6ee7b7',
              }}
            >
              {talk.muted ? '🎙✕' : '🎙'}
            </button>
            <button
              type="button"
              data-avatar-no-drag="1"
              title="End Talk to Hermes"
              onClick={() => activeTalkBridge?.endTalk()}
              style={{
                ...overlayIconBtnStyle,
                background: 'rgba(248,113,113,0.22)',
                color: '#fca5a5',
              }}
            >
              ■
            </button>
          </>
        ) : talk.canStart ? (
          <button
            type="button"
            data-avatar-no-drag="1"
            title="Talk to Hermes (Voice Conversation)"
            onClick={() => activeTalkBridge?.startTalk()}
            style={{
              ...overlayIconBtnStyle,
              color: '#6ee7b7',
            }}
          >
            🎙
          </button>
        ) : null}
        {!talk.active && ttsPlaying && (
          <button
            type="button"
            data-avatar-no-drag="1"
            title="Stop speaking"
            onClick={() => activeTtsPlayer?.stop()}
            style={{ ...overlayIconBtnStyle, color: '#fca5a5' }}
          >
            ■
          </button>
        )}
        {!talk.active && (
          <button
            type="button"
            data-avatar-no-drag="1"
            title={ttsMuted ? 'Unmute voice' : 'Mute voice'}
            onClick={() => $ttsMuted.set(!ttsMuted)}
            style={{ ...overlayIconBtnStyle, color: ttsMuted ? '#fca5a5' : '#e6e9f2' }}
          >
            {ttsMuted ? '🔇' : '🔊'}
          </button>
        )}
        <button
          type="button"
          data-avatar-no-drag="1"
          title="Dock to side pane"
          onClick={() => setDisplayMode('pane')}
          style={overlayIconBtnStyle}
        >
          ◫
        </button>
        <button
          type="button"
          data-avatar-no-drag="1"
          title="Avatar Settings"
          onClick={() => host.navigate('/avatar')}
          style={overlayIconBtnStyle}
        >
          ⚙
        </button>
        <button
          type="button"
          data-avatar-no-drag="1"
          title="Hide Avatar"
          onClick={() => setDisplayMode('hidden')}
          style={overlayIconBtnStyle}
        >
          ✕
        </button>
      </div>

      {/* Active Talk to Hermes live pill at bottom of floating avatar */}
      {talk.active && (
        <div
          data-avatar-no-drag="1"
          style={{
            position: 'absolute',
            bottom: 8,
            left: '50%',
            transform: 'translateX(-50%)',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '3px 9px',
            borderRadius: 999,
            background: 'rgba(17, 19, 24, 0.84)',
            border: talk.speaking
              ? '1px solid rgba(192, 132, 252, 0.55)'
              : talk.muted
                ? '1px solid rgba(248, 113, 113, 0.5)'
                : '1px solid rgba(52, 211, 153, 0.5)',
            backdropFilter: 'blur(10px)',
            boxShadow: talk.speaking
              ? '0 0 12px rgba(192, 132, 252, 0.35)'
              : `0 0 ${Math.round(6 + talk.micLevel * 14)}px rgba(52, 211, 153, ${0.15 + talk.micLevel * 0.45})`,
            fontSize: 10,
            fontWeight: 600,
            color: '#e6e9f2',
            whiteSpace: 'nowrap',
            zIndex: 5,
          }}
        >
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: talk.muted ? '#f87171' : meta.color,
              flexShrink: 0,
            }}
          />
          <span>{talk.muted ? 'Mic muted' : meta.label}</span>
          <button
            type="button"
            data-avatar-no-drag="1"
            title={talk.muted ? 'Unmute mic' : 'Mute mic'}
            onClick={() => activeTalkBridge?.toggleMute()}
            style={{ ...overlayIconBtnStyle, padding: '1px 3px', fontSize: 10 }}
          >
            {talk.muted ? '🔇' : '🎙'}
          </button>
          <button
            type="button"
            data-avatar-no-drag="1"
            title="End Talk to Hermes"
            onClick={() => activeTalkBridge?.endTalk()}
            style={{ ...overlayIconBtnStyle, padding: '1px 4px', fontSize: 10, color: '#fca5a5' }}
          >
            ✕
          </button>
        </div>
      )}

      {/* Resize handles: top-right (primary for bottom-left corner) & bottom-right */}
      <div
        data-avatar-no-drag="1"
        title="Drag to resize avatar"
        onPointerDown={(e) => startResize('tr', e)}
        onPointerMove={onPointerMove}
        onPointerUp={endGesture}
        onPointerCancel={endGesture}
        style={{
          position: 'absolute',
          top: -2,
          right: -2,
          width: 18,
          height: 18,
          cursor: 'nesw-resize',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          opacity: showChrome ? 1 : 0,
          pointerEvents: showChrome ? 'auto' : 'none',
          transition: 'opacity 140ms ease',
          zIndex: 6,
        }}
      >
        <span
          style={{
            width: 10,
            height: 10,
            borderTop: '2.5px solid rgba(165, 180, 252, 0.9)',
            borderRight: '2.5px solid rgba(165, 180, 252, 0.9)',
            borderTopRightRadius: 3,
          }}
        />
      </div>
      <div
        data-avatar-no-drag="1"
        title="Drag to resize avatar"
        onPointerDown={(e) => startResize('br', e)}
        onPointerMove={onPointerMove}
        onPointerUp={endGesture}
        onPointerCancel={endGesture}
        style={{
          position: 'absolute',
          bottom: -2,
          right: -2,
          width: 18,
          height: 18,
          cursor: 'nwse-resize',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          opacity: showChrome ? 1 : 0,
          pointerEvents: showChrome ? 'auto' : 'none',
          transition: 'opacity 140ms ease',
          zIndex: 6,
        }}
      >
        <span
          style={{
            width: 10,
            height: 10,
            borderBottom: '2.5px solid rgba(165, 180, 252, 0.9)',
            borderRight: '2.5px solid rgba(165, 180, 252, 0.9)',
            borderBottomRightRadius: 3,
          }}
        />
      </div>

      {interacting === 'resize' && (
        <div
          style={{
            position: 'absolute',
            bottom: 8,
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '2px 7px',
            borderRadius: 6,
            background: 'rgba(17, 19, 24, 0.88)',
            border: '1px solid rgba(255,255,255,0.14)',
            color: '#e6e9f2',
            fontSize: 10,
            fontVariantNumeric: 'tabular-nums',
            pointerEvents: 'none',
          }}
        >
          {liveRect.width} × {liveRect.height}
        </div>
      )}
    </div>
  );
}

const overlayIconBtnStyle = {
  background: 'transparent',
  color: '#e6e9f2',
  border: 'none',
  borderRadius: 5,
  padding: '2px 4px',
  fontSize: 11,
  lineHeight: 1,
  cursor: 'pointer',
};

function AvatarStatusChip() {
  const { state, activeTool, talk } = useEffectiveState();
  const settings = useValue($settings);
  const displayMode = settings.display_mode || 'pane';
  const isHidden = displayMode === 'hidden';
  const isFloating = displayMode === 'floating';
  const meta = STATE_META[state] || STATE_META.idle;
  const shortTool = activeTool ? activeTool.replace(/^mcp__[^_]+__/, '') : '';
  const text = isHidden
    ? 'Avatar: Off'
    : talk.active
      ? `Avatar: 🎙 ${talk.muted ? 'Muted' : meta.label}`
      : state === 'working' && shortTool
        ? `Avatar: ${shortTool}`
        : `Avatar: ${meta.label}`;

  return (
    <>
      <span style={{ display: 'inline-flex', alignItems: 'center', height: '100%' }}>
        <button
          type="button"
          onClick={() => toggleAvatarVisible()}
          title={isHidden ? 'Show Avatar' : 'Hide Avatar'}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '0 6px',
            height: '100%',
            background: 'transparent',
            border: 'none',
            color: 'inherit',
            font: 'inherit',
            cursor: 'pointer',
            opacity: isHidden ? 0.55 : 1,
          }}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: isHidden ? '#6b7280' : meta.color,
              boxShadow: isHidden ? 'none' : `0 0 6px ${meta.color}`,
            }}
          />
          <span>{text}</span>
        </button>
        <button
          type="button"
          onClick={() => toggleTransparentOverlay()}
          title={
            isFloating
              ? 'Switch Avatar to Docked Pane'
              : 'Switch Avatar to Transparent Overlay (bottom-left)'
          }
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            padding: '0 4px',
            height: '100%',
            background: 'transparent',
            border: 'none',
            color: isFloating ? '#a5b4fc' : 'inherit',
            font: 'inherit',
            cursor: 'pointer',
            opacity: isHidden ? 0.65 : 0.9,
          }}
        >
          {isFloating ? '◫' : '◳'}
        </button>
      </span>
      {isFloating && <FloatingAvatarOverlay />}
    </>
  );
}

function AvatarPane({ mode = 'pane', orbitUnlocked = true } = {}) {
  const isFloating = mode === 'floating';
  const stageRef = useRef(null);
  const canvasRef = useRef(null);
  const engineRef = useRef(null);
  const fileInputRef = useRef(null);
  const saveTimerRef = useRef(null);

  const { state: effectiveState, activeTool, talk } = useEffectiveState();
  const settingsOpen = useValue($settingsOpen);
  const resetCamSeq = useValue($resetCamSeq);
  const exprOverride = useValue($exprOverride);
  const speakTick = useValue($speakTick);
  const ttsMuted = useValue($ttsMuted);
  const ttsPlaying = useValue($ttsPlaying);
  const lastMood = useValue($lastMood);
  const ttsRef = useRef(null);

  const settings = useValue($settings);
  const models = useValue($models);
  const selectedModel = useValue($selectedModel);
  const backendOffline = useValue($backendOffline);
  const ttsReady = useValue($ttsReady);
  const ttsVoices = useValue($ttsVoices);
  const setSettingsState = (next) => {
    $settings.set(next);
    activeSettings = next;
  };
  const setModels = (v) => $models.set(v);
  const setSelectedModel = (v) => $selectedModel.set(v);
  const setBackendOffline = (v) => $backendOffline.set(v);
  const setTtsReady = (v) => $ttsReady.set(v);
  const setTtsVoices = (v) => $ttsVoices.set(v);

  const [status, setStatus] = useState({ kind: 'loading', text: 'Initializing...' });
  const [fps, setFps] = useState(0);
  const [dragging, setDragging] = useState(false);

  function persistSettings(next, reframe = false) {
    persistSharedSettings(next, reframe);
  }

  function patchSettings(partial, reframe = false) {
    patchSharedSettings(partial, reframe);
  }

  async function loadBackendModel(name) {
    if (!pluginCtx?.rest || !name) return;
    setStatus({ kind: 'loading', text: `Loading ${name}...` });
    try {
      const res = await pluginCtx.rest(`/models/${encodeURIComponent(name)}/b64`, {
        timeoutMs: 30000,
      });
      if (!res?.data_b64) throw new Error('Empty model payload');
      const buf = base64ToArrayBuffer(res.data_b64);
      await engineRef.current?.loadArrayBuffer(buf, name);
    } catch (err) {
      setStatus({ kind: 'error', text: `Load failed: ${err?.message || err}` });
    }
  }

  async function refreshModels(preferName = '') {
    if (!pluginCtx?.rest) return null;
    const data = await pluginCtx.rest('/models', { timeoutMs: 10000 });
    const list = Array.isArray(data?.models) ? data.models : [];
    setModels(list);
    setBackendOffline(false);
    if (list.length === 0) {
      setStatus({ kind: 'error', text: 'No .vrm in assets/models (drop one here)' });
      return null;
    }
    const chosen =
      list.find((m) => m.name === (preferName || settings.default_model)) || list[0];
    setSelectedModel(chosen.name);
    return chosen;
  }

  async function handleVrmFile(file) {
    if (!file || !file.name.toLowerCase().endsWith('.vrm')) return;
    setStatus({ kind: 'loading', text: `Loading ${file.name}...` });
    try {
      const buf = await file.arrayBuffer();
      await engineRef.current?.loadArrayBuffer(buf.slice(0), file.name);
      // Best-effort persist to plugin backend
      if (pluginCtx?.rest) {
        try {
          const res = await pluginCtx.rest('/models/upload', {
            method: 'POST',
            upload: {
              filename: file.name,
              contentType: 'model/gltf-binary',
              bytes: new Uint8Array(buf),
            },
            timeoutMs: 60000,
          });
          const savedName = res?.model?.name || file.name;
          patchSettings({ default_model: savedName });
          await refreshModels(savedName);
        } catch {
          // Local render already succeeded; backend may be offline
        }
      }
    } catch (err) {
      setStatus({ kind: 'error', text: `Load failed: ${err?.message || err}` });
    }
  }

  // Mount Three.js + VRM engine
  useEffect(() => {
    if (!canvasRef.current || !stageRef.current) return undefined;
    const engine = createVrmEngine({
      canvas: canvasRef.current,
      container: stageRef.current,
      onStatus: (kind, text) => setStatus({ kind, text }),
      onFps: (val) => setFps(val),
      onInspect: (info) => $modelInspect.set(info || { model: '', materials: [], meshes: [] }),
      onSleepChange: (val) => $isSleeping.set(Boolean(val)),
      onAnimationChange: (name) => $activeAnimation.set(name || ''),
    });
    engine.setSettings(settings, false);
    engine.setAudioState({ muted: $ttsMuted.get(), volume: settings.tts_volume ?? 0.9 });
    engineRef.current = engine;
    activeEngine = engine;
    activeHandlers.selectModel = (name) => {
      setSelectedModel(name);
      patchSharedSettings({ default_model: name });
      loadBackendModel(name);
    };
    activeHandlers.uploadVrm = (file) => handleVrmFile(file);
    activeHandlers.resetSettings = () => {
      const fresh = { ...DEFAULT_SETTINGS, default_model: $selectedModel.get() };
      persistSharedSettings(fresh, true);
      $exprOverride.set('neutral');
      pluginCtx?.rest('/settings', { method: 'POST', body: { reset: true } }).catch(() => {});
    };

    const tts = createTtsPlayer({
      synthesize: synthesizeSpeech,
      onLipSync: (levels) => engine.setLipSync(levels),
      onPlayingChange: (isPlaying) => {
        $ttsPlaying.set(isPlaying);
      },
      onError: () => {
        // Keep avatar responsive even if TTS server is offline
      },
    });
    tts.setEnabled(Boolean(settings.tts_enabled && settings.tts_auto_speak));
    tts.setMuted($ttsMuted.get());
    tts.setVolume(settings.tts_volume ?? 0.9);
    tts.setSpeed(settings.tts_speed ?? 1.0);
    tts.setPitch(settings.tts_pitch ?? 0.0);
    tts.setVoice(settings.tts_voice || 'azelma');
    tts.setStripCode(settings.tts_strip_code ?? true);
    ttsRef.current = tts;
    activeTtsPlayer = tts;

    let cancelled = false;
    let lastServerExpr = null;
    let syncTimer = null;

    // Check Pocket TTS health (via plugin backend or direct localhost)
    (async () => {
      try {
        if (pluginCtx?.rest) {
          const st = await pluginCtx.rest('/tts/status', { timeoutMs: 4000 });
          if (!cancelled && st) {
            setTtsReady(Boolean(st.ready));
            if (Array.isArray(st.voices) && st.voices.length) setTtsVoices(st.voices);
            if (st.ready) return;
          }
        }
      } catch {
        // ignore
      }
      try {
        const resp = await fetch('http://127.0.0.1:8766/health');
        if (!cancelled && resp.ok) setTtsReady(true);
      } catch {
        // ignore
      }
    })();
    (async () => {
      let merged = { ...$settings.get() };
      const pullServerSettings = async () => {
        const sData = await pluginCtx.rest('/settings', { timeoutMs: 8000 });
        if (cancelled || localSettingsDirty || !sData?.settings) return false;
        serverSettingsSynced = true;
        const cur = $settings.get();
        const cached = pluginCtx?.storage?.get('settings', null);
        merged = { ...DEFAULT_SETTINGS, ...sData.settings };
        for (const k of LOCAL_DISPLAY_KEYS) {
          if (cached && cached[k] !== undefined) {
            merged[k] = cur[k];
          } else if (sData.settings[k] === undefined && cur[k] !== undefined) {
            merged[k] = cur[k];
          }
        }
        lastServerExpr = merged.default_expression || 'neutral';
        setSettingsState(merged);
        try { pluginCtx?.storage?.set('settings', merged); } catch { /* ignore */ }
        engine.setSettings(merged, false);
        tts.setVolume(merged.tts_volume ?? 0.9);
        tts.setSpeed(merged.tts_speed ?? 1.0);
        tts.setPitch(merged.tts_pitch ?? 0.0);
        tts.setVoice(merged.tts_voice || 'azelma');
        $exprOverride.set(lastServerExpr);
        syncPaneRegistration(merged.display_mode || 'pane');
        return true;
      };
      if (pluginCtx?.rest) {
        if (!serverSettingsSynced && !localSettingsDirty) {
          try {
            await pullServerSettings();
          } catch {
            // Gateway may still be booting; retry once after 4s.
            setTimeout(() => {
              if (!cancelled && !localSettingsDirty && !serverSettingsSynced) {
                pullServerSettings().catch(() => {});
              }
            }, 4000);
          }
        } else {
          engine.setSettings(merged, false);
        }
        try {
          const data = await pluginCtx.rest('/models', { timeoutMs: 10000 });
          if (cancelled) return;
          const list = Array.isArray(data?.models) ? data.models : [];
          setModels(list);
          setBackendOffline(false);
          if (list.length > 0) {
            const chosen =
              list.find((m) => m.name === merged.default_model) || list[0];
            setSelectedModel(chosen.name);
            await loadBackendModel(chosen.name);
          } else {
            setStatus({ kind: 'error', text: 'Drop a .vrm file here' });
          }
        } catch {
          if (!cancelled) {
            setBackendOffline(true);
            setStatus({
              kind: 'error',
              text: 'Backend offline \u2014 drop any .vrm here',
            });
          }
        }
        // Fetch animations, model catalog, and custom voices
        pluginCtx.rest('/animations', { timeoutMs: 8000 })
          .then((d) => { if (!cancelled && Array.isArray(d?.animations)) $animations.set(d.animations); })
          .catch(() => {});
        pluginCtx.rest('/models/catalog', { timeoutMs: 8000 })
          .then((d) => { if (!cancelled && Array.isArray(d?.catalog)) $modelCatalog.set(d.catalog); })
          .catch(() => {});
        pluginCtx.rest('/voices/custom', { timeoutMs: 8000 })
          .then((d) => { if (!cancelled && Array.isArray(d?.voices)) $customVoices.set(d.voices); })
          .catch(() => {});

        const playBackendVrma = async (filename, loop = false) => {
          if (!filename || !pluginCtx?.rest) return;
          try {
            const res = await pluginCtx.rest(`/animations/${encodeURIComponent(filename)}/b64`, { timeoutMs: 20000 });
            if (!res?.data_b64) return;
            const bin = atob(res.data_b64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
            await engine.playVrmaBuffer(bytes.buffer, filename, { loop });
          } catch (err) {
            console.warn('[hermes-avatar] VRMA play failed:', err);
          }
        };
        activeHandlers.playVrma = playBackendVrma;

        // Poll transient agent reactions without modifying saved default_expression
        let lastReactionTs = 0;
        const pollReaction = async () => {
          if (cancelled || !pluginCtx?.rest) return;
          try {
            const r = await pluginCtx.rest('/assets/reaction.json', { timeoutMs: 3000 });
            if (!cancelled && r && typeof r.ts === 'number' && r.ts > lastReactionTs) {
              lastReactionTs = r.ts;
              if (Date.now() - r.ts < (r.duration_ms || 6000) + 15000) {
                if (r.action === 'sleep') {
                  engine.forceSleep();
                } else if (r.action === 'wake') {
                  engine.wake();
                } else if (r.action === 'headpat') {
                  engine.triggerHeadpat();
                } else if (r.action === 'poke') {
                  engine.triggerPoke();
                } else if (r.expression && r.expression !== 'neutral') {
                  engine.triggerReaction(r.expression, r.duration_ms || 6000, r.intensity ?? 0.95);
                }
                if (r.animation) {
                  const anim = String(r.animation).trim();
                  if (anim === 'stop') {
                    engine.stopAnimation();
                  } else if (anim.toLowerCase().endsWith('.vrma')) {
                    playBackendVrma(anim, Boolean(r.loop));
                  } else {
                    engine.playGesture(anim);
                  }
                }
              }
            }
          } catch {
            // no reaction file yet
          }
        };
        pollReaction();
        syncTimer = setInterval(pollReaction, 800);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(saveTimerRef.current);
      if (syncTimer) clearInterval(syncTimer);
      if (activeTtsPlayer === tts) activeTtsPlayer = null;
      tts.dispose();
      ttsRef.current = null;
      if (activeEngine === engine) activeEngine = null;
      $isSleeping.set(false);
      $activeAnimation.set('');
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // Sync TTS settings + mute + Talk-to-Hermes handoff into player
  useEffect(() => {
    activeSettings = settings;
    const tts = ttsRef.current;
    if (!tts) return;
    const autoOn = Boolean(settings.tts_enabled && settings.tts_auto_speak && !talk.active);
    tts.setEnabled(autoOn);
    tts.setMuted(ttsMuted);
    tts.setVolume(settings.tts_volume ?? 0.9);
    tts.setSpeed(settings.tts_speed ?? 1.0);
    tts.setPitch(settings.tts_pitch ?? 0.0);
    tts.setVoice(settings.tts_voice || 'azelma');
    tts.setStripCode(settings.tts_strip_code ?? true);
    tts.setLipConfig({
      gate: settings.tts_lip_gate ?? 0.095,
      smoothing: settings.tts_lip_smoothing ?? 0.45,
      maxStack: settings.tts_lip_max_stack ?? 0.55,
    });
    // When real TTS (or tapped Talk-to-Hermes audio) is active, drive lips from AnalyserNode
    const useFallback = talk.active ? !talk.hasAudioTap : (!autoOn || ttsMuted || !ttsReady);
    engineRef.current?.setMouthFallback(useFallback);
    engineRef.current?.setAudioState({ muted: ttsMuted, volume: settings.tts_volume ?? 0.9 });
  }, [
    settings.tts_enabled,
    settings.tts_auto_speak,
    settings.tts_volume,
    settings.tts_speed,
    settings.tts_pitch,
    settings.tts_voice,
    settings.tts_strip_code,
    settings.tts_lip_gate,
    settings.tts_lip_smoothing,
    settings.tts_lip_max_stack,
    settings.emotion_enabled,
    settings.emotion_model,
    settings.emotion_intensity,
    settings.emotion_duration_s,
    ttsMuted,
    ttsReady,
    talk.active,
    talk.hasAudioTap,
  ]);

  // Sync live Hermes agent state + Talk to Hermes + TTS playback state into engine
  useEffect(() => {
    const nextState = talk.active
      ? (talk.speaking ? 'speaking' : effectiveState)
      : (ttsPlaying ? 'speaking' : effectiveState);
    engineRef.current?.setAgentState(nextState);
    engineRef.current?.setListeningLevel(talk.active && talk.phase === 'listening' ? talk.micLevel : 0);
  }, [effectiveState, ttsPlaying, talk.active, talk.speaking, talk.phase, talk.micLevel]);

  useEffect(() => {
    if (speakTick > 0) engineRef.current?.pulseSpeak();
  }, [speakTick]);

  useEffect(() => {
    engineRef.current?.setExpression(exprOverride);
  }, [exprOverride]);

  useEffect(() => {
    if (resetCamSeq > 0) engineRef.current?.resetCamera();
  }, [resetCamSeq]);

  useEffect(() => {
    engineRef.current?.setOrbitEnabled(isFloating ? orbitUnlocked : true);
  }, [isFloating, orbitUnlocked]);

  const isSleeping = useValue($isSleeping);
  const displayState = effectiveState === 'idle' && isSleeping ? 'sleeping' : effectiveState;
  const stateMeta = STATE_META[displayState] || STATE_META.idle;
  const dotColor =
    status.kind === 'error'
      ? '#f87171'
      : status.kind === 'loading'
        ? '#facc15'
        : stateMeta.color;

  return (
    <div
      ref={stageRef}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const file = e.dataTransfer?.files?.[0];
        if (file) handleVrmFile(file);
      }}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        background: isFloating ? 'transparent' : backgroundCss(settings),
        color: '#e6e9f2',
        fontFamily: 'inherit',
        userSelect: 'none',
      }}
    >
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: '100%', display: 'block' }}
      />

      {/* Top HUD (docked pane only) */}
      {!isFloating && (
      <div
        style={{
          position: 'absolute',
          top: 8,
          left: 8,
          right: 8,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          pointerEvents: 'none',
        }}
      >
        <div
          style={{
            pointerEvents: 'auto',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 8px',
            borderRadius: 8,
            background: 'rgba(17, 19, 24, 0.78)',
            border: '1px solid rgba(255,255,255,0.1)',
            backdropFilter: 'blur(8px)',
            fontSize: 11,
            maxWidth: '62%',
            overflow: 'hidden',
          }}
          title={status.text}
        >
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: dotColor,
              flexShrink: 0,
            }}
          />
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {effectiveState === 'working' && activeTool
              ? `Working: ${activeTool.replace(/^mcp__[^_]+__/, '')}`
              : effectiveState !== 'idle'
                ? `${stateMeta.label} · ${status.text}`
                : status.text}
          </span>
        </div>

        <div style={{ pointerEvents: 'auto', display: 'flex', alignItems: 'center', gap: 4 }}>
          {models.length > 0 && (
            <select
              value={selectedModel}
              onChange={(e) => {
                const name = e.target.value;
                setSelectedModel(name);
                patchSettings({ default_model: name });
                loadBackendModel(name);
              }}
              style={{
                background: 'rgba(17, 19, 24, 0.82)',
                color: '#e6e9f2',
                border: '1px solid rgba(255,255,255,0.12)',
                borderRadius: 6,
                padding: '3px 6px',
                fontSize: 11,
                maxWidth: 115,
              }}
            >
              {models.map((m) => (
                <option key={m.name} value={m.name} style={{ background: '#151822' }}>
                  {m.name}
                </option>
              ))}
            </select>
          )}
          {talk.active ? (
            <>
              <button
                type="button"
                title={talk.muted ? 'Unmute mic (Talk to Hermes)' : 'Mute mic (Talk to Hermes)'}
                onClick={() => activeTalkBridge?.toggleMute()}
                style={{
                  background: talk.muted ? 'rgba(248, 113, 113, 0.22)' : 'rgba(52, 211, 153, 0.22)',
                  color: talk.muted ? '#fca5a5' : '#6ee7b7',
                  border: talk.muted
                    ? '1px solid rgba(248, 113, 113, 0.48)'
                    : '1px solid rgba(52, 211, 153, 0.48)',
                  borderRadius: 6,
                  padding: '3px 7px',
                  fontSize: 11,
                  cursor: 'pointer',
                }}
              >
                {talk.muted ? '🎙✕' : '🎙'}
              </button>
              <button
                type="button"
                title="End Talk to Hermes"
                onClick={() => activeTalkBridge?.endTalk()}
                style={{
                  background: 'rgba(248, 113, 113, 0.22)',
                  color: '#fca5a5',
                  border: '1px solid rgba(248, 113, 113, 0.5)',
                  borderRadius: 6,
                  padding: '3px 7px',
                  fontSize: 11,
                  cursor: 'pointer',
                }}
              >
                End
              </button>
            </>
          ) : talk.canStart ? (
            <button
              type="button"
              title="Talk to Hermes (Voice Conversation)"
              onClick={() => activeTalkBridge?.startTalk()}
              style={{
                background: 'rgba(52, 211, 153, 0.16)',
                color: '#6ee7b7',
                border: '1px solid rgba(52, 211, 153, 0.38)',
                borderRadius: 6,
                padding: '3px 7px',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              🎙 Talk
            </button>
          ) : null}
          {!talk.active && ttsPlaying && (
            <button
              type="button"
              title="Stop speaking"
              onClick={() => ttsRef.current?.stop()}
              style={{
                background: 'rgba(248, 113, 113, 0.22)',
                color: '#fca5a5',
                border: '1px solid rgba(248, 113, 113, 0.5)',
                borderRadius: 6,
                padding: '3px 7px',
                fontSize: 11,
                cursor: 'pointer',
              }}
            >
              ■
            </button>
          )}
          {!talk.active && (
            <button
              type="button"
              title={ttsMuted ? 'Unmute voice' : 'Mute voice'}
              onClick={() => $ttsMuted.set(!ttsMuted)}
              style={{
                background: ttsMuted
                  ? 'rgba(248, 113, 113, 0.2)'
                  : 'rgba(17, 19, 24, 0.82)',
                color: ttsMuted ? '#fca5a5' : '#e6e9f2',
                border: ttsMuted
                  ? '1px solid rgba(248, 113, 113, 0.45)'
                  : '1px solid rgba(255,255,255,0.12)',
                borderRadius: 6,
                padding: '3px 7px',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              {ttsMuted ? '🔇' : '🔊'}
            </button>
          )}
          <button
            type="button"
            title="Customize avatar"
            onClick={() => $settingsOpen.set(!settingsOpen)}
            style={{
              background: settingsOpen
                ? 'rgba(124, 156, 255, 0.25)'
                : 'rgba(17, 19, 24, 0.82)',
              color: '#e6e9f2',
              border: settingsOpen
                ? '1px solid #7c9cff'
                : '1px solid rgba(255,255,255,0.12)',
              borderRadius: 6,
              padding: '3px 7px',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            ⚙
          </button>
          <button
            type="button"
            title="Transparent floating mode (bottom-left corner)"
            onClick={() => setDisplayMode('floating')}
            style={{
              background: 'rgba(17, 19, 24, 0.82)',
              color: '#c7d2fe',
              border: '1px solid rgba(255,255,255,0.12)',
              borderRadius: 6,
              padding: '3px 7px',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            ◳
          </button>
          <button
            type="button"
            title="Hide Avatar"
            onClick={() => setDisplayMode('hidden')}
            style={{
              background: 'rgba(17, 19, 24, 0.82)',
              color: '#9ca3af',
              border: '1px solid rgba(255,255,255,0.12)',
              borderRadius: 6,
              padding: '3px 7px',
              fontSize: 11,
              cursor: 'pointer',
            }}
          >
            ✕
          </button>
        </div>
      </div>
      )}

      {/* Customize Drawer */}
      {!isFloating && settingsOpen && (
        <div
          style={{
            position: 'absolute',
            top: 42,
            right: 8,
            width: 240,
            maxHeight: 'calc(100% - 88px)',
            overflowY: 'auto',
            background: 'rgba(17, 19, 24, 0.94)',
            border: '1px solid rgba(255,255,255,0.12)',
            borderRadius: 10,
            padding: 10,
            backdropFilter: 'blur(12px)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            fontSize: 11,
            zIndex: 10,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong style={{ fontSize: 12 }}>Customize</strong>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                type="button"
                onClick={() => engineRef.current?.resetCamera()}
                style={miniBtnStyle}
              >
                Reframe
              </button>
              <button
                type="button"
                onClick={() => {
                  $exprOverride.set('neutral');
                  persistSettings({ ...DEFAULT_SETTINGS }, true);
                }}
                style={miniBtnStyle}
              >
                Reset
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ color: '#9ca3af' }}>Model (.vrm)</span>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              style={miniBtnStyle}
            >
              Load .vrm
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".vrm"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleVrmFile(f);
                e.target.value = '';
              }}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <span style={{ color: '#9ca3af' }}>Background</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <select
                value={settings.background}
                onChange={(e) => patchSettings({ background: e.target.value })}
                style={selectStyle}
              >
                <option value="studio">Studio</option>
                <option value="midnight">Midnight</option>
                <option value="solid">Solid</option>
                <option value="transparent">Transparent</option>
              </select>
              {settings.background === 'solid' && (
                <input
                  type="color"
                  value={settings.background_color}
                  onChange={(e) => patchSettings({ background_color: e.target.value })}
                  style={{ width: 22, height: 22, padding: 0, border: 'none', background: 'transparent' }}
                />
              )}
            </div>
          </div>

          <SliderRow
            label="Lighting"
            value={settings.exposure}
            min={0.4}
            max={2.0}
            step={0.05}
            onChange={(v) => patchSettings({ exposure: v })}
          />
          <SliderRow
            label="Distance"
            value={settings.camera_distance}
            min={0.65}
            max={2.6}
            step={0.05}
            onChange={(v) => patchSettings({ camera_distance: v }, true)}
          />
          <SliderRow
            label="Height"
            value={settings.camera_y_offset}
            min={-0.3}
            max={0.3}
            step={0.02}
            onChange={(v) => patchSettings({ camera_y_offset: v }, true)}
          />

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, paddingTop: 2 }}>
            <CheckRow
              label="Breathing"
              checked={settings.idle_breathing}
              onChange={(v) => patchSettings({ idle_breathing: v })}
            />
            <CheckRow
              label="Auto-blink"
              checked={settings.idle_blink}
              onChange={(v) => patchSettings({ idle_blink: v })}
            />
            <CheckRow
              label="Head sway"
              checked={settings.idle_sway}
              onChange={(v) => patchSettings({ idle_sway: v })}
            />
            <CheckRow
              label="Relax arms"
              checked={settings.relaxed_arms}
              onChange={(v) => patchSettings({ relaxed_arms: v })}
            />
            <CheckRow
              label="Auto-sleep"
              checked={settings.idle_sleep_enabled ?? true}
              onChange={(v) => patchSettings({ idle_sleep_enabled: v })}
            />
            <CheckRow
              label="Snore SFX"
              checked={settings.idle_sleep_snore ?? true}
              onChange={(v) => patchSettings({ idle_sleep_snore: v })}
            />
            <CheckRow
              label="Bored idle face"
              checked={settings.idle_bored_face ?? true}
              onChange={(v) => patchSettings({ idle_bored_face: v })}
            />
            <CheckRow
              label="Anime VFX"
              checked={settings.vfx_enabled ?? true}
              onChange={(v) => patchSettings({ vfx_enabled: v })}
            />
            <CheckRow
              label="Look at cursor"
              checked={settings.look_at_cursor ?? true}
              onChange={(v) => patchSettings({ look_at_cursor: v })}
            />
            <CheckRow
              label="Click pet/poke"
              checked={settings.click_interactions ?? true}
              onChange={(v) => patchSettings({ click_interactions: v })}
            />
            <CheckRow
              label="Terminal look"
              checked={settings.ascii ?? false}
              onChange={(v) => patchSettings({ ascii: v })}
            />
          </div>
          {settings.ascii && (
            <SliderRow
              label="Lines of characters"
              value={settings.ascii_detail ?? 34}
              min={16}
              max={80}
              step={1}
              onChange={(v) => patchSettings({ ascii_detail: v })}
            />
          )}
          <SliderRow
            label="Sleep after (s)"
            value={settings.idle_sleep_delay_s ?? 30}
            min={5}
            max={180}
            step={5}
            onChange={(v) => patchSettings({ idle_sleep_delay_s: v })}
          />
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              onClick={() => engineRef.current?.forceSleep()}
              style={{ ...miniBtnStyle, flex: 1 }}
            >
              Sleep
            </button>
            <button
              type="button"
              onClick={() => engineRef.current?.wake()}
              style={{ ...miniBtnStyle, flex: 1 }}
            >
              Wake
            </button>
            <button
              type="button"
              onClick={() => engineRef.current?.triggerHeadpat()}
              style={{ ...miniBtnStyle, flex: 1 }}
            >
              Pat
            </button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {['wave', 'nod', 'shake', 'bow', 'cheer'].map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => engineRef.current?.playGesture(g)}
                style={{ ...miniBtnStyle, fontSize: 10, padding: '2px 7px' }}
              >
                {g}
              </button>
            ))}
            <button
              type="button"
              onClick={() => engineRef.current?.stopAnimation()}
              style={{ ...miniBtnStyle, fontSize: 10, padding: '2px 7px' }}
            >
              stop
            </button>
          </div>

          {/* Voice / TTS */}
          <div style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: ttsReady ? '#4ade80' : '#facc15' }} />
                Voice ({String(settings.tts_voice || '').startsWith('edge:') ? 'Edge TTS' : 'Pocket TTS'})
              </strong>
              <button
                type="button"
                onClick={() => {
                  $ttsMuted.set(false);
                  const v = String(settings.tts_voice || '');
                  const sample = isTurkishVoice(v)
                    ? 'Merhaba! Hermes Avatar ses ve dudak senkronizasyonu hazır.'
                    : v.startsWith('edge:')
                      ? 'Merhaba! Hermes Avatar voice and lip sync are online.'
                      : 'Hello! Hermes Avatar voice and lip sync are online.';
                  ttsRef.current?.speakText(sample);
                }}
                style={miniBtnStyle}
              >
                Test Voice
              </button>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span style={{ color: '#9ca3af' }}>Voice</span>
              <select
                value={settings.tts_voice || 'azelma'}
                onChange={(e) => patchSettings({ tts_voice: e.target.value })}
                style={selectStyle}
              >
                {ttsVoices.some((v) => v.startsWith('edge:')) && (
                  <optgroup label="Edge TTS (TR / Multilingual)">
                    {ttsVoices.filter((v) => v.startsWith('edge:')).map((v) => (
                      <option key={v} value={v}>{v}</option>
                    ))}
                  </optgroup>
                )}
                {ttsVoices.some((v) => v.startsWith('custom:')) && (
                  <optgroup label="Custom">
                    {ttsVoices.filter((v) => v.startsWith('custom:')).map((v) => (
                      <option key={v} value={v}>{v}</option>
                    ))}
                  </optgroup>
                )}
                {ttsVoices.some((v) => v.endsWith('-tr')) && (
                  <optgroup label="Pocket TTS (TR)">
                    {ttsVoices.filter((v) => v.endsWith('-tr')).map((v) => (
                      <option key={v} value={v}>{v}</option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Pocket TTS (EN)">
                  {ttsVoices.filter((v) => !v.startsWith('edge:') && !v.startsWith('custom:') && !v.endsWith('-tr')).map((v) => (
                    <option key={v} value={v}>{v}</option>
                  ))}
                </optgroup>
              </select>
            </div>
            <CheckRow
              label="Auto language (TR / EN voice per sentence)"
              checked={settings.tts_auto_language !== false}
              onChange={(v) => patchSettings({ tts_auto_language: v })}
            />
            {settings.tts_auto_language !== false && (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span style={{ color: '#9ca3af' }}>EN voice</span>
                  <select
                    value={settings.tts_voice_en || 'edge:EmmaMultilingual'}
                    onChange={(e) => patchSettings({ tts_voice_en: e.target.value })}
                    style={selectStyle}
                  >
                    {ttsVoices.filter((v) => !isTurkishVoice(v)).map((v) => (
                      <option key={v} value={v}>{v}</option>
                    ))}
                  </select>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <span style={{ color: '#9ca3af' }}>TR voice</span>
                  <select
                    value={settings.tts_voice_tr || 'edge:tr-Emel'}
                    onChange={(e) => patchSettings({ tts_voice_tr: e.target.value })}
                    style={selectStyle}
                  >
                    {ttsVoices.filter(isTurkishVoice).map((v) => (
                      <option key={v} value={v}>{v}</option>
                    ))}
                  </select>
                </div>
              </>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span style={{ color: '#9ca3af' }}>Mode</span>
              <select
                value={settings.tts_speech_mode || 'smart'}
                onChange={(e) => patchSettings({ tts_speech_mode: e.target.value })}
                style={selectStyle}
              >
                <option value="smart">Smart summary</option>
                <option value="first">First 2 sentences</option>
                <option value="full">Full reply</option>
              </select>
            </div>
            <SliderRow
              label="Volume"
              value={settings.tts_volume ?? 0.9}
              min={0}
              max={1}
              step={0.05}
              onChange={(v) => patchSettings({ tts_volume: v })}
            />
            <SliderRow
              label="Talk speed"
              value={settings.tts_speed ?? 1.0}
              min={0.6}
              max={1.8}
              step={0.05}
              onChange={(v) => patchSettings({ tts_speed: v })}
            />
            <SliderRow
              label="Pitch (st)"
              value={settings.tts_pitch ?? 0.0}
              min={-6}
              max={6}
              step={0.5}
              onChange={(v) => patchSettings({ tts_pitch: v })}
            />
            <SliderRow
              label="Lip openness"
              value={settings.tts_lip_scale ?? 0.85}
              min={0.2}
              max={1.4}
              step={0.05}
              onChange={(v) => patchSettings({ tts_lip_scale: v })}
            />
            <SliderRow
              label="Open speed"
              value={settings.tts_lip_attack ?? 18}
              min={6}
              max={35}
              step={1}
              onChange={(v) => patchSettings({ tts_lip_attack: v })}
            />
            <SliderRow
              label="Close speed"
              value={settings.tts_lip_release ?? 9.5}
              min={3}
              max={28}
              step={0.5}
              onChange={(v) => patchSettings({ tts_lip_release: v })}
            />
            <SliderRow
              label="Audio smooth"
              value={settings.tts_lip_smoothing ?? 0.45}
              min={0}
              max={0.85}
              step={0.05}
              onChange={(v) => patchSettings({ tts_lip_smoothing: v })}
            />
            <SliderRow
              label="Silence gate"
              value={settings.tts_lip_gate ?? 0.095}
              min={0.02}
              max={0.22}
              step={0.005}
              onChange={(v) => patchSettings({ tts_lip_gate: v })}
            />
            <SliderRow
              label="Max jaw stack"
              value={settings.tts_lip_max_stack ?? 0.55}
              min={0.25}
              max={1.0}
              step={0.05}
              onChange={(v) => patchSettings({ tts_lip_max_stack: v })}
            />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <CheckRow
                label="Auto-speak"
                checked={settings.tts_auto_speak}
                onChange={(v) => patchSettings({ tts_auto_speak: v })}
              />
              <CheckRow
                label="Skip code"
                checked={settings.tts_strip_code}
                onChange={(v) => patchSettings({ tts_strip_code: v })}
              />
            </div>
          </div>

          {/* Auto Emotions (Local Ollama) */}
          <div style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 11 }}>Auto Emotions</strong>
              {lastMood && (
                <span style={{ fontSize: 10, color: '#a5b4fc' }}>
                  {lastMood.emotion} ({Number(lastMood.intensity).toFixed(2)})
                  {lastMood.latency_ms ? ` · ${lastMood.latency_ms}ms` : ''}
                </span>
              )}
            </div>
            <CheckRow
              label="React to replies (Ollama)"
              checked={settings.emotion_enabled ?? true}
              onChange={(v) => patchSettings({ emotion_enabled: v })}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <span style={{ color: '#9ca3af' }}>Model</span>
              <select
                value={settings.emotion_model || 'qwen3.5:4b'}
                onChange={(e) => patchSettings({ emotion_model: e.target.value })}
                style={selectStyle}
              >
                {EMOTION_MODELS.map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </div>
            <SliderRow
              label="Reaction strength"
              value={settings.emotion_intensity ?? 0.85}
              min={0.2}
              max={1.0}
              step={0.05}
              onChange={(v) => patchSettings({ emotion_intensity: v })}
            />
            <SliderRow
              label="Hold duration (s)"
              value={settings.emotion_duration_s ?? 5.5}
              min={2}
              max={12}
              step={0.5}
              onChange={(v) => patchSettings({ emotion_duration_s: v })}
            />
          </div>

          {backendOffline && (
            <div style={{ color: '#fbbf24', fontSize: 10, lineHeight: 1.35 }}>
              Backend API offline. Enable hermes-avatar & restart gateway to persist uploads/settings across machines.
            </div>
          )}
        </div>
      )}

      {/* Bottom HUD (docked pane only) */}
      {!isFloating && (
      <div
        style={{
          position: 'absolute',
          left: 8,
          right: 8,
          bottom: 8,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          flexWrap: 'wrap',
          pointerEvents: 'none',
        }}
      >
        <div
          style={{
            pointerEvents: 'auto',
            display: 'flex',
            gap: 4,
            flexWrap: 'wrap',
          }}
        >
          {EXPRESSIONS.map((expr) => {
            const active = exprOverride === expr;
            return (
              <button
                key={expr}
                type="button"
                onClick={() => {
                  $exprOverride.set(expr);
                  patchSettings({ default_expression: expr });
                }}
                style={{
                  background: active
                    ? 'rgba(124, 156, 255, 0.25)'
                    : 'rgba(17, 19, 24, 0.78)',
                  color: active ? '#e6e9f2' : '#9ca3af',
                  border: active
                    ? '1px solid #7c9cff'
                    : '1px solid rgba(255,255,255,0.1)',
                  borderRadius: 6,
                  padding: '3px 7px',
                  fontSize: 11,
                  cursor: 'pointer',
                }}
              >
                {expr}
              </button>
            );
          })}
        </div>
        <span style={{ fontSize: 10, color: '#9ca3af' }}>
          {fps > 0 ? `${fps} fps` : ''}
        </span>
      </div>
      )}

      {dragging && (
        <div
          style={{
            position: 'absolute',
            inset: 10,
            borderRadius: 12,
            border: '2px dashed #7c9cff',
            background: 'rgba(124, 156, 255, 0.14)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 14,
            fontWeight: 600,
            pointerEvents: 'none',
          }}
        >
          Drop .vrm file to load
        </div>
      )}
    </div>
  );
}

const miniBtnStyle = {
  background: 'rgba(255,255,255,0.08)',
  color: '#e6e9f2',
  border: '1px solid rgba(255,255,255,0.12)',
  borderRadius: 5,
  padding: '2px 7px',
  fontSize: 11,
  cursor: 'pointer',
};

const selectStyle = {
  background: '#151822',
  color: '#e6e9f2',
  border: '1px solid rgba(255,255,255,0.12)',
  borderRadius: 5,
  padding: '2px 5px',
  fontSize: 11,
};

function SliderRow({ label, value, min, max, step, onChange }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#9ca3af' }}>
        <span>{label}</span>
        <span>{Number(value).toFixed(2)}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        style={{ width: '100%', accentColor: '#7c9cff' }}
      />
    </div>
  );
}

function CheckRow({ label, checked, onChange }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer', color: '#d1d5db' }}>
      <input
        type="checkbox"
        checked={Boolean(checked)}
        onChange={(e) => onChange(e.target.checked)}
        style={{ accentColor: '#7c9cff' }}
      />
      <span>{label}</span>
    </label>
  );
}

export default {
  id: ID,
  name: 'Hermes Avatar',
  register(ctx) {
    pluginCtx = ctx;
    pendingServerPatch = {};
    serverSettingsSynced = false;
    localSettingsDirty = false;
    const cached = ctx.storage?.get('settings', null);
    if (cached && typeof cached === 'object') {
      const merged = { ...DEFAULT_SETTINGS, ...cached };
      $settings.set(merged);
      activeSettings = merged;
    }
    const activeTools = new Set();

    // Unified Talk-to-Hermes bridge: mirror voice call state, prevent double TTS,
    // and drive real-time VRM lip-sync from Talk-to-Hermes audio.
    activeTalkBridge = createTalkBridge({
      onStateChange: (next, prev) => {
        $talkState.set(next);
        if (next.active && !prev.active) {
          activeTtsPlayer?.stop();
        }
      },
      onLipSync: (levels) => {
        if (!$ttsPlaying.get()) {
          activeEngine?.setLipSync(levels);
        }
      },
      getLipConfig: () => ({
        gate: activeSettings.tts_lip_gate ?? 0.095,
        smoothing: activeSettings.tts_lip_smoothing ?? 0.45,
        maxStack: activeSettings.tts_lip_max_stack ?? 0.55,
      }),
    });

    ctx.onEvent('message.start', () => {
      hadMessageDeltas = false;
      replyTextBuf = '';
      earlyClassified = false;
      classifyGen += 1;
      if (!$talkState.get().active) {
        activeTtsPlayer?.startMessage();
      }
      $agentState.set('speaking');
      $speakTick.set($speakTick.get() + 1);
    });
    ctx.onEvent('message.delta', ({ payload } = {}) => {
      const chunk = extractPayloadText(payload);
      if (chunk) {
        hadMessageDeltas = true;
        replyTextBuf += chunk;
        const mode = activeSettings.tts_speech_mode || 'smart';
        if (mode === 'full' && !$talkState.get().active) {
          activeTtsPlayer?.pushDelta(chunk);
        }
        const inline = parseInlineMoodTag(chunk);
        if (inline && activeSettings.emotion_enabled) {
          applyEmotionResult(inline);
          earlyClassified = true;
        } else if (mode === 'full' && !earlyClassified && replyTextBuf.length >= 110) {
          earlyClassified = true;
          runAutoEmotion(replyTextBuf);
        }
      }
      $agentState.set('speaking');
      $speakTick.set($speakTick.get() + 1);
    });
    ctx.onEvent('message.complete', ({ payload } = {}) => {
      const mode = activeSettings.tts_speech_mode || 'smart';
      const talkActive = Boolean($talkState.get().active);
      if (!hadMessageDeltas) {
        const full = extractPayloadText(payload);
        if (full) {
          replyTextBuf += full;
          if (mode === 'full' && !talkActive) activeTtsPlayer?.pushDelta(full);
        }
      }
      if (mode === 'full') {
        if (!talkActive) activeTtsPlayer?.flush();
        if (replyTextBuf.trim().length >= 4) {
          runAutoEmotion(replyTextBuf);
        }
      } else if (replyTextBuf.trim().length >= 2) {
        speakReplySmart(replyTextBuf);
      }
      $agentState.set(activeTools.size > 0 ? 'working' : 'idle');
    });
    ctx.onEvent('tool.start', ({ payload } = {}) => {
      const tid = payload?.tool_id || payload?.id || String(Date.now());
      activeTools.add(tid);
      if (payload?.name) $activeTool.set(String(payload.name));
      $agentState.set('working');
    });
    ctx.onEvent('tool.progress', ({ payload } = {}) => {
      if (payload?.name) $activeTool.set(String(payload.name));
    });
    ctx.onEvent('tool.complete', ({ payload } = {}) => {
      const tid = payload?.tool_id || payload?.id;
      if (tid) activeTools.delete(tid);
      else activeTools.clear();
      if (activeTools.size === 0) {
        $activeTool.set('');
        $agentState.set('idle');
      }
    });

    const pageAtoms = {
      $settings,
      $models,
      $selectedModel,
      $modelInspect,
      $modelCatalog,
      $animations,
      $activeAnimation,
      $customVoices,
      $ttsReady,
      $ttsVoices,
      $ttsMuted,
      $ttsPlaying,
      $lastMood,
      $isSleeping,
      $backendOffline,
    };
    const pageActions = {
      restFn: (p, o) => ctx.rest(p, o),
      patchSettings: (partial, reframe = false) => patchSharedSettings(partial, reframe),
      patchAppearance: (modelName, nextModelOverrides) => {
        if (!modelName) return;
        const cur = $settings.get();
        const all = { ...(cur.appearance_overrides || {}) };
        if (!nextModelOverrides) {
          delete all[modelName];
        } else {
          all[modelName] = nextModelOverrides;
        }
        patchSharedSettings({ appearance_overrides: all });
      },
      setDisplayMode: (mode) => setDisplayMode(mode),
      resetOverlayGeometry: () => resetOverlayGeometry(),
      resetSettings: () => {
        if (activeHandlers.resetSettings) {
          activeHandlers.resetSettings();
        } else {
          persistSharedSettings({ ...DEFAULT_SETTINGS }, true);
          $exprOverride.set('neutral');
        }
      },
      resetCamera: () => $resetCamSeq.set($resetCamSeq.get() + 1),
      selectModel: (name) => {
        if (activeHandlers.selectModel) activeHandlers.selectModel(name);
        else {
          $selectedModel.set(name);
          patchSharedSettings({ default_model: name });
        }
      },
      uploadVrm: (file) => activeHandlers.uploadVrm?.(file),
      speakTest: (text) => {
        $ttsMuted.set(false);
        activeTtsPlayer?.speakText(text || 'Hello! Hermes Avatar voice is online.');
      },
      stopSpeech: () => activeTtsPlayer?.stop(),
      triggerReaction: (expr, opts) => activeEngine?.triggerReaction(expr, opts),
      triggerSleep: () => activeEngine?.forceSleep(),
      wakeAvatar: () => activeEngine?.wake(),
      triggerHeadpat: () => activeEngine?.triggerHeadpat(),
      triggerPoke: () => activeEngine?.triggerPoke(),
      playGesture: (name) => activeEngine?.playGesture(name),
      playVrma: (name, loop = false) => activeHandlers.playVrma?.(name, loop),
      stopAnimation: () => activeEngine?.stopAnimation(),
      uploadVrma: async (file) => {
        if (!file) return;
        const buf = await file.arrayBuffer();
        await ctx.rest('/animations/upload', {
          method: 'POST',
          upload: {
            filename: file.name,
            contentType: 'application/octet-stream',
            bytes: new Uint8Array(buf),
          },
          timeoutMs: 30000,
        });
        const d = await ctx.rest('/animations', { timeoutMs: 8000 });
        if (Array.isArray(d?.animations)) $animations.set(d.animations);
      },
      deleteVrma: async (name) => {
        await ctx.rest(`/animations/${encodeURIComponent(name)}`, { method: 'DELETE', timeoutMs: 8000 });
        const d = await ctx.rest('/animations', { timeoutMs: 8000 });
        if (Array.isArray(d?.animations)) $animations.set(d.animations);
      },
      downloadModel: async ({ id, url, filename }) => {
        const res = await ctx.rest('/models/download', {
          method: 'POST',
          body: { id, url, filename },
          timeoutMs: 95000,
        });
        const listRes = await ctx.rest('/models', { timeoutMs: 10000 });
        if (Array.isArray(listRes?.models)) $models.set(listRes.models);
        const catRes = await ctx.rest('/models/catalog', { timeoutMs: 8000 });
        if (Array.isArray(catRes?.catalog)) $modelCatalog.set(catRes.catalog);
        if (res?.model?.name) {
          if (activeHandlers.selectModel) activeHandlers.selectModel(res.model.name);
          else {
            $selectedModel.set(res.model.name);
            patchSharedSettings({ default_model: res.model.name });
          }
        }
        return res;
      },
      uploadCustomVoice: async (file) => {
        if (!file) return null;
        const buf = await file.arrayBuffer();
        const res = await ctx.rest('/voices/upload', {
          method: 'POST',
          upload: {
            filename: file.name,
            contentType: file.name.toLowerCase().endsWith('.wav') ? 'audio/wav' : 'application/octet-stream',
            bytes: new Uint8Array(buf),
          },
          timeoutMs: 30000,
        });
        const st = await ctx.rest('/tts/status', { timeoutMs: 8000 });
        if (Array.isArray(st?.voices)) $ttsVoices.set(st.voices);
        if (Array.isArray(st?.custom_voices)) $customVoices.set(st.custom_voices);
        if (res?.voice?.id) patchSharedSettings({ tts_voice: res.voice.id });
        return res;
      },
      deleteCustomVoice: async (filename) => {
        if (!filename) return;
        await ctx.rest(`/voices/${encodeURIComponent(filename)}`, { method: 'DELETE', timeoutMs: 8000 });
        if ($settings.get().tts_voice === `custom:${filename}`) {
          patchSharedSettings({ tts_voice: 'azelma' });
        }
        const st = await ctx.rest('/tts/status', { timeoutMs: 8000 });
        if (Array.isArray(st?.voices)) $ttsVoices.set(st.voices);
        if (Array.isArray(st?.custom_voices)) $customVoices.set(st.custom_voices);
      },
      startTts: async () => {
        try {
          const res = await ctx.rest('/tts/start', { method: 'POST', timeoutMs: 12000 });
          if (res?.ready) $ttsReady.set(true);
        } catch {
          try {
            const r = await fetch('http://127.0.0.1:8766/health');
            if (r.ok) $ttsReady.set(true);
          } catch {
            // ignore
          }
        }
      },
    };

    syncPaneRegistration($settings.get().display_mode || 'pane');

    ctx.registerMany([
      {
        id: 'settings-page',
        area: ROUTES_AREA,
        data: { path: '/avatar' },
        render: () => <AvatarSettingsPage atoms={pageAtoms} actions={pageActions} />,
      },
      {
        id: 'sidebar-nav',
        area: SIDEBAR_NAV_AREA,
        data: { path: '/avatar', label: 'Avatar', codicon: 'smiley' },
      },
      {
        id: 'open-settings-page',
        area: PALETTE_AREA,
        data: {
          id: 'hermes-avatar.open-settings-page',
          label: 'Avatar: Open Settings Page',
          keywords: ['avatar', 'vrm', 'settings', 'tts', 'voice', 'lipsync', 'emotion'],
          run: () => host.navigate('/avatar'),
        },
      },
      {
        id: 'status',
        area: STATUSBAR_AREAS.right,
        order: 125,
        render: () => <AvatarStatusChip />,
      },
      {
        id: 'toggle-settings',
        area: PALETTE_AREA,
        data: {
          id: 'hermes-avatar.toggle-settings',
          label: 'Avatar: Toggle Customize Drawer',
          keywords: ['avatar', 'vrm', 'settings', 'customize'],
          run: () => $settingsOpen.set(!$settingsOpen.get()),
        },
      },
      {
        id: 'ascii',
        area: PALETTE_AREA,
        data: {
          id: 'hermes-avatar.ascii',
          label: 'Avatar: Toggle Terminal Look',
          keywords: ['avatar', 'ascii', 'terminal', 'characters', 'look'],
          run: () => patchSharedSettings({ ascii: !$settings.get().ascii }),
        },
      },
      {
        id: 'reset-camera',
        area: PALETTE_AREA,
        data: {
          id: 'hermes-avatar.reset-camera',
          label: 'Avatar: Reset Camera Framing',
          keywords: ['avatar', 'vrm', 'camera', 'reframe'],
          run: () => $resetCamSeq.set($resetCamSeq.get() + 1),
        },
      },
      {
        id: 'cycle-expression',
        area: PALETTE_AREA,
        data: {
          id: 'hermes-avatar.cycle-expression',
          label: 'Avatar: Cycle Expression',
          keywords: ['avatar', 'vrm', 'expression', 'emotion'],
          run: () => {
            const idx = EXPRESSIONS.indexOf($exprOverride.get());
            const next = EXPRESSIONS[(idx + 1) % EXPRESSIONS.length];
            $exprOverride.set(next);
          },
        },
      },
      {
        id: 'toggle-mute',
        area: PALETTE_AREA,
        data: {
          id: 'hermes-avatar.toggle-mute',
          label: 'Avatar: Toggle Voice Mute',
          keywords: ['avatar', 'tts', 'voice', 'mute', 'audio'],
          run: () => $ttsMuted.set(!$ttsMuted.get()),
        },
      },
      {
        id: 'stop-speaking',
        area: PALETTE_AREA,
        data: {
          id: 'hermes-avatar.stop-speaking',
          label: 'Avatar: Stop Speaking',
          keywords: ['avatar', 'tts', 'voice', 'stop'],
          run: () => activeTtsPlayer?.stop(),
        },
      },
      {
        id: 'toggle-visible',
        area: PALETTE_AREA,
        data: {
          id: 'hermes-avatar.toggle-visible',
          label: 'Avatar: Toggle Visibility (Show / Hide)',
          keywords: ['avatar', 'toggle', 'show', 'hide', 'window'],
          run: () => toggleAvatarVisible(),
        },
      },
      {
        id: 'toggle-transparent-overlay',
        area: PALETTE_AREA,
        data: {
          id: 'hermes-avatar.toggle-transparent-overlay',
          label: 'Avatar: Toggle Transparent Corner Overlay',
          keywords: ['avatar', 'transparent', 'floating', 'overlay', 'corner', 'dock', 'pane'],
          run: () => toggleTransparentOverlay(),
        },
      },
      {
        id: 'toggle-talk',
        area: PALETTE_AREA,
        data: {
          id: 'hermes-avatar.toggle-talk',
          label: 'Avatar: Toggle Talk to Hermes (Voice Conversation)',
          keywords: ['avatar', 'talk', 'voice', 'mic', 'conversation', 'hermes'],
          run: () => activeTalkBridge?.toggleTalk(),
        },
      },
      {
        id: 'reset-overlay-pos',
        area: PALETTE_AREA,
        data: {
          id: 'hermes-avatar.reset-overlay-pos',
          label: 'Avatar: Reset Overlay Position (Bottom-Left)',
          keywords: ['avatar', 'overlay', 'reset', 'corner', 'bottom', 'left', 'size'],
          run: () => resetOverlayGeometry(),
        },
      },
    ]);

    ctx.onDispose(() => {
      if (activeTalkBridge) {
        activeTalkBridge.dispose();
        activeTalkBridge = null;
      }
      $talkState.set({ ...IDLE_TALK_STATE });
      if (disposePane) {
        disposePane();
        disposePane = null;
      }
      activeTools.clear();
      $agentState.set('idle');
      $activeTool.set('');
      pluginCtx = null;
    });
  },
};

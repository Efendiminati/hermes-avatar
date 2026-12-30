import { useRef, useState } from 'react';
import { useValue } from '@hermes/plugin-sdk';
import { EXPRESSIONS, isTurkishVoice } from './vrm-engine.js';
import { EMOTION_MODELS, classifyEmotion } from './emotion-engine.js';

const cardStyle = {
  background: 'var(--card, rgba(255,255,255,0.03))',
  border: '1px solid var(--border, rgba(255,255,255,0.09))',
  borderRadius: 10,
  padding: 16,
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
};

const btnStyle = {
  background: 'rgba(255,255,255,0.07)',
  color: 'var(--foreground, #e6e9f2)',
  border: '1px solid var(--border, rgba(255,255,255,0.12))',
  borderRadius: 6,
  padding: '6px 12px',
  fontSize: 12,
  cursor: 'pointer',
};

const primaryBtnStyle = {
  ...btnStyle,
  background: 'var(--accent, #6366f1)',
  color: '#fff',
  border: '1px solid transparent',
};

const inputStyle = {
  background: 'rgba(0,0,0,0.22)',
  color: 'var(--foreground, #e6e9f2)',
  border: '1px solid var(--border, rgba(255,255,255,0.14))',
  borderRadius: 6,
  padding: '6px 10px',
  fontSize: 12,
};

function fmtBytes(n) {
  if (!n) return '';
  const mb = n / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;
}

function PageSlider({ label, hint, value, min, max, step, onChange }) {
  const digits = step < 0.01 ? 3 : step < 1 ? 2 : 0;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
        <span>
          {label}
          {hint && <span style={{ color: 'var(--muted-foreground, #9ca3af)', marginLeft: 6, fontSize: 11 }}>{hint}</span>}
        </span>
        <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--muted-foreground, #9ca3af)' }}>
          {Number(value).toFixed(digits)}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        style={{ width: '100%', accentColor: 'var(--accent, #7c8cff)' }}
      />
    </div>
  );
}

function PageCheck({ label, checked, onChange }) {
  return (
    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
      <input
        type="checkbox"
        checked={Boolean(checked)}
        onChange={(e) => onChange(e.target.checked)}
        style={{ accentColor: 'var(--accent, #7c8cff)' }}
      />
      <span>{label}</span>
    </label>
  );
}

export function AvatarSettingsPage({ atoms, actions }) {
  const settings = useValue(atoms.$settings);
  const models = useValue(atoms.$models);
  const selectedModel = useValue(atoms.$selectedModel);
  const modelInspect = useValue(atoms.$modelInspect);
  const modelCatalog = useValue(atoms.$modelCatalog);
  const animations = useValue(atoms.$animations);
  const activeAnimation = useValue(atoms.$activeAnimation);
  const customVoices = useValue(atoms.$customVoices);
  const ttsReady = useValue(atoms.$ttsReady);
  const ttsVoices = useValue(atoms.$ttsVoices);
  const ttsMuted = useValue(atoms.$ttsMuted);
  const ttsPlaying = useValue(atoms.$ttsPlaying);
  const lastMood = useValue(atoms.$lastMood);
  const backendOffline = useValue(atoms.$backendOffline);

  const fileRef = useRef(null);
  const vrmaFileRef = useRef(null);
  const voiceFileRef = useRef(null);
  const [testPhrase, setTestPhrase] = useState('Hello! Hermes Avatar voice and lip sync are ready.');
  const [emotionInput, setEmotionInput] = useState('Awesome! Everything compiled cleanly on the first try!');
  const [emotionTesting, setEmotionTesting] = useState(false);
  const [ttsStarting, setTtsStarting] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [dlUrl, setDlUrl] = useState('');
  const [dlBusy, setDlBusy] = useState('');
  const [dlMsg, setDlMsg] = useState('');
  const [voiceMsg, setVoiceMsg] = useState('');

  async function handleTestEmotion() {
    if (!emotionInput.trim() || emotionTesting) return;
    setEmotionTesting(true);
    try {
      const res = await classifyEmotion({
        text: emotionInput.trim(),
        model: settings.emotion_model || 'qwen3.5:4b',
        restFn: actions.restFn,
      });
      if (res) {
        atoms.$lastMood.set(res);
        actions.triggerReaction(res.emotion, {
          intensity: Math.min(1, res.intensity * (settings.emotion_intensity ?? 0.85)),
          durationMs: Math.round((settings.emotion_duration_s ?? 5.5) * 1000),
        });
      }
    } catch {
      // ignore
    } finally {
      setEmotionTesting(false);
    }
  }

  async function handleStartTts() {
    setTtsStarting(true);
    try {
      await actions.startTts();
    } finally {
      setTtsStarting(false);
    }
  }

  return (
    <div
      style={{
        height: '100%',
        overflowY: 'auto',
        padding: '20px 24px 36px',
        color: 'var(--foreground, #e6e9f2)',
        fontFamily: 'inherit',
        maxWidth: 1080,
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 18 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Hermes Avatar Settings</h1>
          <div style={{ fontSize: 12, color: 'var(--muted-foreground, #9ca3af)', marginTop: 3 }}>
            Live-synced with the Avatar side pane · All changes persist automatically
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span
            style={{
              fontSize: 11,
              padding: '4px 9px',
              borderRadius: 999,
              background: ttsReady ? 'rgba(74,222,128,0.14)' : 'rgba(250,204,21,0.14)',
              color: ttsReady ? '#4ade80' : '#facc15',
              border: '1px solid rgba(255,255,255,0.08)',
            }}
          >
            {String(settings.tts_voice || '').startsWith('edge:') ? 'Edge TTS' : 'Pocket TTS'}: {ttsReady ? 'Online' : 'Offline'}
          </span>
          {!ttsReady && (
            <button type="button" style={btnStyle} disabled={ttsStarting} onClick={handleStartTts}>
              {ttsStarting ? 'Starting...' : 'Start Pocket TTS'}
            </button>
          )}
          <button
            type="button"
            style={primaryBtnStyle}
            onClick={() => actions.speakTest(testPhrase)}
          >
            Test Voice
          </button>
          <button type="button" style={btnStyle} onClick={() => actions.resetCamera()}>
            Reset Camera
          </button>
          <button type="button" style={btnStyle} onClick={() => actions.resetSettings()}>
            Reset Defaults
          </button>
        </div>
      </div>

      {backendOffline && (
        <div
          style={{
            marginBottom: 14,
            padding: '10px 14px',
            borderRadius: 8,
            background: 'rgba(251,191,36,0.1)',
            border: '1px solid rgba(251,191,36,0.28)',
            color: '#fbbf24',
            fontSize: 12,
          }}
        >
          Plugin backend API is offline — settings are saved locally and direct Pocket TTS / Ollama fallbacks remain active. Restart the Hermes gateway once to mount /api/plugins/hermes-avatar/.
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
        {/* VRM Model Library */}
        <section style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>VRM Model Library</h2>
            <button type="button" style={btnStyle} onClick={() => fileRef.current?.click()}>
              Upload .vrm
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".vrm"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) actions.uploadVrm(f);
                e.target.value = '';
              }}
            />
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const f = e.dataTransfer?.files?.[0];
              if (f) actions.uploadVrm(f);
            }}
            style={{
              border: `1px dashed ${dragOver ? 'var(--accent, #7c8cff)' : 'var(--border, rgba(255,255,255,0.16))'}`,
              borderRadius: 8,
              padding: '12px 14px',
              fontSize: 12,
              color: 'var(--muted-foreground, #9ca3af)',
              textAlign: 'center',
            }}
          >
            Drop any .vrm file here to load & save into assets/models/
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {models.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--muted-foreground, #9ca3af)' }}>
                No .vrm files discovered from backend yet.
              </div>
            ) : (
              models.map((m) => {
                const active = m.name === selectedModel;
                return (
                  <button
                    key={m.name}
                    type="button"
                    onClick={() => actions.selectModel(m.name)}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '8px 10px',
                      borderRadius: 7,
                      cursor: 'pointer',
                      textAlign: 'left',
                      background: active ? 'rgba(124,140,255,0.16)' : 'rgba(255,255,255,0.03)',
                      border: active
                        ? '1px solid rgba(124,140,255,0.5)'
                        : '1px solid var(--border, rgba(255,255,255,0.08))',
                      color: 'var(--foreground, #e6e9f2)',
                      fontSize: 12,
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {m.name}
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--muted-foreground, #9ca3af)', marginLeft: 8, flexShrink: 0 }}>
                      {fmtBytes(m.size_bytes)} {active ? '· Active' : ''}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {/* Curated Model Downloader + Direct VRM URL */}
          <div style={{ borderTop: '1px solid var(--border, rgba(255,255,255,0.08))', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>Download VRM Models</span>
              <a
                href="https://hub.vroid.com/en/characters?is_downloadable=1"
                target="_blank"
                rel="noreferrer"
                style={{ fontSize: 11, color: '#93c5fd', textDecoration: 'none' }}
              >
                Browse VRoid Hub ↗
              </a>
            </div>
            {modelCatalog.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {modelCatalog.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      padding: '6px 9px',
                      borderRadius: 6,
                      background: 'rgba(255,255,255,0.025)',
                      border: '1px solid var(--border, rgba(255,255,255,0.06))',
                      fontSize: 11,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600 }}>{item.name}</div>
                      <div style={{ color: 'var(--muted-foreground, #9ca3af)', fontSize: 10 }}>
                        {item.source} · {item.license}
                      </div>
                    </div>
                    <button
                      type="button"
                      style={btnStyle}
                      disabled={Boolean(dlBusy) || item.installed}
                      onClick={async () => {
                        setDlBusy(item.id);
                        setDlMsg('');
                        try {
                          await actions.downloadModel({ id: item.id });
                          setDlMsg(`Downloaded ${item.filename}`);
                        } catch (err) {
                          setDlMsg(`Download failed: ${err?.message || err}`);
                        } finally {
                          setDlBusy('');
                        }
                      }}
                    >
                      {item.installed ? 'Installed' : dlBusy === item.id ? 'Downloading...' : 'Download'}
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                type="text"
                value={dlUrl}
                onChange={(e) => setDlUrl(e.target.value)}
                placeholder="Direct https://.../*.vrm URL"
                style={{ ...inputStyle, flex: 1 }}
              />
              <button
                type="button"
                style={btnStyle}
                disabled={!dlUrl.trim() || Boolean(dlBusy)}
                onClick={async () => {
                  setDlBusy('url');
                  setDlMsg('');
                  try {
                    const res = await actions.downloadModel({ url: dlUrl.trim() });
                    setDlUrl('');
                    setDlMsg(`Downloaded ${res?.model?.name || 'model'}`);
                  } catch (err) {
                    setDlMsg(`Download failed: ${err?.message || err}`);
                  } finally {
                    setDlBusy('');
                  }
                }}
              >
                {dlBusy === 'url' ? 'Pulling...' : 'Fetch URL'}
              </button>
            </div>
            {dlMsg && (
              <div style={{ fontSize: 11, color: 'var(--muted-foreground, #9ca3af)' }}>{dlMsg}</div>
            )}
          </div>
        </section>

        {/* Character Appearance (Material Colors & Mesh Parts) */}
        <section style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>Character Appearance</h2>
              <div style={{ fontSize: 11, color: 'var(--muted-foreground, #9ca3af)', marginTop: 2 }}>
                {modelInspect?.model ? `Editing ${modelInspect.model}` : 'Load a VRM in the side pane to edit colors & parts'}
              </div>
            </div>
            {modelInspect?.model && settings.appearance_overrides?.[modelInspect.model] && (
              <button
                type="button"
                style={{ ...btnStyle, padding: '4px 9px', fontSize: 11 }}
                onClick={() => actions.patchAppearance?.(modelInspect.model, null)}
              >
                Reset Look
              </button>
            )}
          </div>

          {!modelInspect?.model ? (
            <div style={{ fontSize: 12, color: 'var(--muted-foreground, #9ca3af)' }}>
              No active VRM mounted yet.
            </div>
          ) : (
            <>
              <div style={{ fontSize: 11, color: 'var(--muted-foreground, #9ca3af)', lineHeight: 1.4 }}>
                Tints multiply the model&apos;s base texture (best on light-colored VRoid textures).
              </div>

              {/* Material Colors */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 240, overflowY: 'auto', paddingRight: 2 }}>
                {(modelInspect.materials || []).map((mat) => {
                  const curOv = settings.appearance_overrides?.[modelInspect.model] || {};
                  const customHex = curOv.materials?.[mat.key];
                  const activeHex = customHex || mat.defaultColor || '#ffffff';
                  const catColors = {
                    eye: '#38bdf8',
                    hair: '#c084fc',
                    skin: '#fbbf24',
                    outfit: '#4ade80',
                    other: '#9ca3af',
                  };
                  return (
                    <div
                      key={mat.key}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '5px 8px',
                        borderRadius: 6,
                        background: 'rgba(255,255,255,0.025)',
                        border: '1px solid var(--border, rgba(255,255,255,0.07))',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                        <span
                          style={{
                            fontSize: 10,
                            textTransform: 'uppercase',
                            padding: '1px 5px',
                            borderRadius: 4,
                            background: 'rgba(255,255,255,0.06)',
                            color: catColors[mat.category] || '#9ca3af',
                            flexShrink: 0,
                          }}
                        >
                          {mat.category}
                        </span>
                        <span
                          title={mat.name}
                          style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                        >
                          {mat.name}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        {customHex && (
                          <button
                            type="button"
                            title="Reset material color"
                            style={{ ...btnStyle, padding: '2px 6px', fontSize: 11 }}
                            onClick={() => {
                              const nextMats = { ...(curOv.materials || {}) };
                              delete nextMats[mat.key];
                              const nextOv = { ...curOv, materials: nextMats };
                              if (!Object.keys(nextMats).length && !(nextOv.hidden_meshes || []).length) {
                                actions.patchAppearance?.(modelInspect.model, null);
                              } else {
                                actions.patchAppearance?.(modelInspect.model, nextOv);
                              }
                            }}
                          >
                            ↺
                          </button>
                        )}
                        <input
                          type="color"
                          value={activeHex}
                          onChange={(e) => {
                            const nextMats = { ...(curOv.materials || {}), [mat.key]: e.target.value };
                            actions.patchAppearance?.(modelInspect.model, { ...curOv, materials: nextMats });
                          }}
                          style={{ width: 28, height: 24, border: 'none', background: 'transparent', cursor: 'pointer', padding: 0 }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Mesh Parts Visibility */}
              {(modelInspect.meshes || []).length > 0 && (
                <div>
                  <div style={{ fontSize: 11, color: 'var(--muted-foreground, #9ca3af)', marginBottom: 6 }}>
                    Mesh Parts (click to show/hide)
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {modelInspect.meshes.map((mesh) => {
                      const curOv = settings.appearance_overrides?.[modelInspect.model] || {};
                      const hiddenList = Array.isArray(curOv.hidden_meshes) ? curOv.hidden_meshes : [];
                      const isHidden = hiddenList.includes(mesh.key);
                      return (
                        <button
                          key={mesh.key}
                          type="button"
                          onClick={() => {
                            const nextHidden = isHidden
                              ? hiddenList.filter((k) => k !== mesh.key)
                              : [...hiddenList, mesh.key];
                            const nextOv = { ...curOv, hidden_meshes: nextHidden };
                            if (!Object.keys(nextOv.materials || {}).length && !nextHidden.length) {
                              actions.patchAppearance?.(modelInspect.model, null);
                            } else {
                              actions.patchAppearance?.(modelInspect.model, nextOv);
                            }
                          }}
                          style={{
                            ...btnStyle,
                            padding: '4px 9px',
                            fontSize: 11,
                            opacity: isHidden ? 0.5 : 1,
                            textDecoration: isHidden ? 'line-through' : 'none',
                            background: isHidden ? 'rgba(239,68,68,0.12)' : 'rgba(124,140,255,0.14)',
                            border: isHidden
                              ? '1px solid rgba(239,68,68,0.35)'
                              : '1px solid rgba(124,140,255,0.35)',
                          }}
                        >
                          {mesh.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </section>

        {/* Scene & Camera */}
        <section style={cardStyle}>
          <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>Display, Scene & Idle</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12 }}>Display mode</span>
              {(settings.display_mode || 'pane') === 'floating' && (
                <button type="button" style={{ ...btnStyle, padding: '3px 8px', fontSize: 11 }} onClick={() => actions.resetOverlayGeometry?.()}>
                  Reset Bottom-Left
                </button>
              )}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
              {[
                { id: 'pane', label: 'Docked Pane' },
                { id: 'floating', label: 'Transparent Overlay' },
                { id: 'hidden', label: 'Hidden' },
              ].map((opt) => {
                const active = (settings.display_mode || 'pane') === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => actions.setDisplayMode?.(opt.id)}
                    style={{
                      ...btnStyle,
                      padding: '6px 8px',
                      fontSize: 11,
                      background: active ? 'rgba(124,140,255,0.22)' : 'rgba(255,255,255,0.04)',
                      border: active ? '1px solid rgba(124,140,255,0.65)' : '1px solid var(--border, rgba(255,255,255,0.1))',
                      color: active ? '#e6e9f2' : 'var(--muted-foreground, #9ca3af)',
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {(settings.display_mode || 'pane') === 'floating' && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, paddingTop: 2 }}>
                <PageSlider
                  label="Overlay width"
                  value={settings.overlay_width ?? 260}
                  min={140}
                  max={600}
                  step={10}
                  onChange={(v) => actions.patchSettings({ overlay_width: v })}
                />
                <PageSlider
                  label="Overlay height"
                  value={settings.overlay_height ?? 340}
                  min={160}
                  max={760}
                  step={10}
                  onChange={(v) => actions.patchSettings({ overlay_height: v })}
                />
              </div>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <span style={{ fontSize: 12 }}>Background</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <select
                value={settings.background}
                onChange={(e) => actions.patchSettings({ background: e.target.value })}
                style={inputStyle}
              >
                <option value="studio">Studio</option>
                <option value="midnight">Midnight</option>
                <option value="solid">Solid color</option>
                <option value="transparent">Transparent</option>
              </select>
              {settings.background === 'solid' && (
                <input
                  type="color"
                  value={settings.background_color}
                  onChange={(e) => actions.patchSettings({ background_color: e.target.value })}
                  style={{ width: 30, height: 28, border: 'none', background: 'transparent', cursor: 'pointer' }}
                />
              )}
            </div>
          </div>
          <PageCheck
            label="Terminal look (draw the avatar out of characters)"
            checked={settings.ascii ?? false}
            onChange={(v) => actions.patchSettings({ ascii: v })}
          />
          {settings.ascii && (
            <PageSlider
              label="Lines of characters"
              value={settings.ascii_detail ?? 34}
              min={16}
              max={80}
              step={1}
              onChange={(v) => actions.patchSettings({ ascii_detail: v })}
            />
          )}
          <PageSlider
            label="Exposure"
            value={settings.exposure}
            min={0.4}
            max={1.8}
            step={0.05}
            onChange={(v) => actions.patchSettings({ exposure: v })}
          />
          <PageSlider
            label="Camera distance"
            value={settings.camera_distance}
            min={0.65}
            max={2.6}
            step={0.05}
            onChange={(v) => actions.patchSettings({ camera_distance: v }, true)}
          />
          <PageSlider
            label="Framing height"
            value={settings.camera_y_offset}
            min={-0.3}
            max={0.25}
            step={0.01}
            onChange={(v) => actions.patchSettings({ camera_y_offset: v }, true)}
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, paddingTop: 4 }}>
            <PageCheck
              label="Idle breathing"
              checked={settings.idle_breathing}
              onChange={(v) => actions.patchSettings({ idle_breathing: v })}
            />
            <PageCheck
              label="Auto-blink"
              checked={settings.idle_blink}
              onChange={(v) => actions.patchSettings({ idle_blink: v })}
            />
            <PageCheck
              label="Head sway"
              checked={settings.idle_sway}
              onChange={(v) => actions.patchSettings({ idle_sway: v })}
            />
            <PageCheck
              label="Relax arms"
              checked={settings.relaxed_arms}
              onChange={(v) => actions.patchSettings({ relaxed_arms: v })}
            />
            <PageCheck
              label="Auto-sleep when idle"
              checked={settings.idle_sleep_enabled ?? true}
              onChange={(v) => actions.patchSettings({ idle_sleep_enabled: v })}
            />
            <PageCheck
              label="Snoring audio"
              checked={settings.idle_sleep_snore ?? true}
              onChange={(v) => actions.patchSettings({ idle_sleep_snore: v })}
            />
            <PageCheck
              label="Bored idle face (half-lidded eyes)"
              checked={settings.idle_bored_face ?? true}
              onChange={(v) => actions.patchSettings({ idle_bored_face: v })}
            />
            <PageCheck
              label="Anime VFX (💢 Zzz ✨ ! 💧)"
              checked={settings.vfx_enabled ?? true}
              onChange={(v) => actions.patchSettings({ vfx_enabled: v })}
            />
            <PageCheck
              label="Look at cursor"
              checked={settings.look_at_cursor ?? true}
              onChange={(v) => actions.patchSettings({ look_at_cursor: v })}
            />
            <PageCheck
              label="Click interactions (headpat / poke)"
              checked={settings.click_interactions ?? true}
              onChange={(v) => actions.patchSettings({ click_interactions: v })}
            />
          </div>
          <PageSlider
            label="Sleep after (s)"
            value={settings.idle_sleep_delay_s ?? 30}
            min={5}
            max={180}
            step={5}
            onChange={(v) => actions.patchSettings({ idle_sleep_delay_s: v })}
          />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" style={btnStyle} onClick={() => actions.triggerSleep?.()}>
              Test Sleep
            </button>
            <button type="button" style={btnStyle} onClick={() => actions.wakeAvatar?.()}>
              Wake Up
            </button>
            <button type="button" style={btnStyle} onClick={() => actions.triggerHeadpat?.()}>
              Headpat
            </button>
            <button type="button" style={btnStyle} onClick={() => actions.triggerPoke?.()}>
              Poke
            </button>
          </div>
        </section>

        {/* VRMA Animations & Gestures */}
        <section style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>Animations & Gestures (VRMA)</h2>
              <div style={{ fontSize: 11, color: 'var(--muted-foreground, #9ca3af)', marginTop: 2 }}>
                {activeAnimation ? `Playing: ${activeAnimation}` : 'Built-in gestures or uploaded .vrma clips'}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              {activeAnimation && (
                <button type="button" style={btnStyle} onClick={() => actions.stopAnimation?.()}>
                  Stop
                </button>
              )}
              <button type="button" style={btnStyle} onClick={() => vrmaFileRef.current?.click()}>
                Upload .vrma
              </button>
              <input
                ref={vrmaFileRef}
                type="file"
                accept=".vrma"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) actions.uploadVrma?.(f);
                  e.target.value = '';
                }}
              />
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {['wave', 'nod', 'shake', 'bow', 'cheer'].map((g) => (
              <button
                key={g}
                type="button"
                style={{
                  ...btnStyle,
                  background: activeAnimation === g ? 'rgba(124,140,255,0.22)' : btnStyle.background,
                }}
                onClick={() => actions.playGesture?.(g)}
              >
                {g}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {animations.length === 0 ? (
              <div style={{ fontSize: 11, color: 'var(--muted-foreground, #9ca3af)' }}>
                No .vrma files in assets/animations/ yet.
              </div>
            ) : (
              animations.map((a) => (
                <div
                  key={a.name}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    padding: '6px 9px',
                    borderRadius: 6,
                    background: activeAnimation === a.name ? 'rgba(124,140,255,0.16)' : 'rgba(255,255,255,0.025)',
                    border: '1px solid var(--border, rgba(255,255,255,0.06))',
                    fontSize: 11,
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {a.name} <span style={{ color: 'var(--muted-foreground, #9ca3af)' }}>({fmtBytes(a.size_bytes)})</span>
                  </span>
                  <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                    <button type="button" style={btnStyle} onClick={() => actions.playVrma?.(a.name, false)}>
                      Play
                    </button>
                    <button type="button" style={btnStyle} onClick={() => actions.playVrma?.(a.name, true)}>
                      Loop
                    </button>
                    <button type="button" style={btnStyle} onClick={() => actions.deleteVrma?.(a.name)}>
                      ×
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Voice & Lip-Sync */}
        <section style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>Voice (Pocket TTS) & Lip-Sync</h2>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                style={btnStyle}
                onClick={() => atoms.$ttsMuted.set(!ttsMuted)}
              >
                {ttsMuted ? 'Unmute' : 'Mute'}
              </button>
              {ttsPlaying && (
                <button type="button" style={btnStyle} onClick={() => actions.stopSpeech()}>
                  Stop
                </button>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <span style={{ fontSize: 12 }}>Voice</span>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <select
                value={settings.tts_voice || 'azelma'}
                onChange={(e) => actions.patchSettings({ tts_voice: e.target.value })}
                style={inputStyle}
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
              <button type="button" style={btnStyle} onClick={() => voiceFileRef.current?.click()}>
                Clone .wav
              </button>
              <input
                ref={voiceFileRef}
                type="file"
                accept=".wav,.safetensors"
                style={{ display: 'none' }}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (!f) return;
                  setVoiceMsg('Uploading voice...');
                  try {
                    const res = await actions.uploadCustomVoice?.(f);
                    setVoiceMsg(`Added ${res?.voice?.id || f.name}`);
                  } catch (err) {
                    setVoiceMsg(`Upload failed: ${err?.message || err}`);
                  }
                }}
              />
            </div>
          </div>
          <PageCheck
            label="Auto language: speak each sentence with the TR or EN voice below"
            checked={settings.tts_auto_language !== false}
            onChange={(v) => actions.patchSettings({ tts_auto_language: v })}
          />
          {settings.tts_auto_language !== false && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span style={{ fontSize: 12 }}>English voice</span>
                <select
                  value={settings.tts_voice_en || 'edge:EmmaMultilingual'}
                  onChange={(e) => actions.patchSettings({ tts_voice_en: e.target.value })}
                  style={inputStyle}
                >
                  {ttsVoices.filter((v) => !isTurkishVoice(v)).map((v) => (
                    <option key={v} value={v}>{v}</option>
                  ))}
                </select>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span style={{ fontSize: 12 }}>Turkish voice</span>
                <select
                  value={settings.tts_voice_tr || 'edge:tr-Emel'}
                  onChange={(e) => actions.patchSettings({ tts_voice_tr: e.target.value })}
                  style={inputStyle}
                >
                  {ttsVoices.filter(isTurkishVoice).map((v) => (
                    <option key={v} value={v}>{v}</option>
                  ))}
                </select>
              </div>
            </>
          )}
          {(customVoices.length > 0 || voiceMsg) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {customVoices.map((cv) => (
                <div
                  key={cv.name}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '4px 8px',
                    borderRadius: 6,
                    background: 'rgba(255,255,255,0.025)',
                    border: '1px solid var(--border, rgba(255,255,255,0.06))',
                    fontSize: 11,
                  }}
                >
                  <span>{cv.id} <span style={{ color: 'var(--muted-foreground, #9ca3af)' }}>({cv.name})</span></span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button type="button" style={btnStyle} onClick={() => actions.patchSettings({ tts_voice: cv.id })}>
                      Use
                    </button>
                    <button type="button" style={btnStyle} onClick={() => actions.deleteCustomVoice?.(cv.name)}>
                      ×
                    </button>
                  </div>
                </div>
              ))}
              {voiceMsg && <div style={{ fontSize: 11, color: 'var(--muted-foreground, #9ca3af)' }}>{voiceMsg}</div>}
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <span style={{ fontSize: 12 }}>Speech mode</span>
            <select
              value={settings.tts_speech_mode || 'smart'}
              onChange={(e) => actions.patchSettings({ tts_speech_mode: e.target.value })}
              style={inputStyle}
            >
              <option value="smart">Smart summary (Ollama)</option>
              <option value="first">First 2 sentences</option>
              <option value="full">Full reply</option>
            </select>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <input
              type="text"
              value={testPhrase}
              onChange={(e) => setTestPhrase(e.target.value)}
              placeholder="Test sentence..."
              style={{ ...inputStyle, flex: 1 }}
            />
            <button type="button" style={btnStyle} onClick={() => actions.speakTest(testPhrase)}>
              Speak
            </button>
          </div>

          <PageSlider
            label="Volume"
            value={settings.tts_volume ?? 0.9}
            min={0}
            max={1}
            step={0.05}
            onChange={(v) => actions.patchSettings({ tts_volume: v })}
          />
          <PageSlider
            label="Talk speed"
            hint="1.0 = normal"
            value={settings.tts_speed ?? 1.0}
            min={0.6}
            max={1.8}
            step={0.05}
            onChange={(v) => actions.patchSettings({ tts_speed: v })}
          />
          <PageSlider
            label="Pitch"
            hint="semitones"
            value={settings.tts_pitch ?? 0.0}
            min={-6}
            max={6}
            step={0.5}
            onChange={(v) => actions.patchSettings({ tts_pitch: v })}
          />
          <PageSlider
            label="Lip openness"
            value={settings.tts_lip_scale ?? 0.85}
            min={0.2}
            max={1.4}
            step={0.05}
            onChange={(v) => actions.patchSettings({ tts_lip_scale: v })}
          />
          <PageSlider
            label="Open speed"
            hint="attack"
            value={settings.tts_lip_attack ?? 18}
            min={6}
            max={35}
            step={1}
            onChange={(v) => actions.patchSettings({ tts_lip_attack: v })}
          />
          <PageSlider
            label="Close speed"
            hint="lower = smoother"
            value={settings.tts_lip_release ?? 9.5}
            min={3}
            max={28}
            step={0.5}
            onChange={(v) => actions.patchSettings({ tts_lip_release: v })}
          />
          <PageSlider
            label="Audio smooth"
            hint="FFT inertia"
            value={settings.tts_lip_smoothing ?? 0.45}
            min={0}
            max={0.85}
            step={0.05}
            onChange={(v) => actions.patchSettings({ tts_lip_smoothing: v })}
          />
          <PageSlider
            label="Silence gate"
            value={settings.tts_lip_gate ?? 0.095}
            min={0.02}
            max={0.22}
            step={0.005}
            onChange={(v) => actions.patchSettings({ tts_lip_gate: v })}
          />
          <PageSlider
            label="Max jaw stack"
            value={settings.tts_lip_max_stack ?? 0.55}
            min={0.25}
            max={1.0}
            step={0.05}
            onChange={(v) => actions.patchSettings({ tts_lip_max_stack: v })}
          />
          <div style={{ display: 'flex', gap: 16 }}>
            <PageCheck
              label="Auto-speak replies"
              checked={settings.tts_auto_speak}
              onChange={(v) => actions.patchSettings({ tts_auto_speak: v })}
            />
            <PageCheck
              label="Skip code blocks"
              checked={settings.tts_strip_code}
              onChange={(v) => actions.patchSettings({ tts_strip_code: v })}
            />
          </div>
        </section>

        {/* Auto Emotions & Reactions */}
        <section style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>Auto Emotions (Local Ollama)</h2>
            {lastMood && (
              <span style={{ fontSize: 11, color: '#a5b4fc' }}>
                {lastMood.emotion} ({Number(lastMood.intensity).toFixed(2)})
                {lastMood.latency_ms ? ` · ${lastMood.latency_ms}ms` : ''}
              </span>
            )}
          </div>

          <PageCheck
            label="Auto-react to assistant replies"
            checked={settings.emotion_enabled ?? true}
            onChange={(v) => actions.patchSettings({ emotion_enabled: v })}
          />

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <span style={{ fontSize: 12 }}>Classifier model</span>
            <select
              value={settings.emotion_model || 'qwen3.5:4b'}
              onChange={(e) => actions.patchSettings({ emotion_model: e.target.value })}
              style={inputStyle}
            >
              {EMOTION_MODELS.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </div>

          <PageSlider
            label="Reaction strength"
            value={settings.emotion_intensity ?? 0.85}
            min={0.2}
            max={1.0}
            step={0.05}
            onChange={(v) => actions.patchSettings({ emotion_intensity: v })}
          />
          <PageSlider
            label="Hold duration (s)"
            value={settings.emotion_duration_s ?? 5.5}
            min={2}
            max={12}
            step={0.5}
            onChange={(v) => actions.patchSettings({ emotion_duration_s: v })}
          />

          <div style={{ display: 'flex', gap: 6 }}>
            <input
              type="text"
              value={emotionInput}
              onChange={(e) => setEmotionInput(e.target.value)}
              placeholder="Test emotion classifier..."
              style={{ ...inputStyle, flex: 1 }}
            />
            <button type="button" style={btnStyle} disabled={emotionTesting} onClick={handleTestEmotion}>
              {emotionTesting ? '...' : 'Classify'}
            </button>
          </div>

          <div>
            <div style={{ fontSize: 11, color: 'var(--muted-foreground, #9ca3af)', marginBottom: 6 }}>
              Preview reaction (face + posture + VFX)
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {EXPRESSIONS.map((expr) => (
                <button
                  key={expr}
                  type="button"
                  style={btnStyle}
                  onClick={() =>
                    actions.triggerReaction(expr, {
                      intensity: settings.emotion_intensity ?? 0.85,
                      durationMs: Math.round((settings.emotion_duration_s ?? 5.5) * 1000),
                    })
                  }
                >
                  {expr}
                </button>
              ))}
            </div>
          </div>

          <div
            style={{
              marginTop: 4,
              paddingTop: 10,
              borderTop: '1px solid var(--border, rgba(255,255,255,0.08))',
              fontSize: 11,
              color: 'var(--muted-foreground, #9ca3af)',
              lineHeight: 1.45,
            }}
          >
            <strong>Voice Input (STT):</strong> Hermes Desktop already includes a built-in microphone button in the chat composer backed by local Faster-Whisper (<code>stt.enabled: true</code>).
          </div>
        </section>
      </div>
    </div>
  );
}

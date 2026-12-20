// Lightweight auto-emotion engine: inline [mood:*] tag parser + async local Ollama classifier.

export const EMOTION_MODELS = [
  'qwen3.5:4b',
  'gemma4:12b',
  'huihui_ai/qwen3.5-abliterated:9b',
];

const VALID_VRM_EMOTIONS = new Set(['neutral', 'happy', 'relaxed', 'surprised', 'sad', 'angry']);

const ALIAS_TO_VRM = {
  neutral: 'neutral',
  calm: 'relaxed',
  relaxed: 'relaxed',
  warm: 'relaxed',
  grateful: 'relaxed',
  caring: 'relaxed',
  happy: 'happy',
  joy: 'happy',
  excited: 'happy',
  amused: 'happy',
  proud: 'happy',
  optimism: 'happy',
  love: 'happy',
  surprised: 'surprised',
  amazed: 'surprised',
  curious: 'surprised',
  confused: 'surprised',
  shocked: 'surprised',
  sad: 'sad',
  sorry: 'sad',
  apologetic: 'sad',
  disappointed: 'sad',
  worried: 'sad',
  grief: 'sad',
  remorse: 'sad',
  angry: 'angry',
  annoyed: 'angry',
  frustrated: 'angry',
  disapproval: 'angry',
  warning: 'angry',
};

const MOOD_TAG_RE = /\[mood:([a-zA-Z_]+)(?::([0-9.]+))?\]/g;

export function normalizeEmotion(raw) {
  const key = String(raw || '').trim().toLowerCase();
  if (VALID_VRM_EMOTIONS.has(key)) return key;
  return ALIAS_TO_VRM[key] || 'neutral';
}

export function parseInlineMoodTag(text) {
  if (!text) return null;
  let match = null;
  let last = null;
  MOOD_TAG_RE.lastIndex = 0;
  while ((match = MOOD_TAG_RE.exec(text)) !== null) {
    last = match;
  }
  if (!last) return null;
  const emotion = normalizeEmotion(last[1]);
  let intensity = 0.85;
  if (last[2]) {
    const n = Number(last[2]);
    if (Number.isFinite(n)) {
      intensity = n > 1 ? Math.min(1, n / 4) : Math.max(0.2, Math.min(1, n));
    }
  }
  return { emotion, intensity, source: 'tag' };
}

export function stripMoodTags(text) {
  if (!text) return '';
  return String(text).replace(MOOD_TAG_RE, '').replace(/\s{2,}/g, ' ').trim();
}

const CLASSIFY_SYSTEM =
  'Classify the emotional tone of this AI assistant reply for a 3D avatar face. ' +
  'Respond with JSON only: {"emotion": "neutral|happy|relaxed|surprised|sad|angry", "intensity": 0.3..1.0}. ' +
  'Default to neutral for normal, matter-of-fact, polite, status, or sign-off replies. ' +
  'Only use happy for genuinely celebratory/excited news, relaxed for explicit calm comfort, ' +
  'surprised for genuine shock/unexpected findings, sad for apologies/failures/bad news, angry for stern warnings.';

async function classifyViaOllamaDirect(text, model) {
  const t0 = performance.now();
  const resp = await fetch('http://127.0.0.1:11434/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: model || 'qwen3.5:4b',
      stream: false,
      think: false,
      format: 'json',
      options: { temperature: 0.1, num_predict: 48 },
      messages: [
        { role: 'system', content: CLASSIFY_SYSTEM },
        { role: 'user', content: text.slice(0, 700) },
      ],
    }),
  });
  if (!resp.ok) throw new Error(`Ollama HTTP ${resp.status}`);
  const data = await resp.json();
  const content = data?.message?.content || '{}';
  const parsed = JSON.parse(content);
  const emotion = normalizeEmotion(parsed.emotion);
  const intensity = Math.max(0.25, Math.min(1.0, Number(parsed.intensity) || 0.75));
  return {
    ok: true,
    emotion,
    intensity,
    model: model || 'qwen3.5:4b',
    latency_ms: Math.round(performance.now() - t0),
    source: 'ollama-direct',
  };
}

const SUMMARIZE_SYSTEM =
  'You convert an AI assistant reply into natural speech for a 3D avatar and classify its tone. ' +
  'Respond with JSON only: {"speech": "...", "emotion": "neutral|happy|relaxed|surprised|sad|angry", "intensity": 0.3..1.0}. ' +
  'Default emotion to neutral for normal status, technical, or polite replies — only pick non-neutral when strongly expressed. ' +
  'Rules for speech: 1 to 2 short, natural conversational sentences in first person as the assistant. ' +
  'Always write speech in the exact same language as the input reply (Turkish stays Turkish, English stays English). ' +
  'Summarize the main answer or outcome clearly. NEVER read file paths, code, flags, URLs, markdown, arrows, or long bullet lists. ' +
  'Keep it under 35 words.';

const TECH_RE = /(```|\n\s*[-*•]\s|\n\s*\d+\.\s|->|=>|[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+\.[a-z]{1,5}|[A-Za-z]:\\)/;

export function needsSpeechSummary(rawText) {
  const s = String(rawText || '').trim();
  if (s.length > 140) return true;
  return TECH_RE.test(s);
}

export function extractFirstSentences(rawText, maxSentences = 2) {
  const cleaned = stripMoodTags(rawText)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^MEDIA:.*$/gm, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*_~#>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const parts = cleaned.match(/[^.!?]+[.!?]*/g) || [cleaned];
  return parts.slice(0, maxSentences).join(' ').trim().slice(0, 260);
}

async function summarizeViaOllamaDirect(text, model) {
  const t0 = performance.now();
  const resp = await fetch('http://127.0.0.1:11434/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: model || 'qwen3.5:4b',
      stream: false,
      think: false,
      format: 'json',
      options: { temperature: 0.2, num_predict: 120 },
      messages: [
        { role: 'system', content: SUMMARIZE_SYSTEM },
        { role: 'user', content: text.slice(0, 1800) },
      ],
    }),
  });
  if (!resp.ok) throw new Error(`Ollama HTTP ${resp.status}`);
  const data = await resp.json();
  const parsed = JSON.parse(data?.message?.content || '{}');
  const speech = String(parsed.speech || '').trim();
  const emotion = normalizeEmotion(parsed.emotion);
  const intensity = Math.max(0.25, Math.min(1.0, Number(parsed.intensity) || 0.75));
  return {
    ok: true,
    speech: speech || extractFirstSentences(text, 2),
    emotion,
    intensity,
    model: model || 'qwen3.5:4b',
    latency_ms: Math.round(performance.now() - t0),
    source: 'ollama-direct',
  };
}

export async function summarizeAndClassify({ text, model, restFn }) {
  const raw = String(text || '').trim();
  if (raw.length < 4) return null;
  const inline = parseInlineMoodTag(raw);
  const cleanInput = stripMoodTags(raw)
    .replace(/```[\s\S]*?```/g, ' [code block] ')
    .replace(/^MEDIA:.*$/gm, '')
    .trim();

  if (restFn) {
    try {
      const res = await restFn('/emotion/summarize', {
        method: 'POST',
        body: { text: cleanInput.slice(0, 1800), model: model || 'qwen3.5:4b' },
      });
      if (res?.ok && res.speech) {
        return {
          ok: true,
          speech: String(res.speech).trim(),
          emotion: inline ? inline.emotion : normalizeEmotion(res.emotion),
          intensity: inline ? inline.intensity : Math.max(0.25, Math.min(1.0, Number(res.intensity) || 0.75)),
          model: res.model || model || 'qwen3.5:4b',
          latency_ms: res.latency_ms || 0,
          source: 'backend',
        };
      }
    } catch {
      // Fall back to direct Ollama
    }
  }

  const res = await summarizeViaOllamaDirect(cleanInput, model);
  if (inline) {
    res.emotion = inline.emotion;
    res.intensity = inline.intensity;
  }
  return res;
}

export async function classifyEmotion({ text, model, restFn }) {
  const cleaned = String(text || '')
    .replace(/```[\s\S]*?```/g, ' [code] ')
    .replace(/^MEDIA:.*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 4) return null;

  const inline = parseInlineMoodTag(cleaned);
  if (inline) return inline;

  if (restFn) {
    try {
      const res = await restFn('/emotion/classify', {
        method: 'POST',
        body: { text: cleaned.slice(0, 700), model: model || 'qwen3.5:4b' },
      });
      if (res?.ok && res.emotion) {
        return {
          ok: true,
          emotion: normalizeEmotion(res.emotion),
          intensity: Math.max(0.25, Math.min(1.0, Number(res.intensity) || 0.75)),
          model: res.model || model || 'qwen3.5:4b',
          latency_ms: res.latency_ms || 0,
          source: 'backend',
        };
      }
    } catch {
      // Fall back to local Ollama directly if gateway has not restarted yet
    }
  }

  return classifyViaOllamaDirect(cleaned, model);
}

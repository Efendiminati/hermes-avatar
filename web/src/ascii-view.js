// Draws the live 3D picture with terminal characters. Shared by pane-pal and hermes-avatar, and by the
// tool that makes the terminal's frames, so she looks the same everywhere.
const GLYPHS = " .,'`-_:;~^\"!/\\|()<>+=*?7i1c6xoe%&#8@";
const FULL = new Set('@&#8%');
const HAIR = '%6?%/68%';
const SHIRT = '/_/;/_/:';
const TYPED = '%/6?_{}=+;<>#';
const FONT = 'Consolas, "Cascadia Mono", Menlo, "DejaVu Sans Mono", monospace';
const SUB = 4; // each cell is compared by 4x4 areas
const FRAME_S = 1 / 15;

function canvas2d(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext('2d', { willReadFrequently: true });
}

let forms = null;
/** How much ink each character has in each area of its cell. */
function glyphForms() {
  if (forms) return forms;
  const ctx = canvas2d(8, 16);
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `14px ${FONT}`;
  forms = new Float32Array(GLYPHS.length * SUB * SUB);
  [...GLYPHS].forEach((glyph, g) => {
    ctx.clearRect(0, 0, 8, 16);
    ctx.fillText(glyph, 0, 12);
    const { data } = ctx.getImageData(0, 0, 8, 16);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 8; x++) forms[g * 16 + (y >> 2) * SUB + (x >> 1)] += data[(y * 8 + x) * 4 + 3] / 255 / 8;
    }
  });
  return forms;
}

/** Whether a color is light enough to be drawn as a solid block. */
export const isLight = (r, g, b) => r + g + b > 420;

/** Turns the middle of a picture into cells: a glyph and a color each, ' ' where there is nothing. */
export function createAsciiConverter() {
  let ctx = null;
  return function convert(source, columns, rows) {
    const shapes = glyphForms();
    const w = columns * SUB;
    const h = rows * SUB;
    if (ctx?.canvas.width !== w || ctx.canvas.height !== h) {
      ctx = canvas2d(w, h);
      ctx.imageSmoothingQuality = 'high';
    }
    ctx.clearRect(0, 0, w, h);
    // A cell is twice as tall as it is wide; the sides that do not fit are left out.
    const keep = Math.min(source.width, (source.height * columns) / (rows * 2));
    ctx.drawImage(source, (source.width - keep) / 2, 0, keep, source.height, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    const glyphs = new Array(columns * rows);
    const colors = new Uint8ClampedArray(columns * rows * 3);
    const ink = new Float32Array(SUB * SUB);
    for (let cell = 0; cell < glyphs.length; cell++) {
      const left = (cell % columns) * SUB;
      const top = Math.floor(cell / columns) * SUB;
      let cover = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let i = 0; i < ink.length; i++) {
        const at = ((top + (i >> 2)) * w + left + (i & 3)) * 4;
        const alpha = data[at + 3] / 255;
        const light = (data[at] * 0.3 + data[at + 1] * 0.55 + data[at + 2] * 0.15) / 255;
        // Drawn like ink on paper: dark parts and lines get dense characters, skin only light ones.
        ink[i] = alpha * (0.08 + 0.42 * Math.max(0, 1 - light) ** 1.5);
        cover += alpha;
        r += (data[at] / 255) * alpha;
        g += (data[at + 1] / 255) * alpha;
        b += (data[at + 2] / 255) * alpha;
      }
      if (cover < ink.length * 0.12) {
        glyphs[cell] = ' ';
        continue;
      }
      let best = 0;
      let least = Infinity;
      for (let n = 0; n < GLYPHS.length; n++) {
        let off = 0;
        for (let i = 0; i < ink.length && off < least; i++) off += (ink[i] - shapes[n * 16 + i]) ** 2;
        if (off < least) { least = off; best = n; }
      }
      let glyph = GLYPHS[best];
      const boost = Math.min(1.35, cover / Math.max(r, g, b, 1e-6)) / cover;
      r *= boost;
      g *= boost;
      b *= boost;
      const peak = Math.max(r, g, b);
      if (glyph !== ' ' && peak < 0.24) {
        // Black hair and clothes would not show on a dark screen: they get their own colors and textures.
        const isHair = peak < 0.045;
        if (FULL.has(glyph)) {
          const spot = ((Math.imul(cell, 2654435761) >>> 16) % 8);
          glyph = (isHair ? HAIR : SHIRT)[spot];
        }
        [r, g, b] = isHair ? [0.5, 0.42, 0.72] : [0.27, 0.29, 0.5];
      } else if (r > 1.5 * g && r > 1.15 * b) [r, g, b] = [0.86, 0.13, 0.2]; // red eyes
      glyphs[cell] = glyph;
      colors.set([r * 255, g * 255, b * 255], cell * 3);
    }
    return { columns, rows, glyphs, colors };
  };
}

/** A layer over the 3D canvas that shows it as characters while it is on. */
export function createAsciiView({ canvas, container }) {
  const layer = document.createElement('canvas');
  layer.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;display:none';
  if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
  canvas.after(layer);
  const ctx = layer.getContext('2d');
  const convert = createAsciiConverter();
  let isOn = false;
  let rows = 34;
  let since = 0;
  let clock = 0;

  return {
    set({ on, detail }) {
      if (detail) rows = Math.max(16, Math.min(80, Math.round(detail)));
      if (on === undefined || on === isOn) return;
      isOn = on;
      since = FRAME_S;
      layer.style.display = on ? 'block' : 'none';
      canvas.style.opacity = on ? '0' : ''; // it still gets the clicks
    },
    /** Call right after the 3D picture is drawn, before the browser clears it. */
    draw(dt, isTyping) {
      since += dt;
      clock += dt;
      if (!isOn || since < FRAME_S) return;
      since = 0;
      const { width, height } = canvas;
      if (!width || !height) return;
      if (layer.width !== width || layer.height !== height) {
        layer.width = width;
        layer.height = height;
      }
      const tall = height / rows;
      const columns = Math.max(8, Math.round((width / tall) * 2));
      const wide = width / columns;
      const { glyphs, colors } = convert(canvas, columns, rows);
      ctx.clearRect(0, 0, width, height);
      ctx.font = `${tall * 0.88}px ${FONT}`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      const at = Math.floor(clock * 4);
      for (let cell = 0; cell < glyphs.length; cell++) {
        const x = cell % columns;
        const y = (cell - x) / columns;
        let glyph = glyphs[cell];
        let [r, g, b] = colors.subarray(cell * 3, cell * 3 + 3);
        if (isTyping && y === rows - 1) {
          // What she types runs along the bottom.
          glyph = (at + x) % 9 === 0 ? ' ' : TYPED[((at + x) * 7) % TYPED.length];
          [r, g, b] = [0x9b, 0xe2, 0x8c];
        } else if (glyph !== ' ' && isLight(r, g, b)) {
          ctx.fillStyle = `rgb(${r * 0.86},${g * 0.86},${b * 0.86})`;
          const left = Math.floor(x * wide);
          const top = Math.floor(y * tall);
          ctx.fillRect(left, top, Math.ceil((x + 1) * wide) - left, Math.ceil((y + 1) * tall) - top);
          continue;
        }
        if (glyph === ' ') continue;
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillText(glyph, (x + 0.5) * wide, (y + 0.5) * tall);
      }
    },
    dispose() {
      canvas.style.opacity = '';
      layer.remove();
    },
  };
}

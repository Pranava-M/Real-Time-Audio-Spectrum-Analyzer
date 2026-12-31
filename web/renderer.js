/* Draws the analyzer screen on a canvas, laid out like the TFT: coloured bars with peak-hold
 * dots, or an oscilloscope trace. */
(function () {
  'use strict';

  const DB_FLOOR = -75;
  const DB_CEIL = -15;
  const GREEN_TOP = 0.6;
  const YELLOW_TOP = 0.85;
  /* Firmware speeds (6 px, 18 frames and 2 px of a 180 px plot at 32 ms per frame) per second. */
  const BAR_FALL = 6 / 180 / 0.032;
  const PEAK_HOLD = 18 * 0.032;
  const PEAK_FALL = 2 / 180 / 0.032;
  const WAVE_SECONDS = 0.02;

  const COLORS = {
    screen: '#05080a', grid: '#22303a', label: '#93a4ae',
    green: '#2ee66b', yellow: '#ffd83d', red: '#ff4d3d', peak: '#f4f8fa', wave: '#4fdcff',
  };
  const FREQ_LABELS = [[100, '100'], [200, '200'], [500, '500'], [1000, '1k'],
    [2000, '2k'], [4000, '4k'], [8000, '8k']];

  /* First rising zero crossing that leaves room for a whole trace, so the wave stands still. */
  function findTrigger(samples, count) {
    let mean = 0;
    for (const s of samples) mean += s;
    mean /= samples.length;
    for (let i = 1; i + count <= samples.length; i++) {
      if (samples[i - 1] < mean && samples[i] >= mean) return i;
    }
    return 0;
  }

  class Renderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.reset(0);
    }

    reset(bars) {
      this.heights = new Float32Array(bars);
      this.peaks = new Float32Array(bars);
      this.held = new Float32Array(bars);
    }

    /* Move bars toward a new result. dt is seconds since the last frame. */
    update(barDb, gainDb, dt) {
      if (this.heights.length !== barDb.length) this.reset(barDb.length);
      for (let b = 0; b < barDb.length; b++) {
        const target = Math.max(0, Math.min(1, (barDb[b] + gainDb - DB_FLOOR) / (DB_CEIL - DB_FLOOR)));
        this.heights[b] = Math.max(target, this.heights[b] - BAR_FALL * dt);
        if (this.heights[b] >= this.peaks[b]) {
          this.peaks[b] = this.heights[b];
          this.held[b] = 0;
        } else if ((this.held[b] += dt) > PEAK_HOLD) {
          this.peaks[b] = Math.max(this.heights[b], this.peaks[b] - PEAK_FALL * dt);
        }
      }
    }

    /* view: { mode, grid, gainDb }, analyzer: SpectrumAnalyzer or null, samples: Float32Array or null */
    draw(view, analyzer, samples) {
      const { canvas, ctx } = this;
      const scale = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
      }
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.fillStyle = COLORS.screen;
      ctx.fillRect(0, 0, w, h);

      const plot = { x: 40, y: 12, w: w - 52, h: h - 40 };
      ctx.font = '12px ui-monospace, Consolas, monospace';
      if (view.mode === 'wave') this._wave(plot, view, analyzer, samples);
      else this._bars(plot, view, analyzer);
    }

    _line(x0, y0, x1, y1) {
      const { ctx } = this;
      ctx.strokeStyle = COLORS.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    _label(text, x, y, align) {
      const { ctx } = this;
      ctx.fillStyle = COLORS.label;
      ctx.textAlign = align;
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x, y);
    }

    _bars(p, view, analyzer) {
      const { ctx } = this;
      for (let db = DB_CEIL; db >= DB_FLOOR; db -= 15) {
        const y = Math.round(p.y + ((DB_CEIL - db) / (DB_CEIL - DB_FLOOR)) * p.h) + 0.5;
        if (view.grid) this._line(p.x, y, p.x + p.w, y);
        this._label(String(db - view.gainDb), p.x - 8, y, 'right');
      }

      const slot = p.w / this.heights.length;
      const width = Math.max(1, slot * 0.8);
      const bottom = p.y + p.h;
      const bands = [[0, GREEN_TOP, COLORS.green], [GREEN_TOP, YELLOW_TOP, COLORS.yellow],
        [YELLOW_TOP, 1, COLORS.red]];
      for (let b = 0; b < this.heights.length; b++) {
        const x = p.x + b * slot + (slot - width) / 2;
        for (const [from, to, color] of bands) {
          const top = Math.min(this.heights[b], to);
          if (top <= from) break;
          ctx.fillStyle = color;
          ctx.fillRect(x, bottom - top * p.h, width, (top - from) * p.h);
        }
        if (this.peaks[b] > 0) {
          ctx.fillStyle = COLORS.peak;
          ctx.fillRect(x, bottom - this.peaks[b] * p.h - 2, width, 2);
        }
      }

      if (!analyzer) return;
      let lastEnd = -Infinity;
      for (const [hz, text] of FREQ_LABELS) {
        const x = p.x + (analyzer.barForHz(hz) + 0.5) * slot;
        const half = ctx.measureText(text).width / 2;
        if (x - half < lastEnd + 6) continue;
        this._label(text, x, bottom + 16, 'center');
        lastEnd = x + half;
      }
    }

    _wave(p, view, analyzer, samples) {
      const { ctx } = this;
      const middle = p.y + p.h / 2;
      for (let i = 0; i <= 4; i++) {
        const x = Math.round(p.x + (i / 4) * p.w) + 0.5;
        if (view.grid) this._line(x, p.y, x, p.y + p.h);
        this._label(`${i * 5} ms`, x, p.y + p.h + 16, i === 4 ? 'right' : 'center');
      }
      if (view.grid) this._line(p.x, middle, p.x + p.w, middle);
      if (!samples || !analyzer) return;

      const count = Math.round(WAVE_SECONDS * analyzer.sampleRate);
      const start = findTrigger(samples, count);
      const gain = Math.pow(10, view.gainDb / 20);
      ctx.strokeStyle = COLORS.wave;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const v = Math.max(-1, Math.min(1, samples[start + i] * gain));
        ctx.lineTo(p.x + (i / (count - 1)) * p.w, middle - (v * p.h) / 2);
      }
      ctx.stroke();
    }
  }

  window.Renderer = Renderer;
})();

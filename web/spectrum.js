/* Signal processing for the browser analyzer: a port of the firmware's spectrum.c.
 *
 * Same steps as the STM32: remove DC, Hann window, radix-2 FFT, strongest bin per logarithmic
 * bar, parabolic peak interpolation. The FFT size and sample rate are parameters because a
 * browser records at the sound card's rate (usually 44.1 or 48 kHz) instead of 16 kHz.
 * With fftSize 512 and sampleRate 16000 the bar layout matches the firmware's.
 *
 * Samples are floats where +/-1 is full scale. No DOM or Web Audio in here, so Node can test it.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Spectrum = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MIN_HZ = 31.25;
  const MAX_HZ = 8000;
  const CLIP_LEVEL = 1 - 5 / 2048; // the firmware flags the outermost 4 to 5 ADC counts

  /* bars + 1 bin indices; bar b covers bins [edges[b], edges[b + 1]). */
  function barEdges(bars, fftSize, sampleRate) {
    const binHz = sampleRate / fftSize;
    const first = Math.max(1, Math.round(MIN_HZ / binHz));
    const last = Math.min(fftSize / 2, Math.round(MAX_HZ / binHz));
    if (last - first < bars) throw new RangeError('fftSize is too small for this many bars');
    const edges = [first];
    for (let b = 1; b < bars; b++) {
      const e = Math.floor(first * Math.pow(last / first, b / bars) + 0.5);
      edges.push(Math.max(e, edges[b - 1] + 1)); // at least one bin per bar
    }
    edges.push(last);
    return edges;
  }

  class SpectrumAnalyzer {
    constructor({ fftSize = 512, sampleRate = 16000, bars = 32 } = {}) {
      if (fftSize < 4 || (fftSize & (fftSize - 1)) !== 0) {
        throw new RangeError('fftSize must be a power of two');
      }
      this.fftSize = fftSize;
      this.sampleRate = sampleRate;

      const n = fftSize;
      const bits = Math.log2(n);
      this._re = new Float64Array(n);
      this._im = new Float64Array(n);
      this._power = new Float64Array(n / 2);
      this._window = new Float64Array(n);
      this._cos = new Float64Array(n / 2);
      this._sin = new Float64Array(n / 2);
      this._rev = new Uint32Array(n);
      for (let i = 0; i < n; i++) {
        let r = 0;
        for (let k = 0; k < bits; k++) r = (r << 1) | ((i >> k) & 1);
        this._rev[i] = r;
        this._window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
      }
      for (let i = 0; i < n / 2; i++) {
        this._cos[i] = Math.cos((2 * Math.PI * i) / n);
        this._sin[i] = -Math.sin((2 * Math.PI * i) / n);
      }
      this.setBars(bars);
    }

    setBars(bars) {
      this.edges = barEdges(bars, this.fftSize, this.sampleRate);
      this.bars = bars;
    }

    /* Bar that shows a frequency, or -1 if it is outside the plot. 8 kHz is the last bar's top. */
    barForHz(hz) {
      const bin = Math.round((hz * this.fftSize) / this.sampleRate);
      if (bin === this.edges[this.bars]) return this.bars - 1;
      for (let b = 0; b < this.bars; b++) {
        if (bin >= this.edges[b] && bin < this.edges[b + 1]) return b;
      }
      return -1;
    }

    _fft() {
      const { _re: re, _im: im, _cos: cos, _sin: sin, fftSize: n } = this;
      for (let len = 2; len <= n; len <<= 1) {
        const half = len >> 1;
        const step = n / len;
        for (let i = 0; i < n; i += len) {
          for (let j = 0; j < half; j++) {
            const wr = cos[j * step];
            const wi = sin[j * step];
            const u = i + j;
            const v = u + half;
            const tr = re[v] * wr - im[v] * wi;
            const ti = re[v] * wi + im[v] * wr;
            re[v] = re[u] - tr;
            im[v] = im[u] - ti;
            re[u] += tr;
            im[u] += ti;
          }
        }
      }
    }

    /* samples: fftSize floats. Levels are in dBFS, where 0 dBFS is a full-scale sine. */
    analyze(samples) {
      const n = this.fftSize;
      if (samples.length !== n) throw new RangeError(`expected ${n} samples`);

      let sum = 0;
      let weighted = 0;
      let clipped = false;
      for (let i = 0; i < n; i++) {
        sum += samples[i];
        weighted += samples[i] * this._window[i];
        if (Math.abs(samples[i]) >= CLIP_LEVEL) clipped = true;
      }
      const mean = sum / n;
      /* Unlike the firmware, take the DC out of the windowed block. The plain mean of a partial
       * cycle leaves some behind, which leaks into bin 1 and lights the lowest bar. */
      const windowMean = weighted / (n / 2); // the Hann window sums to n / 2

      let squares = 0;
      for (let i = 0; i < n; i++) {
        const v = samples[i] - mean;
        squares += v * v;
        this._re[this._rev[i]] = (samples[i] - windowMean) * this._window[i];
      }
      this._im.fill(0);
      this._fft();

      const ref = (n / 4) * (n / 4); // full-scale sine on an exact bin, Hann window
      const toDb = (p) => 10 * Math.log10(p / ref + 1e-12);
      const power = this._power;
      for (let k = 0; k < n / 2; k++) power[k] = this._re[k] ** 2 + this._im[k] ** 2;

      const barDb = new Float32Array(this.bars);
      for (let b = 0; b < this.bars; b++) {
        let max = 0;
        for (let k = this.edges[b]; k < this.edges[b + 1]; k++) max = Math.max(max, power[k]);
        barDb[b] = toDb(max);
      }

      const end = Math.min(this.edges[this.bars], n / 2 - 1);
      let best = 2;
      for (let k = 3; k < end; k++) if (power[k] > power[best]) best = k;
      const left = toDb(power[best - 1]);
      const peakDb = toDb(power[best]);
      const right = toDb(power[best + 1]);
      const curve = left - 2 * peakDb + right;
      let shift = curve < -1e-6 ? (0.5 * (left - right)) / curve : 0;
      shift = Math.max(-0.5, Math.min(0.5, shift));

      const rmsDbfs = 20 * Math.log10(Math.sqrt(squares / n) * Math.SQRT2 + 1e-9);
      const levelPct = Math.round(Math.max(0, Math.min(100, ((rmsDbfs + 60) * 100) / 60)));

      return {
        barDb,
        peakHz: ((best + shift) * this.sampleRate) / n,
        peakDb,
        rmsDbfs,
        levelPct,
        clipped,
      };
    }
  }

  return { SpectrumAnalyzer, barEdges, MIN_HZ, MAX_HZ };
});

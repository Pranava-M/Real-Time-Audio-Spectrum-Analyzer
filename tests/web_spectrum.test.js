/* Tests for web/spectrum.js, mirroring tests/spectrum_test.c. Run with: node --test tests/*.test.js */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SpectrumAnalyzer, barEdges } = require('../web/spectrum.js');

const SETUPS = [
  { fftSize: 512, sampleRate: 16000 }, // the firmware
  { fftSize: 2048, sampleRate: 44100 },
  { fftSize: 2048, sampleRate: 48000 },
];

function tone({ fftSize, sampleRate }, hz, amp, offset = 0) {
  return Float32Array.from({ length: fftSize }, (_, i) =>
    Math.max(-1, Math.min(1, offset + amp * Math.sin((2 * Math.PI * hz * i) / sampleRate))));
}

test('the firmware setup gives the firmware bar layout', () => {
  // floor(256^(b/8) + 0.5) for 8 bars over bins 1..256
  assert.deepEqual(barEdges(8, 512, 16000), [1, 2, 4, 8, 16, 32, 64, 128, 256]);
});

for (const setup of SETUPS) {
  const name = `${setup.fftSize} points at ${setup.sampleRate} Hz`;

  test(`${name}: every layout is contiguous with no empty bar`, () => {
    for (const bars of [8, 16, 32]) {
      const edges = barEdges(bars, setup.fftSize, setup.sampleRate);
      assert.equal(edges.length, bars + 1);
      for (let b = 0; b < bars; b++) assert.ok(edges[b + 1] > edges[b], `bar ${b} of ${bars}`);
    }
  });

  test(`${name}: tones land in the right bar at the right frequency`, () => {
    const analyzer = new SpectrumAnalyzer(setup);
    for (const hz of [80, 250, 440, 997, 1000, 3000, 7000, 7900]) {
      const r = analyzer.analyze(tone(setup, hz, 0.88));
      assert.ok(Math.abs(r.peakHz - hz) <= 25, `${hz} Hz read as ${r.peakHz}`);
      assert.equal(r.barDb.indexOf(Math.max(...r.barDb)), analyzer.barForHz(hz), `${hz} Hz bar`);
      assert.equal(r.clipped, false);
    }
  });
}

test('levels are relative to a full-scale sine', () => {
  const analyzer = new SpectrumAnalyzer(SETUPS[0]);
  const r = analyzer.analyze(tone(SETUPS[0], 1000, 0.5));
  assert.ok(Math.abs(r.peakDb + 6.02) < 0.05, `peak ${r.peakDb}`);
  assert.ok(Math.abs(r.rmsDbfs + 6.02) < 0.05, `rms ${r.rmsDbfs}`);
  assert.equal(r.levelPct, 90);
});

test('DC offset is removed', () => {
  const r = new SpectrumAnalyzer(SETUPS[0]).analyze(tone(SETUPS[0], 997, 0.4, 0.3));
  assert.ok(Math.abs(r.peakHz - 997) <= 20);
});

test('a tone that does not fit the block leaves the lowest bar dark', () => {
  const setup = SETUPS[1];
  const r = new SpectrumAnalyzer(setup).analyze(tone(setup, 440, 0.5));
  assert.ok(r.barDb[0] < -75, `lowest bar ${r.barDb[0]} dB`);
});

test('overdriven input is flagged as clipped', () => {
  assert.equal(new SpectrumAnalyzer(SETUPS[0]).analyze(tone(SETUPS[0], 1000, 1.2)).clipped, true);
});

test('silence gives finite values and a zero level', () => {
  const r = new SpectrumAnalyzer(SETUPS[0]).analyze(new Float32Array(512));
  assert.equal(r.levelPct, 0);
  assert.equal(r.clipped, false);
  for (const v of [r.peakHz, r.peakDb, r.rmsDbfs, ...r.barDb]) assert.ok(Number.isFinite(v));
});

test('invalid setups are rejected', () => {
  assert.throws(() => new SpectrumAnalyzer({ fftSize: 500 }), RangeError);
  assert.throws(() => barEdges(32, 32, 16000), RangeError);
  assert.throws(() => new SpectrumAnalyzer().analyze(new Float32Array(10)), RangeError);
});

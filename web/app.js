/* Connects the page controls, the audio source, the analysis and the screen. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const renderer = new Renderer($('screen'));
  const view = { mode: 'bars', grid: true, gainDb: 0, bars: 32, paused: false };
  const GAIN_MIN = -12;
  const GAIN_MAX = 24;

  let context = null;
  let analyser = null;
  let analyzer = null;
  let samples = null;
  let source = null;
  let sourceName = null;
  let request = 0; // a newer start or stop cancels one still waiting for permission or decoding
  let lastFrame = 0;

  async function openContext() {
    if (!context) {
      context = new AudioContext();
      /* Bins no wider than the firmware's 31.25 Hz, whatever the sound card's rate. */
      let fftSize = 512;
      while (context.sampleRate / fftSize > 31.25) fftSize *= 2;
      analyser = context.createAnalyser();
      analyser.fftSize = fftSize;
      samples = new Float32Array(fftSize);
      analyzer = new Spectrum.SpectrumAnalyzer({ fftSize, sampleRate: context.sampleRate, bars: view.bars });
      $('setup').textContent = `${fftSize}-point FFT at ${context.sampleRate / 1000} kHz, ` +
        `${(context.sampleRate / fftSize).toFixed(1)} Hz per bin`;
    }
    await context.resume();
  }

  function stop(message = 'Stopped. Choose a source to start again.') {
    request++;
    if (source) source.stop();
    source = null;
    sourceName = null;
    renderer.reset(view.bars);
    showReadouts(null);
    setStatus(message);
    syncControls();
  }

  async function start(name, open, runningText) {
    stop('Starting…');
    const mine = request;
    try {
      await openContext();
      const opened = await open();
      if (mine !== request) {
        opened.stop();
        return;
      }
      source = opened;
      sourceName = name;
      source.node.connect(analyser);
      view.paused = false;
      setStatus(runningText);
      syncControls();
    } catch (error) {
      if (mine !== request) return;
      const messages = {
        NotAllowedError: 'Microphone access is blocked. Allow it in the address bar, then try again.',
        NotFoundError: 'No microphone was found. Plug one in, or try the test tone.',
      };
      stop(messages[error.name] || error.message);
      $('status').classList.add('error');
    }
  }

  function setStatus(text) {
    $('status').textContent = text;
    $('status').classList.remove('error');
  }

  function showReadouts(result) {
    const heard = result && result.levelPct > 0;
    $('peak').textContent = heard ? `${Math.round(result.peakHz)} Hz` : '– Hz';
    $('level').textContent = result ? `${result.levelPct} %` : '– %';
    $('dbfs').textContent = heard ? `${result.rmsDbfs.toFixed(1)} dBFS` : '– dBFS';
    $('clip').classList.toggle('on', Boolean(result && result.clipped));
  }

  function syncControls() {
    for (const name of ['mic', 'tone', 'file']) {
      $(name).setAttribute('aria-pressed', String(sourceName === name));
    }
    $('stop').disabled = !source;
    $('pause').disabled = !source;
    $('pause').textContent = view.paused ? 'Resume' : 'Pause';
    $('tone-row').hidden = sourceName !== 'tone';
    $('mode').textContent = view.mode === 'bars' ? 'Show waveform' : 'Show bars';
    $('grid').setAttribute('aria-pressed', String(view.grid));
    $('gain').textContent = `${view.gainDb > 0 ? '+' : ''}${view.gainDb} dB`;
    $('gain-down').disabled = view.gainDb <= GAIN_MIN;
    $('gain-up').disabled = view.gainDb >= GAIN_MAX;
  }

  const actions = {
    mode() { view.mode = view.mode === 'bars' ? 'wave' : 'bars'; },
    grid() { view.grid = !view.grid; },
    pause() { if (source) view.paused = !view.paused; },
    'gain-up'() { view.gainDb = Math.min(GAIN_MAX, view.gainDb + 6); },
    'gain-down'() { view.gainDb = Math.max(GAIN_MIN, view.gainDb - 6); },
  };
  function act(name) {
    actions[name]();
    syncControls();
  }
  for (const name of Object.keys(actions)) $(name).addEventListener('click', () => act(name));

  $('mic').addEventListener('click', () =>
    start('mic', () => Sources.openMicrophone(context), 'Listening to the microphone.'));
  $('tone').addEventListener('click', () =>
    start('tone', () => Sources.openTone(context, Number($('tone-hz').value)),
      'Analysing a test tone. It is not played through the speakers.'));
  $('file').addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', (event) => {
    const file = event.target.files[0];
    event.target.value = ''; // so the same file can be chosen again
    if (!file) return;
    start('file', () => Sources.openFile(context, file, () => stop(`"${file.name}" finished.`)),
      `Playing "${file.name}".`);
  });
  $('stop').addEventListener('click', () => stop());
  $('tone-hz').addEventListener('input', (event) => {
    $('tone-value').textContent = `${event.target.value} Hz`;
    if (sourceName === 'tone') source.setHz(Number(event.target.value));
  });
  $('bars').addEventListener('change', (event) => {
    view.bars = Number(event.target.value);
    if (analyzer) analyzer.setBars(view.bars);
    renderer.reset(view.bars);
  });

  /* Same keys as the firmware's Bluetooth commands. */
  const KEYS = { m: 'mode', p: 'pause', g: 'grid', '+': 'gain-up', '=': 'gain-up', '-': 'gain-down' };
  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.target.matches('select')) return;
    const name = KEYS[event.key.toLowerCase()];
    if (name) act(name);
  });

  function frame(now) {
    const dt = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    if (source && !view.paused) {
      analyser.getFloatTimeDomainData(samples);
      const result = analyzer.analyze(samples);
      renderer.update(result.barDb, view.gainDb, dt);
      showReadouts(result);
    }
    renderer.draw(view, analyzer, source ? samples : null);
    requestAnimationFrame(frame);
  }

  renderer.reset(view.bars);
  syncControls();
  requestAnimationFrame(frame);
})();

/* Audio inputs. Each open*() returns { node, stop } where node feeds the analyser. */
(function () {
  'use strict';

  async function openMicrophone(context) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('This page needs https:// or localhost to use the microphone.');
    }
    /* Voice-call processing would reshape the spectrum, so ask for the raw signal. */
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const node = context.createMediaStreamSource(stream);
    return {
      node, // not connected to the speakers, which would feed back
      stop() {
        node.disconnect();
        stream.getTracks().forEach((track) => track.stop());
      },
    };
  }

  /* A sine at -12 dBFS that is analysed but not played. */
  function openTone(context, hz) {
    const oscillator = context.createOscillator();
    const node = context.createGain();
    oscillator.frequency.value = hz;
    node.gain.value = 0.25;
    oscillator.connect(node);
    oscillator.start();
    return {
      node,
      setHz(value) { oscillator.frequency.value = value; },
      stop() {
        oscillator.stop();
        node.disconnect();
      },
    };
  }

  async function openFile(context, file, onEnded) {
    let buffer;
    try {
      buffer = await context.decodeAudioData(await file.arrayBuffer());
    } catch {
      throw new Error(`The browser could not read "${file.name}" as audio.`);
    }
    const node = context.createBufferSource();
    node.buffer = buffer;
    node.onended = onEnded;
    node.connect(context.destination);
    node.start();
    return {
      node,
      stop() {
        node.onended = null;
        node.stop();
        node.disconnect();
      },
    };
  }

  window.Sources = { openMicrophone, openTone, openFile };
})();

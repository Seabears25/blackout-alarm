'use strict';
/* Super loud annoying alarm sounds, generated with WebAudio. No audio files. */
(function () {
  const PATTERNS = [
    { id: 'siren', name: '🚨 Air-Raid Siren' },
    { id: 'beeps', name: '📟 Beep Barrage' },
    { id: 'klaxon', name: '📢 Dual-Tone Klaxon' },
    { id: 'chirps', name: '🐦 Descending Chirps' },
  ];

  let ctx = null;
  let master = null;
  let nodes = [];
  let timers = [];
  let playing = false;

  function ensureContext() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -6;
      comp.knee.value = 0;
      comp.ratio.value = 20;
      comp.attack.value = 0.001;
      comp.release.value = 0.08;
      master = ctx.createGain();
      master.gain.value = 0;
      master.connect(comp);
      comp.connect(ctx.destination);
    }
    return ctx;
  }

  function osc(type, freq) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.value = 1;
    o.connect(g);
    g.connect(master);
    o.start();
    nodes.push(o, g);
    return { o, g };
  }

  function every(ms, fn) {
    fn();
    timers.push(setInterval(fn, ms));
  }

  const builders = {
    siren() {
      // Two detuned saws sweeping 600<->1600 Hz, classic air-raid wail.
      for (const detune of [0, 7]) {
        const { o } = osc('sawtooth', 600);
        o.detune.value = detune;
        const sweep = () => {
          const t = ctx.currentTime;
          o.frequency.cancelScheduledValues(t);
          o.frequency.setValueAtTime(600, t);
          o.frequency.exponentialRampToValueAtTime(1600, t + 1.4);
          o.frequency.exponentialRampToValueAtTime(600, t + 2.8);
        };
        every(2800, sweep);
      }
    },
    beeps() {
      // Rapid square-wave beep barrage: 4 fast beeps, short gap, repeat.
      const { o, g } = osc('square', 1568);
      g.gain.value = 0;
      every(900, () => {
        const t = ctx.currentTime;
        for (let i = 0; i < 4; i += 1) {
          const start = t + i * 0.18;
          g.gain.setValueAtTime(1, start);
          g.gain.setValueAtTime(0, start + 0.11);
        }
      });
      void o;
    },
    klaxon() {
      // Alternating dual-tone klaxon, two squares trading places.
      const a = osc('square', 740);
      const b = osc('square', 988);
      let flip = false;
      every(420, () => {
        flip = !flip;
        const t = ctx.currentTime;
        a.g.gain.setValueAtTime(flip ? 1 : 0, t);
        b.g.gain.setValueAtTime(flip ? 0 : 1, t);
      });
    },
    chirps() {
      // Descending alarm chirps, three drops then repeat.
      const { o, g } = osc('triangle', 2400);
      g.gain.value = 0;
      every(1500, () => {
        const t = ctx.currentTime;
        for (let i = 0; i < 3; i += 1) {
          const start = t + i * 0.45;
          o.frequency.setValueAtTime(2400, start);
          o.frequency.exponentialRampToValueAtTime(900, start + 0.32);
          g.gain.setValueAtTime(1, start);
          g.gain.setValueAtTime(0, start + 0.36);
        }
      });
    },
  };

  async function start(patternId, volume01, escalate) {
    stop();
    ensureContext();
    if (ctx.state === 'suspended') await ctx.resume();
    const target = Math.min(1, Math.max(0.05, volume01)) * 1.6; // hot into the limiter = loud, not clipped silent
    const t = ctx.currentTime;
    master.gain.cancelScheduledValues(t);
    if (escalate) {
      master.gain.setValueAtTime(target * 0.35, t);
      master.gain.linearRampToValueAtTime(target, t + 30);
    } else {
      master.gain.setValueAtTime(target, t);
    }
    (builders[patternId] || builders.siren)();
    playing = true;
  }

  function setVolume(volume01) {
    if (!ctx || !master || !playing) return;
    const target = Math.min(1, Math.max(0.05, volume01)) * 1.6;
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setValueAtTime(target, ctx.currentTime);
  }

  function stop() {
    for (const id of timers) clearInterval(id);
    timers = [];
    for (const node of nodes) {
      try { if (node.stop) node.stop(); } catch (e) { /* already stopped */ }
      try { node.disconnect(); } catch (e) { /* already gone */ }
    }
    nodes = [];
    if (master && ctx) master.gain.setValueAtTime(0, ctx.currentTime);
    playing = false;
  }

  window.AlarmSounds = { PATTERNS, start, stop, setVolume, isPlaying: () => playing };
})();

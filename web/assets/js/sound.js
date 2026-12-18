// Sound for the landing hero, synthesised with Web Audio (no audio files): a cinematic swell, the "cring cring" of
// mined coins and the low rush of the GPU fans. Browsers allow audio only after the visitor interacts with the page,
// so nothing plays before the first click, tap or key press. The mute button's choice is remembered.

const KEY = 'offminer:sound';
const LEVEL = 0.8;
let ctx = null;
let master = null;
let hum = null;
let unlocked = false;
let wantHum = false;
let unlockEvent = null;
const listeners = new Set();
const unlockers = new Set();

export const soundOn = () => {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
};
export const isUnlocked = () => unlocked;
/// The event that unlocked audio, so a click on the sound button that also unlocked it is not read as "mute".
export const unlockedBy = () => unlockEvent;
export const onSound = (fn) => (listeners.add(fn), fn(soundOn()));
export const onUnlock = (fn) => (unlocked ? fn() : unlockers.add(fn));

function ready() {
  if (!unlocked) return null;
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    master = ctx.createGain();
    master.gain.value = soundOn() ? LEVEL : 0;
    master.connect(comp).connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function noiseBuffer(seconds) {
  const b = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate);
  const d = b.getChannelData(0);
  let last = 0;
  for (let i = 0; i < d.length; i++) {
    const white = Math.random() * 2 - 1;
    last = (last + 0.04 * white) / 1.04; // brownish: warmer than white noise
    d[i] = last * 3.2 + white * 0.08;
  }
  return b;
}

function env(gain, t, attack, peak, hold, release) {
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(peak, t + attack);
  gain.gain.setValueAtTime(peak, t + attack + hold);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + attack + hold + release);
}

/// The power-up: a sub swell and a rising rush of air into a deep impact, with a wide minor chord ringing out.
export function swell() {
  if (!soundOn() || !ready()) return;
  const t = ctx.currentTime + 0.02;

  const sub = ctx.createOscillator();
  const subG = ctx.createGain();
  sub.frequency.setValueAtTime(42, t);
  sub.frequency.exponentialRampToValueAtTime(55, t + 1.3);
  env(subG, t, 1.2, 0.55, 0.2, 2.4);
  sub.connect(subG).connect(master);
  sub.start(t);
  sub.stop(t + 4.2);

  const riser = ctx.createBufferSource();
  riser.buffer = noiseBuffer(1.6);
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = 1.4;
  bp.frequency.setValueAtTime(300, t);
  bp.frequency.exponentialRampToValueAtTime(5200, t + 1.25);
  const riserG = ctx.createGain();
  env(riserG, t, 1.2, 0.35, 0, 0.12);
  riser.connect(bp).connect(riserG).connect(master);
  riser.start(t);

  const hit = t + 1.3;
  const boom = ctx.createOscillator();
  const boomG = ctx.createGain();
  boom.frequency.setValueAtTime(150, hit);
  boom.frequency.exponentialRampToValueAtTime(34, hit + 0.7);
  env(boomG, hit, 0.005, 0.95, 0.05, 1.3);
  boom.connect(boomG).connect(master);
  boom.start(hit);
  boom.stop(hit + 1.6);

  const crack = ctx.createBufferSource();
  crack.buffer = noiseBuffer(1);
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(2400, hit);
  lp.frequency.exponentialRampToValueAtTime(180, hit + 0.8);
  const crackG = ctx.createGain();
  env(crackG, hit, 0.004, 0.6, 0.02, 0.8);
  crack.connect(lp).connect(crackG).connect(master);
  crack.start(hit);

  const pad = ctx.createBiquadFilter();
  pad.type = 'lowpass';
  pad.frequency.setValueAtTime(2600, hit);
  pad.frequency.exponentialRampToValueAtTime(420, hit + 3.2);
  const padG = ctx.createGain();
  env(padG, hit, 0.03, 0.12, 0.4, 3);
  pad.connect(padG).connect(master);
  for (const f of [110, 164.81, 220, 261.63, 329.63]) {
    for (const detune of [-7, 7]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.detune.value = detune;
      o.connect(pad);
      o.start(hit);
      o.stop(hit + 3.6);
    }
  }
}

/// A mined coin: two bright metallic pings, "cring cring", a little different every time.
export function cring(strength = 1) {
  if (!soundOn() || !ready()) return;
  const base = ctx.currentTime + 0.01;
  const pitch = 1 + (Math.random() - 0.5) * 0.08;
  for (const [dt, mul, vol] of [[0, 1, 1], [0.085, 1.12, 0.72]]) {
    const t = base + dt;
    const g = ctx.createGain();
    env(g, t, 0.002, 0.15 * strength * vol, 0.01, 0.42);
    g.connect(master);
    for (const [f, a] of [[2637, 1], [3951, 0.55], [5274, 0.3], [6644, 0.18]]) {
      const o = ctx.createOscillator();
      const og = ctx.createGain();
      o.frequency.value = f * pitch * mul;
      og.gain.value = a;
      o.connect(og).connect(g);
      o.start(t);
      o.stop(t + 0.5);
    }
    const click = ctx.createBufferSource();
    click.buffer = noiseBuffer(0.05);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 6000;
    const cg = ctx.createGain();
    env(cg, t, 0.001, 0.12 * strength * vol, 0, 0.03);
    click.connect(hp).connect(cg).connect(master);
    click.start(t);
  }
}

function startHum() {
  if (hum || !soundOn() || !ready()) return;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(4);
  src.loop = true;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 900;
  const peak = ctx.createBiquadFilter();
  peak.type = 'peaking';
  peak.frequency.value = 190;
  peak.gain.value = 8;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, ctx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.04, ctx.currentTime + 1.5);
  src.connect(lp).connect(peak).connect(g).connect(master);
  src.start();
  hum = { src, g };
}

function stopHum() {
  if (!hum) return;
  const { src, g } = hum;
  hum = null;
  g.gain.cancelScheduledValues(ctx.currentTime);
  g.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.2);
  src.stop(ctx.currentTime + 1);
}

/// The fans' rush plays only while the hero is on screen.
export function setHum(on) {
  wantHum = on;
  if (on) startHum();
  else stopHum();
}

export function setSound(on) {
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off');
  } catch {}
  unlocked = true; // called from a click
  if (ready()) master.gain.setTargetAtTime(on ? LEVEL : 0, ctx.currentTime, 0.04);
  if (on && wantHum) startHum();
  if (!on) stopHum();
  listeners.forEach((fn) => fn(on));
}

function unlock(e) {
  if (unlocked) return;
  unlocked = true;
  unlockEvent = e;
  for (const type of ['click', 'keydown', 'touchend']) removeEventListener(type, unlock, true);
  if (soundOn() && wantHum) startHum();
  unlockers.forEach((fn) => fn());
  unlockers.clear();
}
for (const type of ['click', 'keydown', 'touchend']) addEventListener(type, unlock, true);

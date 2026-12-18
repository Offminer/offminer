// Sound for the site, synthesised with Web Audio (no audio files): a cinematic swell, the "cring cring" of mined
// coins and the low rush of the GPU fans on the landing hero; the wheel's pegs, its spin and the strike jingles on
// the terminal. Browsers allow audio only after the visitor interacts with the page,
// so nothing plays before the first click, tap or key press. The mute button's choice is remembered.

const KEY = 'offminer:sound';
const LEVEL = 0.8;
let ctx = null;
let master = null;
let hum = null;
let spin = null;
let clickBuf = null;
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

// ------------------------------------------------------------------ the terminal's wheel

/// One peg of the wheel passing the pointer: a dry, woody click with a little pitched snap. Louder and higher when
/// the wheel is fast, softer as it slows.
export function tick(strength = 1) {
  if (!soundOn() || !ready()) return;
  const t = ctx.currentTime + 0.004;
  clickBuf ||= noiseBuffer(0.06);
  const src = ctx.createBufferSource();
  src.buffer = clickBuf;
  src.playbackRate.value = 0.9 + Math.random() * 0.25;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = 2.5;
  bp.frequency.value = 2000 + Math.random() * 500;
  const g = ctx.createGain();
  env(g, t, 0.001, 1.1 * strength, 0, 0.04);
  src.connect(bp).connect(g).connect(master);
  src.start(t);

  const o = ctx.createOscillator();
  o.type = 'triangle';
  o.frequency.setValueAtTime(1500 + 500 * strength + Math.random() * 120, t);
  o.frequency.exponentialRampToValueAtTime(620, t + 0.03);
  const og = ctx.createGain();
  env(og, t, 0.001, 0.22 * strength, 0, 0.035);
  o.connect(og).connect(master);
  o.start(t);
  o.stop(t + 0.06);
}

/// The wheel's rush of air, following its speed in degrees per second. It starts when the wheel is fast and fades
/// out when it is slow.
export function setSpin(speed) {
  if (!soundOn() || !ready()) return;
  const level = Math.max(0, Math.min(1, (speed - 40) / 900));
  if (!spin) {
    if (level <= 0) return;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer(3);
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 0.9;
    const g = ctx.createGain();
    g.gain.value = 0.0001;
    src.connect(bp).connect(g).connect(master);
    src.start();
    spin = { src, bp, g, quiet: 0 };
  }
  const now = ctx.currentTime;
  spin.g.gain.setTargetAtTime(level > 0 ? 0.06 + 0.4 * level : 0.0001, now, 0.08);
  spin.bp.frequency.setTargetAtTime(350 + 2600 * level, now, 0.08);
  if (level > 0) spin.quiet = now;
  else if (now - spin.quiet > 1.5) {
    spin.src.stop(now + 0.3);
    spin = null;
  }
}

/// A short countdown blip for the last seconds of a round; the last one is higher.
export function blip(last = false) {
  if (!soundOn() || !ready()) return;
  const t = ctx.currentTime + 0.005;
  const o = ctx.createOscillator();
  o.type = 'sine';
  o.frequency.value = last ? 1318.5 : 880;
  const g = ctx.createGain();
  env(g, t, 0.003, last ? 0.22 : 0.14, 0.04, 0.16);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + 0.3);
}

function bell(f, t, vol, len = 0.9) {
  const g = ctx.createGain();
  env(g, t, 0.003, vol, 0.02, len);
  g.connect(master);
  for (const [mul, a] of [[1, 1], [2.01, 0.35], [3.98, 0.12]]) {
    const o = ctx.createOscillator();
    const og = ctx.createGain();
    o.type = mul === 1 ? 'triangle' : 'sine';
    o.frequency.value = f * mul;
    og.gain.value = a;
    o.connect(og).connect(g);
    o.start(t);
    o.stop(t + len + 0.1);
  }
}

/// The wheel stopping on the struck stock: a knock, then a jingle that says what the round paid.
///   'win'      miners were on the struck stock: a rising arpeggio and a shower of coins
///   'lucky'    a Lucky Strike: a longer, higher run and more coins
///   'lode'     the Mother Lode hit: the swell, a fanfare and a long coin shower
///   'rollover' nobody was on the struck stock: two soft falling notes, the ETH rolls over
export function strikeJingle(kind = 'win') {
  if (!soundOn() || !ready()) return;
  const t = ctx.currentTime + 0.01;

  const knock = ctx.createOscillator();
  const kg = ctx.createGain();
  knock.frequency.setValueAtTime(190, t);
  knock.frequency.exponentialRampToValueAtTime(70, t + 0.18);
  env(kg, t, 0.002, 0.6, 0.02, 0.25);
  knock.connect(kg).connect(master);
  knock.start(t);
  knock.stop(t + 0.35);

  if (kind === 'rollover') {
    bell(783.99, t + 0.12, 0.09, 0.5);
    bell(587.33, t + 0.34, 0.09, 0.9);
    return;
  }
  const C = [1046.5, 1318.5, 1568, 2093, 2637, 3136];
  const notes = kind === 'win' ? C.slice(0, 4) : C;
  const step = kind === 'win' ? 0.075 : 0.065;
  notes.forEach((f, i) => bell(f, t + 0.1 + i * step, 0.13, 0.7));
  const end = t + 0.1 + notes.length * step;
  for (const f of [1046.5, 1318.5, 1568]) bell(f, end + 0.02, 0.07, 1.4);
  if (kind === 'lode') swell();

  const coins = kind === 'win' ? 5 : kind === 'lucky' ? 10 : 18;
  const spread = kind === 'win' ? 0.7 : kind === 'lucky' ? 1.1 : 2.2;
  for (let i = 0; i < coins; i++) {
    const at = (end - ctx.currentTime) * 1000 + Math.pow(i / coins, 1.3) * spread * 1000 + Math.random() * 60;
    setTimeout(() => cring(0.55 + Math.random() * 0.5), Math.max(0, at));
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

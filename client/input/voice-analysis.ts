// スマホのマイク音を、一人一人違う「声の特徴」にする。
//   volume     : 大きさ (0..1)
//   pitch      : 音の高さ (0..1。70Hz → 0, 1000Hz → 1 の対数)。音程がないときは前の値のまま
//   clarity    : 音程のはっきりさ (0..1。歌う・母音 → 高い、ささやき・「シー」 → 低い)
//   brightness : 音色の明るさ (0..1。スペクトルの重心。こもった声 → 低い、鋭い声 → 高い)
//   bands      : どの高さの音が強いか (BANDS 個, 0..1。口の形と、その人の声質)
//   wave       : 波形の形 (WAVE_N 個, -1..1)。音程があれば 2 周期ぶん、なければ短い区間
import { WAVE_N, type Voice } from '../../shared/protocol.ts';
import { bandsOf } from '../../shared/voice-shape.ts';

type Samples = Float32Array<ArrayBuffer>;

// 意図して話した声だけを通す門。音の大きさは dB で扱う(0 = 最大。数字が小さいほど静か)
//  - 始まる: はっきり大きい + まわりの騒音よりずっと大きい + 音程がある、がそろって、少し続いたとき
//  - 続く  : 始まりより小さくなっても通す。「し」「す」のような音程のない音も、短ければ続きとみなす
//  - 止まる: 小さくなってから、少し待って閉じる
const SEND_EVERY = 32; // 話している間、声を送る間隔 (ms)
const LEAP = 4; // 前に送ってから、これだけ大きさが変わったら、間隔を待たずに送る (dB)。1 音ごとの強弱を、遅らせない
const CHECK_EVERY = 15; // 静かな間、声が始まったか調べる間隔 (ms)
const OPEN_DB = -44; // これより小さい音では始まらない。大きくする(-36 など)ほど、反応しにくい。-36 では、腕を伸ばして持ったときの普通の声が落ちた
const ABOVE_NOISE = 7; // まわりの騒音より、これだけ大きければ始まる (dB)
const VOICED = 0.55; // 音程のはっきりさ。これより低い音(叩く音・風・ささやき)では始まらない
const CONFIRM = 15; // 始まりの条件が、これだけ続いたら声とみなす (ms)。約 1 フレーム
const FALLING = 5; // 直前の山から、これより下がっている音では始まらない (dB)。物を置いた音は、低く響いてもすぐ消えていく
const LISTEN = [1440, 1720]; // 音の高さを調べる長さ(サンプル数)[始まる前, 話している間]。いちばん新しい所だけを使う。短いほど早く分かる
const CLOSE_DROP = 8; // 話している間は、始まりよりこれだけ小さい音まで通す (dB)
const CLOSE_ABOVE = 3; // ただし、まわりの騒音よりこれだけ大きい所まで (dB)。下げすぎると、声が止まっても閉じない
const UNVOICED = 350; // 音程のない音は、これより長く続いたら声ではないとみなす (ms)
const HANG = 100; // 小さくなってから、閉じるまで (ms)
const NOISE_START = -55, NOISE_MIN = -70, NOISE_MAX = -30; // まわりの騒音の、はじめの値と、とりうる範囲 (dB)
const LEARN = 300, LEARN_MAX = -42; // 使い始めのこの間 (ms) は、まわりの音をそのまま騒音とみなす(この大きさまで)
const NOISE_UP = 6, NOISE_UP_TALKING = 0.5; // 騒音の値が上がる速さ (dB/秒)[静かな間, 話している間]
const NOISE_DOWN = 0.15; // 騒音の値が下がる速さ (秒)

export const toDb = (volume: number) => 20 * Math.log10(Math.max(volume / 5, 1e-5)); // volume は、実際の大きさ(rms)の 5 倍
const newestRms = (samples: Samples, n = 512) => {
  let mean = 0, energy = 0;
  const from = samples.length - n;
  for (let i = from; i < samples.length; i++) mean += samples[i] / n;
  for (let i = from; i < samples.length; i++) energy += (samples[i] - mean) ** 2;
  return Math.sqrt(energy / n);
};

// step(now, samples, spectrumDb, sampleRate) を毎フレーム呼ぶ。送るものがあれば返す(声の特徴、または止まったときの { volume: 0 })
//   samples と spectrumDb は、必要なときだけ読めるよう、関数でもよい
export interface GateState {
  open: boolean;
  db: number;
  noise: number;
  clarity: number;
  took: number | null;
}

export function createVoiceGate() {
  let open = false, sentDb = 0, noise = NOISE_START, pitch = 0.5, last = -Infinity, since: number | null = null, voicedAt = 0, loudAt = 0;
  let loudSince: number | null = null, begun: number | null = null, peak = -100;
  const state: GateState = { open, db: -100, noise, clarity: 0, took: null }; // 確認用(took = 音が大きくなってから、声と判定するまでの ms)
  const read = (source: Samples | (() => Samples)) => (typeof source === 'function' ? source() : source);
  function step(now: number, samplesOf: Samples | (() => Samples), spectrumOf: Samples | (() => Samples), sampleRate: number): Voice | null {
    if (now - last < CHECK_EVERY) return null;
    if (open && now - last < SEND_EVERY && Math.abs(toDb(newestRms(read(samplesOf)) * 5) - sentDb) < LEAP) return null;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const samples = read(samplesOf);
    const db = toDb(newestRms(samples) * 5); // いちばん新しい短い区間の大きさ
    const threshold = Math.max(OPEN_DB, noise + ABOVE_NOISE);
    begun ??= now;
    if (now - begun < LEARN) noise = Math.max(noise, Math.min(db, LEARN_MAX));
    peak = Math.max(db, peak - 60 * dt);
    noise += db < noise ? (db - noise) * (1 - Math.exp(-dt / NOISE_DOWN)) : Math.min(db - noise, (open ? NOISE_UP_TALKING : NOISE_UP) * dt);
    noise = Math.min(NOISE_MAX, Math.max(NOISE_MIN, noise));
    Object.assign(state, { open, db, noise });
    if (!open && db < threshold) { since = loudSince = null; state.clarity = 0; return null; } // 静かな間は、音の高さを調べる重い計算をしない

    const voice = analyzeVoice(samples.subarray(-LISTEN[open ? 1 : 0]), read(spectrumOf), sampleRate, pitch);
    const voiced = voice.clarity >= VOICED;
    state.clarity = voice.clarity;
    if (!open) {
      loudSince ??= now;
      if (!voiced || db < peak - FALLING) { since = null; return null; }
      since ??= now;
      if (now - since < CONFIRM) return null;
      open = true;
      state.took = Math.round(now - loudSince);
      loudSince = null;
      voicedAt = loudAt = now;
      voice.volume = Math.max(voice.volume, Math.min(1, round3(newestRms(samples) * 5))); // 出だしは、長い区間ではまだ小さく測られる
    }
    if (voiced) voicedAt = now;
    if (db >= Math.max(threshold - CLOSE_DROP, noise + CLOSE_ABOVE)) loudAt = now;
    if (now - loudAt >= HANG || now - voicedAt >= UNVOICED) {
      open = state.open = false;
      since = null;
      return { volume: 0 };
    }
    state.open = true;
    sentDb = db;
    pitch = voice.pitch;
    voice.volume = Math.min(1, round3(newestRms(samples, 1024) * 5)); // 音の高さより短い区間(約 21 ms)で測る。声の強弱に、すぐ応えるように
    voice.volume = Math.max(voice.volume, 0.01); // 0 は「止まった」の意味なので、話している間は送らない
    return voice;
  }
  return { step, state };
}

const F_LOW = 70, F_HIGH = 1000;

const round2 = (n: number) => Math.round(n * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export function analyzeVoice(samples: Samples, spectrumDb: Samples, sampleRate: number, previousPitch = 0.5) {
  const n = samples.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += samples[i];
  mean /= n;
  let energy = 0;
  for (let i = 0; i < n; i++) energy += (samples[i] - mean) ** 2;
  const rms = Math.sqrt(energy / n);
  const volume = clamp01(rms * 5);

  // 音の高さ: 自己相関(ずらして重ねたとき、いちばん似る周期を探す)
  const size = n < 1700 ? n >> 1 : 1024;
  const minLag = Math.floor(sampleRate / F_HIGH), maxLag = Math.min(n - size, Math.ceil(sampleRate / F_LOW));
  let clarity = 0, lag = 0;
  if (rms > 0.002 && maxLag > minLag) {
    const corr = new Float32Array(maxLag + 2);
    let e0 = 0;
    for (let i = 0; i < size; i++) e0 += (samples[i] - mean) ** 2;
    let best = 0;
    for (let l = minLag; l <= maxLag + 1; l++) {
      let sum = 0, el = 0;
      for (let i = 0; i < size; i++) {
        const b = samples[i + l] - mean;
        sum += (samples[i] - mean) * b;
        el += b * b;
      }
      corr[l] = sum / (Math.sqrt(e0 * el) || 1);
      if (l <= maxLag && corr[l] > best) best = corr[l];
    }
    // 1オクターブ下を拾わないよう、最大値に近い「最初の山」を選ぶ
    for (let l = minLag + 1; l <= maxLag; l++) {
      if (corr[l] >= best * 0.9 && corr[l] >= corr[l - 1] && corr[l] >= corr[l + 1]) {
        const a = corr[l - 1], b = corr[l], c = corr[l + 1], d = a - 2 * b + c;
        lag = l + (d ? 0.5 * (a - c) / d : 0);
        clarity = clamp01(b);
        break;
      }
    }
  }
  const pitch = clarity > 0.5 && lag
    ? clamp01(Math.log2(sampleRate / lag / F_LOW) / Math.log2(F_HIGH / F_LOW))
    : previousPitch;

  // 音色の明るさ: スペクトルの重心(200Hz → 0, 6000Hz → 1 の対数)
  let brightness = 0;
  if (spectrumDb?.length) {
    const binHz = sampleRate / 2 / spectrumDb.length;
    let weight = 0, sum = 0;
    for (let i = 1; i < spectrumDb.length; i++) {
      const m = Number.isFinite(spectrumDb[i]) ? 10 ** (spectrumDb[i] / 20) : 0;
      weight += m;
      sum += m * i * binHz;
    }
    if (weight > 0) brightness = clamp01(Math.log2(sum / weight / 200) / Math.log2(6000 / 200));
  }

  // 波形: 上向きにゼロを横切る所から切り出し、最大値で正規化する
  let start = 0;
  for (let i = 1; i < n / 2; i++) if (samples[i - 1] - mean <= 0 && samples[i] - mean > 0) { start = i; break; }
  const span = Math.min(n - start - 1, lag && clarity > 0.5 ? lag * 2 : 256);
  const wave = new Array<number>(WAVE_N);
  let peak = 1e-6;
  for (let j = 0; j < WAVE_N; j++) {
    const v = samples[start + Math.floor(j * span / WAVE_N)] - mean;
    wave[j] = v;
    peak = Math.max(peak, Math.abs(v));
  }
  for (let j = 0; j < WAVE_N; j++) wave[j] = round2(wave[j] / peak);

  return { volume: round3(volume), pitch: round2(pitch), clarity: round2(clarity), brightness: round2(brightness), wave, ...(spectrumDb?.length ? { bands: bandsOf(spectrumDb, sampleRate) } : {}) };
}

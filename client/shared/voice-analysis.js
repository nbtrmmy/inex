// スマホのマイク音を、一人一人違う「声の特徴」にする。
//   volume     : 大きさ (0..1)
//   pitch      : 音の高さ (0..1。70Hz → 0, 1000Hz → 1 の対数)。音程がないときは前の値のまま
//   clarity    : 音程のはっきりさ (0..1。歌う・母音 → 高い、ささやき・「シー」 → 低い)
//   brightness : 音色の明るさ (0..1。スペクトルの重心。こもった声 → 低い、鋭い声 → 高い)
//   wave       : 波形の形 (WAVE_N 個, -1..1)。音程があれば 2 周期ぶん、なければ短い区間
export const WAVE_N = 32;

// いつ声を送るか。話している間は約 50ms ごと。静かなときに声が始まったら、次の回を待たずにすぐ送る
//   loud: いちばん新しい短い区間の大きさ (0..1)。silent: いま静かとみなしているか
const SEND_EVERY = 48, ONSET_GAP = 40, ONSET = 0.035; // ONSET は、小さな雑音では始まらない高さ
export const newestLoudness = (samples, n = 512) => {
  let mean = 0, energy = 0;
  const from = samples.length - n;
  for (let i = from; i < samples.length; i++) mean += samples[i] / n;
  for (let i = from; i < samples.length; i++) energy += (samples[i] - mean) ** 2;
  return Math.min(1, Math.sqrt(energy / n) * 5);
};
export const isOnset = (silent, elapsed, loud) => silent && elapsed >= ONSET_GAP && loud > ONSET;
export const isDue = elapsed => elapsed >= SEND_EVERY;

const F_LOW = 70, F_HIGH = 1000;

const round2 = n => Math.round(n * 100) / 100;
const clamp01 = n => Math.min(1, Math.max(0, n));

export function analyzeVoice(samples, spectrumDb, sampleRate, previousPitch = 0.5) {
  const n = samples.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += samples[i];
  mean /= n;
  let energy = 0;
  for (let i = 0; i < n; i++) energy += (samples[i] - mean) ** 2;
  const rms = Math.sqrt(energy / n);
  const volume = clamp01(rms * 5);

  // 音の高さ: 自己相関(ずらして重ねたとき、いちばん似る周期を探す)
  const size = Math.min(n, 1024);
  const minLag = Math.floor(sampleRate / F_HIGH), maxLag = Math.min(n - size, Math.ceil(sampleRate / F_LOW));
  let clarity = 0, lag = 0;
  if (rms > 0.005 && maxLag > minLag) {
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
  const wave = new Array(WAVE_N);
  let peak = 1e-6;
  for (let j = 0; j < WAVE_N; j++) {
    const v = samples[start + Math.floor(j * span / WAVE_N)] - mean;
    wave[j] = v;
    peak = Math.max(peak, Math.abs(v));
  }
  for (let j = 0; j < WAVE_N; j++) wave[j] = round2(wave[j] / peak);

  return { volume: round2(volume), pitch: round2(pitch), clarity: round2(clarity), brightness: round2(brightness), wave };
}

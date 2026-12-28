import * as Tone from 'tone';
import { clamp } from './world.ts';

// 描く音: 音程のある音は使わず、効果音・打楽器として鳴らす
//   描いている間: 空気を切る「シュー」(ノイズ)。速いほど大きく高い。画面の左右の位置で音も左右に動く
//   ブォッ      : 低い空気のかたまり(ノイズ)。速いほど大きく、明るく
//   シュワッ    : 高い帯域のノイズ。速いときだけ弾ける
//   破片が飛ぶ  : 短い「ツッ」(やわらかいノイズの打音)
//   煙を押しのける: やわらかい空気の音。押しのけた粒が多いほど大きい

// 音が動きに追いつく時間(秒)。短いほど指にぴったり。短すぎると、ざらついて聞こえる
const RISE = 0.025; // 大きくなるとき
const FALL = 0.06; // 小さくなるとき
const SHIFT = 0.03; // 高さ・左右

// Safari の普通の音の出口は、データが一瞬でも間に合わないと、そのぶん遅れたまま戻らない。
// しかも同じ出口をページの再読み込みの後も使い回すので、開いた直後から遅い(遅れは 2 秒までたまり、ブラウザの申告には出ない)。
// 通話などに使う MediaStream の道は、遅れてもすぐ最新の音に追いつくので、Safari ではそちらから鳴らす
const SAFARI = globalThis.navigator?.vendor?.includes('Apple');

function openSpeaker() {
  const stream = Tone.getContext().createMediaStreamDestination(),
    { output } = Tone.getDestination();
  output.disconnect();
  output.connect(stream);
  const speaker = new Audio();
  speaker.srcObject = stream.stream;
  return speaker;
}

function createGraph() {
  const limiter = new Tone.Limiter(-3).toDestination();
  // シュー: ピンクノイズ → 帯域フィルター → 左右 → 音量
  const whooshGain = new Tone.Gain(0).connect(limiter);
  const whooshPan = new Tone.Panner(0).connect(whooshGain);
  const whooshFilter = new Tone.Filter({
    type: 'bandpass',
    frequency: 400,
    Q: 1.4,
  }).connect(whooshPan);
  new Tone.Noise('pink').connect(whooshFilter).start();

  // ブォッ: 低めのノイズを帯域フィルターで切り出す(音程なし)
  const gwoonGain = new Tone.Gain(0).connect(limiter);
  const gwoonPan = new Tone.Panner(0).connect(gwoonGain);
  const gwoonFilter = new Tone.Filter({ type: 'bandpass', frequency: 200, Q: 1.2 }).connect(gwoonPan);
  new Tone.Noise('brown').connect(gwoonFilter).start();
  // 打音: 破片の「ツッ」
  const tickFilter = new Tone.Filter({ type: 'bandpass', frequency: 3000, Q: 0.8 }).connect(limiter);
  const tick = new Tone.NoiseSynth({
    noise: { type: 'pink' },
    envelope: { attack: 0.002, decay: 0.06, sustain: 0 },
  }).connect(tickFilter);
  tick.volume.value = -20;
  // シュワッ: 高い帯域だけのノイズ。速いときだけ明るく弾ける
  const fizzGain = new Tone.Gain(0).connect(gwoonPan);
  const fizzFilter = new Tone.Filter({ type: 'highpass', frequency: 5000, Q: 0.7 }).connect(fizzGain);
  new Tone.Noise('white').connect(fizzFilter).start();

  // 煙を押しのける音: やわらかいピンクノイズ(高い音は削る)
  const grainGain = new Tone.Gain(0).connect(limiter);
  const grainFilter = new Tone.Filter({
    type: 'lowpass',
    frequency: 1500,
    Q: 0.5,
  }).connect(grainGain);
  new Tone.Noise('pink').connect(grainFilter).start();

  // ドッ(低いノイズの打音)と、シャッ(高いノイズ): 玉が床に落ちたとき
  const thudFilter = new Tone.Filter({ type: 'lowpass', frequency: 220, Q: 0.7 }).connect(limiter);
  const thud = new Tone.NoiseSynth({
    noise: { type: 'brown' },
    envelope: { attack: 0.003, decay: 0.3, sustain: 0 },
  }).connect(thudFilter);
  const splashFilter = new Tone.Filter({ type: 'highpass', frequency: 3500, Q: 0.6 }).connect(limiter);
  const splashSynth = new Tone.NoiseSynth({
    noise: { type: 'white' },
    envelope: { attack: 0.004, decay: 0.38, sustain: 0 },
  }).connect(splashFilter);
  splashSynth.volume.value = -22;

  return { thud, splashSynth, whooshGain, whooshPan, whooshFilter, tick, tickFilter, gwoonGain, gwoonPan, gwoonFilter, fizzGain, fizzFilter, grainGain, grainFilter };
}

export function createSound() {
  let audio: ReturnType<typeof createGraph> | null = null; // 開始前は null。null の間は音を鳴らさない
  let lastTick = 0,
    lastThud = 0;
  let speaker: HTMLAudioElement | null = null; // Safari だけ
  return {
    // ブラウザは操作があるまで音を出せないので、最初のクリックで開始する
    async start() {
      if (audio) return;
      Tone.getContext().lookAhead = 0; // Tone.js は、いつも 0.1 秒先に鳴らす。曲の演奏には安全だが、指の動きには遅れて聞こえる
      if (SAFARI) speaker ??= openSpeaker();
      await Promise.all([Tone.start(), speaker?.play()]); // 操作の直後でないと許されないので、同時に始める
      audio ??= createGraph();
    },
    // y = 高さ(0..1)。高い位置ほど明るい(音程ではなく音色)
    tick(y: number) {
      const now = performance.now();
      if (!audio || now - lastTick < 120) return;
      lastTick = now;
      audio.tickFilter.frequency.value = 2000 + y * 3000;
      audio.tick.triggerAttackRelease(0.06);
    },
    // 床に落ちたとき。k = 勢い(0..1)
    thud(k: number) {
      const now = performance.now();
      if (!audio || now - lastThud < 50) return; // 何人かが同時に落ちたら、1 つの音にする(同じ瞬間に 2 回鳴らすと、Tone.js がエラーを出す)
      lastThud = now;
      audio.thud.volume.value = -14 + 10 * k;
      audio.thud.triggerAttackRelease(0.3);
      audio.splashSynth.volume.value = -26 + 8 * k;
      audio.splashSynth.triggerAttackRelease(0.38);
    },
    // 毎フレーム: 今の描き方に合わせる。fast = いちばん速い人の速さ(0..1), side = 左右(-1..1), pushed = 押しのけた煙の量
    update(fast: number, side: number, pushed: number) {
      if (!audio) return;
      const pan = clamp(side, -1, 1),
        grain = Math.min(1, pushed / 150);
      const loud = ({ gain }: Tone.Gain, to: number) => gain.rampTo(to, to > gain.value ? RISE : FALL);
      loud(audio.whooshGain, Math.min(0.35, Math.pow(fast, 0.8) * 0.35));
      audio.whooshFilter.frequency.rampTo(300 + fast * 2600, SHIFT);
      audio.whooshPan.pan.rampTo(pan, SHIFT);
      // グオン: 速さに合わせて、音量・明るさ・音程が上がる
      loud(audio.gwoonGain, Math.min(0.5, Math.pow(fast, 0.7) * 0.5));
      audio.gwoonFilter.frequency.rampTo(150 + fast * 900, SHIFT);
      audio.gwoonPan.pan.rampTo(pan * 0.6, SHIFT);
      loud(audio.fizzGain, Math.pow(fast, 1.5) * 0.12);
      audio.fizzFilter.frequency.rampTo(7000 - fast * 2500, SHIFT); // 速いほど帯域が広がってシュワッと
      loud(audio.grainGain, grain * 0.08);
      audio.grainFilter.frequency.rampTo(800 + grain * 1200, SHIFT);
    },
  };
}
export type Sound = ReturnType<typeof createSound>;

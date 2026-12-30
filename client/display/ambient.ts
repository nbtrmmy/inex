import * as Tone from 'tone';
import { clamp01, mix } from './world.ts';

// 環境音: 誰も何もしていないときも、ずっと流れている、暗く広い空気。拍もメロディーもなく、気づかないうちに変わっていく
//   和音   : 低く長い音の重なり。古いテープのように、わずかに揺れる。1 音ずつ、消えては別の高さで戻ってくる
//   霧     : 遠くの悪い天気のような、こもったノイズ。左右で別々に、ゆっくり寄せては引く
//   遠い音 : ときどき、遠くで 1 音だけにじむ
//   計算を軽くするため、揺れもにじみも入った素材を、はじめに作ってくり返し流す。動かすのは、音量だけ
//   みんなが動くほど、ゆっくり明るく、広くなる。高さは声と同じ音階だけなので、声が重なっても濁らない

// ---------- 調整 ----------
const BED = 0.3; // 和音の音量
const GLOW = 0.3; // みんなが動いたときに加わる、明るく広い和音の音量
const FOG = 0.22; // 霧の音量
const FAR = 0.3; // 遠い音の音量
const FADE_IN = 6; // はじめに、聞こえてくるまで(秒)
const FOLLOW = 4; // みんなの勢いに追いつく時間(秒)
const SWELL = [0.9, 1.15] as const; // 全体の大きさ [静かなとき, みんなが動いているとき]
const BRIGHT = [380, 1100] as const; // 明るさ(Hz)[いつもの和音, 加わる和音]
const WIDE = [0.6, 1] as const; // 左右の広がり
// 和音: 1 音ごとの、動いてよい範囲(音階の何段目か。5 = 82Hz, 10 = 164Hz, 15 = 328Hz)
export const RANGES = [[5, 7], [7, 10], [10, 13], [12, 15]] as const;
const CHANGE = [9, 17] as const; // 次の 1 音が変わるまで(秒)
const FADE = [1.6, 2.6] as const; // [消える, 戻る]速さ(秒。約 3 倍の時間で、ほぼ終わる)
const DETUNE = [-7, 1, 6]; // 重ねる音の、高さのずれ(セント)。大きいほど、うねる
const WOBBLE = 8; // テープの揺れ(セント)
const FOG_TONE = [140, 520] as const; // 霧の高さ(Hz)[下, 上]
const FAR_WAIT = [20, 45] as const; // 遠い音の間合い(秒)
const FAR_RANGE = [15, 20] as const; // 遠い音の高さ(音階の何段目か)
const FAR_BLUR = [-11, -6, -1, 4, 10]; // 遠い音のにじみ(セント)。ずれた音を左右に散らすと、長い残響の中の音に聞こえる
const FAR_FADE = [1.2, 3.5, 2.6] as const; // [ふくらむ速さ, 消え始めるまで, 消える速さ](秒)

const between = ([low, high]: readonly [number, number]) => mix(low, high, Math.random());

// 次の高さ。いまと違い、ほかの音と隣り合わない(隣は、低い所では濁る)段から選ぶ。なければ、そのまま
export function nextNote(was: number, others: readonly number[], [low, high]: readonly [number, number], random = Math.random) {
  const open = Array.from({ length: high - low + 1 }, (_, i) => low + i).filter((step) => step !== was && others.every((other) => Math.abs(other - step) > 1));
  return open.length ? open[Math.floor(random() * open.length)] : was;
}

// ---------- 素材 ----------
const LOOPS = [16, 19, 14.5, 17.5]; // 和音 1 音ごとの長さ(秒)。そろえると、同じうねりがくり返して聞こえる
const FOG_LOOP = 23;
const FAR_LOOP = 13;
const HALF = 2; // 低い音しか入れないので、細かさは半分でよい(軽くなる)。流すときに、同じ割合だけ遅くする
type Sides = [Float32Array, Float32Array];

// 大きさをそろえて、流せる形にする
function toBuffer(sides: Sides) {
  const loud = Math.sqrt(sides.reduce((sum, side) => sum + side.reduce((a, v) => a + v * v, 0), 0) / (sides[0].length * 2));
  return Tone.ToneAudioBuffer.fromArray(sides.map((side) => side.map((v) => (v * 0.1) / loud)));
}

// 少しずつ高さのずれた音を、左右に散らして重ねる。終わりが、はじめにぴったりつながる
function createTone(secs: number, hz: number, bright: number, wide: number, cents: readonly number[]) {
  const rate = Tone.getContext().sampleRate / HALF,
    length = Math.floor(secs * rate),
    sides: Sides = [new Float32Array(length), new Float32Array(length)];
  // 波 1 つぶん。高い倍音ほど弱く、bright より上は消える
  const wave = new Float32Array(2048);
  for (let h = 1; h <= 12; h++) {
    const amount = 1 / h / (1 + ((h * hz) / bright) ** 4);
    for (let i = 0; i < wave.length; i++) wave[i] += amount * Math.sin((h * i * Math.PI * 2) / wave.length);
  }
  cents.forEach((cent, n) => {
    const cycles = Math.round(hz * 2 ** (cent / 1200) * secs),
      turns = 1 + (n % 3), // secs 秒の間に揺れる回数
      sway = (hz * secs * (2 ** (WOBBLE / 1200) - 1)) / (Math.PI * 2 * turns), // 揺れの深さ(波いくつぶんか)
      from = Math.random(),
      shift = Math.random() * Math.PI * 2,
      place = (0.5 + (wide * (cents.length > 1 ? (n / (cents.length - 1)) * 2 - 1 : 0)) / 2) * Math.PI * 0.5,
      left = Math.cos(place),
      right = Math.sin(place);
    for (let i = 0; i < length; i++) {
      const at = i / length,
        phase = from + at * cycles + sway * Math.sin(turns * at * Math.PI * 2 + shift) + 1000, // 1000 = 負にならないように
        v = wave[((phase % 1) * wave.length) | 0];
      sides[0][i] += v * left;
      sides[1][i] += v * right;
    }
  });
  return toBuffer(sides);
}

// 霧。左右で別々に、寄せては引く
function createFog() {
  const rate = Tone.getContext().sampleRate / HALF,
    length = Math.floor(FOG_LOOP * rate),
    seam = Math.floor(rate); // 終わりの 1 秒を、はじめに溶かして、つなぎ目を消す
  const [low, high] = FOG_TONE.map((hz) => 1 - Math.exp((-Math.PI * 2 * hz) / rate));
  const sides = [0, 1].map((side) => {
    const raw = new Float32Array(length + seam);
    let a = 0,
      b = 0,
      c = 0;
    for (let i = 0; i < raw.length; i++) {
      a += high * (Math.random() * 2 - 1 - a);
      b += high * (a - b);
      c += low * (b - c);
      const at = (i / length) * Math.PI * 2;
      raw[i] = (b - c) * (0.6 + 0.3 * Math.sin(at + side * 2) + 0.1 * Math.sin(3 * at + side));
    }
    for (let i = 0; i < seam; i++) {
      const k = (i / seam) * Math.PI * 0.5;
      raw[i] = raw[i] * Math.sin(k) + raw[length + i] * Math.cos(k);
    }
    return raw.slice(0, length);
  }) as Sides;
  return toBuffer(sides);
}

const pour = (url: Tone.ToneAudioBuffer, out: Tone.ToneAudioNode, speed = 1) => new Tone.ToneBufferSource({ url, loop: true, playbackRate: speed / HALF }).connect(out).start(Tone.now(), Math.random() * url.duration);

// ---------- 鳴らす ----------
type Glide = (param: { rampTo(value: number, time: number): unknown }, to: number, time: number) => void;

// noteHz = 音階の何段目か → Hz
export function createAmbient(out: Tone.ToneAudioNode, noteHz: (step: number) => number) {
  const start = Tone.now(),
    fade = new Tone.Gain(0).connect(out),
    swell = new Tone.Gain(SWELL[0]).connect(fade);
  fade.gain.setValueAtTime(0, start);
  fade.gain.linearRampToValueAtTime(1, start + FADE_IN);
  pour(createFog(), new Tone.Gain(FOG).connect(swell));

  // 和音。いつもの和音に、明るく広い和音が加わっていく
  const notes: number[] = [];
  for (const range of RANGES) notes.push(nextNote(-1, notes, range));
  const tones = notes.map((step, i) => {
    const base = noteHz(RANGES[i][0]),
      gain = new Tone.Gain(1).connect(swell),
      glow = new Tone.Gain(0).connect(gain),
      speeds = [new Tone.Gain(BED).connect(gain), glow].map((into, k) => pour(createTone(LOOPS[i], base, BRIGHT[k], WIDE[k], DETUNE), into, noteHz(step) / base).playbackRate);
    return { base, gain: gain.gain, glow: glow.gain, speeds };
  });

  // 遠い音
  const farBase = noteHz(FAR_RANGE[0]),
    farGain = new Tone.Gain(0).connect(swell),
    farSpeed = pour(createTone(FAR_LOOP, farBase, farBase * 1.3, 1, FAR_BLUR), farGain).playbackRate;

  let changeAt = start + between(CHANGE),
    farAt = start + between(FAR_WAIT),
    turn = 0;
  return {
    // 毎コマ。open = みんなの勢い(0..1)
    breathe(open: number, now: number, glide: Glide) {
      const k = clamp01(open);
      glide(swell.gain, mix(...SWELL, k), FOLLOW);
      for (const { glow } of tones) glide(glow, GLOW * k, FOLLOW);
      if (now >= changeAt) {
        changeAt = now + between(CHANGE);
        const i = turn++ % notes.length,
          { base, gain, speeds } = tones[i],
          step = nextNote(notes[i], notes.filter((_, other) => other !== i), RANGES[i]);
        if (step !== notes[i]) {
          notes[i] = step;
          const back = now + FADE[0] * 5; // すっかり消えてから、高さを変える
          gain.setTargetAtTime(0, now, FADE[0]);
          for (const speed of speeds) speed.setValueAtTime(noteHz(step) / base / HALF, back);
          gain.setTargetAtTime(1, back, FADE[1]);
        }
      }
      if (now >= farAt) {
        farAt = now + between(FAR_WAIT);
        const [rise, hold, fall] = FAR_FADE;
        farSpeed.setValueAtTime(noteHz(Math.round(between(FAR_RANGE))) / farBase / HALF, now);
        farGain.gain.setTargetAtTime(FAR, now, rise);
        farGain.gain.setTargetAtTime(0, now + hold, fall);
      }
    },
  };
}

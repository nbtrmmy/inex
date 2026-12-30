import * as Tone from 'tone';
import { createAmbient } from './ambient.ts';
import { options } from './options.ts';
import { clamp, clamp01, mix } from './world.ts';

// 音: 鋭い粒と重い低音を両端に置き、その間を、動きにぴったりついてくる「風」と「声」が走り抜ける
//   全体の勢い : 地を這う低音が鳴り続け、みんなの勢いの合計で開いていく
//   環境音     : 暗く広い空気が、ずっと流れている(ambient.ts)
//   描く       : 彗星。本体は、空気を裂いて飛ぶ「グオーン」。はじく・放つと「しゅぱっ」。こぼれる粒は、ガラスの粒
//   水面に落ちる: 重く深いへこみ(低音)と、しぶきの芯(高音)が同時に鳴る
//   声         : 「ｳｳううああああ〜んn」。細かい粒の流れが、口のように開き、一定に流れ続け、閉じて消える。大きさ = 開きと太さ、高さ = 芯の音程、声色 = 響きの混ざり方。声そのものの音は使わない
//   振る       : 岩が突き上がる「どんっ」。深い一撃・胴・岩の割れる音が、同じ瞬間に鳴る
//   山が動く   : 地響き。低いうなりと、岩が崩れる音
//
//   LOW (残響なし・真ん中) ─ 地を這う低音・一撃 ┐
//   MID (短い残響)         ─ グオーン・衝撃波・岩 ├→ コンプレッサー → リミッター → 天井 → スピーカー
//   HIGH(こだま・長い残響) ─ 粒・声の砂          ┘
//   環境音は、コンプレッサーのあとに入る(ずっと鳴っている音が、ほかの音を押さえつけないように)
//   「どんっ」の瞬間だけ、ほかの音をすっと下げる(duck)。一撃が抜けて聞こえる
//
// 50 人でも濁らないように、短い音はすべて pool を通す(間隔の下限・同時に鳴る数の上限)。強さは人数で下げる。全員同じ割合

// ---------- 調整 ----------
// 音量のバランス(1 = そのまま)
const LEVEL = {
  low: 1, // 低い音の全体
  mid: 1, // 風と声の全体
  high: 1, // 高い音の全体
  warmth: 0.2, // 低音に足す 150Hz あたりの倍音。小さいスピーカーでも、重さが分かるように
  ambient: 0.7, // 環境音の全体
  drone: [0.1, 0.5], // 地を這う低音 [静かなとき, みんなが動いているとき]
  roar: 0.6, // 描く: グオーン
  flick: 0.6, // 描く: しゅぱっ
  draw: 0.65, // 描く: 粒
  water: 1, // 水面: 深いへこみ(低い所)
  slap: 0.9, // 水面: へこみの胴。小さいスピーカーでも、重さが分かるように
  burst: 2.2, // 水面: 水が割れる「ドバッ」
  drop: 0.8, // 水面: しぶきの芯
  spray: 3.6, // 水面: 飛び散るしぶき「シャァッ」
  dance: 1.7, // 水面: そのあと、舞う粒
  impact: 0.85, // 振る: どんっ(深い所)
  punch: 0.65, // 振る: どんっ(岩の胴)
  crack: 2.6, // 振る: 岩が割れる音
  spark: 0.2, // 振る: 飛び散る粒。大きいと、スネアのように聞こえる
  rumble: 1.5, // 山が動く: 低いうなり
  rocks: 0.6, // 山が動く: 岩が崩れる音
  sand: 0.65, // 声: ザラついた粒の流れ
  song: 6, // 声: 流れの芯(音程)
};
const BUFFER = 0.012; // 音をまとめて計算する長さ(秒)。短いほど遅れが減るが、大勢のときに計算が間に合わず、途切れやすい
// 音の間隔の下限(秒)と、同時に鳴らす数の上限
const GRAIN_GAP = 0.006; // 細かい粒(描く・飛び散る)
const GRAIN_VOICES = 8; // 描く・飛び散るの、それぞれ
const ACCENT_VOICES = 4; // はじいた瞬間・水しぶきの芯。描く粒とは別にして、混んでいても必ず聞こえるようにする
const WATER_GAP = 0.06;
const WATER_VOICES = 3;
const IMPACT_GAP = [0.09, 0.24] as const; // [1 人, 大勢]。大勢が振っても、連打にならないように
const IMPACT_VOICES = 3;
const SWOOSH_GAP = 0.09; // 吹き抜ける風(しゅぱっ)
const SHOCK_GAP = [0.3, 0.6] as const; // 衝撃波 [1 人, 大勢]
const ROAR_SLOTS = 4; // グオーンの数。これより多い人は、左右の近い人と同じ音に加わる
const VOICE_SLOTS = 6; // 声の音の数。これより多い人は、高さの近い人と同じ音を、順番に鳴らす(聞こえない人は作らない)
const QUAKE_SLOTS = 3; // 地響きの数。左右の近い人は、同じ音に加わる
const VOICE_TURN = 0.5; // 同じ音の中で、次の人に替わるまでの秒数
// 人数
const CROWD = 0.06; // 人が増えたとき、1 つの音を弱める割合。0 = 弱めない, 1 = 1/√人数
const ENERGY = 0.25; // みんなの勢いの合計が、どれだけ早く最大に近づくか(stage.ts の PULSE_GAIN と同じ)
// 地を這う低音
const DRONE_NOTE = 41; // Hz
const DRONE_OPEN = [45, 115] as const; // フィルターの開き(Hz)[静か, みんなが動いている]
const DRONE_FOLLOW = 0.25; // 勢いに追いつく時間(秒)
// 一撃の瞬間に、ほかの音を下げる
const DUCK = 0.65; // 下げる割合
const DUCK_AMBIENT = 0.35; // 環境音は、少しだけ下げる
const DUCK_TIME = [0.05, 0.07] as const; // [下げている, 戻る](秒)
// 描く: グオーン。ノイズを、ごく短く遅らせた自分自身と重ねると、ジェット機が通り過ぎるような「うねり」になる
const ROAR_BODY = [110, 560] as const; // 風圧の高さ(Hz)[ゆっくり, 速い]
const ROAR_EDGE = [500, 3000] as const; // 空気を裂く音の高さ(Hz)
const ROAR_JET = [0.007, 0.0011] as const; // 重ねる遅れ(秒)。速いほど短く = うねりが高く駆け上がる
const ROAR_TURN = 0.35; // 曲がったときに、うねりが動く割合
const ROAR_FOLLOW = [0.03, 0.2] as const; // [速くなるとき, 遅くなるとき](秒)。止めると、尾を引いて消える
// 描く: しゅぱっ
const FLICK_RISE = 0.06; // 「しゅ」と駆け上がる時間(秒)。このあと「ぱっ」と弾ける
const FLICK_TAIL = 0.24; // 弾けたあと、抜けていく時間(秒)
// 水面: 一撃と同じ瞬間に、しぶきが左右へ飛び散り、粒が舞い上がって、まばらになりながら落ちてくる
const SPRAY_TONE = [5000, 8500, 3200] as const; // しぶきの明るさ(Hz)[ぶつかった瞬間, 広がるとき, 消えるとき]
const SPRAY_TIME = 0.85; // しぶきが抜けるまで(秒)
const DANCE_RATE = 210; // 舞う粒の、はじめの 1 秒あたりの数
const DANCE_TIME = 1.6; // まばらになって消えるまで(秒)
const DANCE_TONE = [3400, 9000] as const; // 舞う粒の高さ(Hz)[落ちてきた所, いちばん上]
const DANCE_WIDE = 0.95; // 左右へ広がる幅
// 振る
const SHOCK_TIME = 0.55; // 岩の割れる音が、沈んで消えるまで(秒)
const CRACK_TONE = [1200, 150] as const; // その明るさ(Hz)[一撃の瞬間, 消えるとき]。高くすると、スネアのように軽くなる
const SHOCK_WIDE = 0.55; // 衝撃波が、はじめから左右に離れている幅。すぐに端(1)まで走る
const SHOCK_RUN = 0.05; // その速さ(秒)
const SPARK_LATE = 0.12; // 一撃のあと、画面で飛び続ける粒の、音の量。大きいと、あとから別の音が来るように聞こえる
// 山が動く
const QUAKE_FOLLOW = [0.04, 0.12] as const; // [動き始め, 止まるとき](秒)
const QUAKE_ROCKS = [450, 1700] as const; // 岩の音の明るさ(Hz)[ゆっくり, 速い]
// 細かい粒
const DRAW_RATE = 75; // 描く粒の、1 秒あたりの数の上限
const DRAW_TONE = [4000, 7000] as const; // 音の高さ(Hz)[遅い・低い所, 速い・高い所]
const SPARK_RATE = 85; // 振りで飛び散る粒の、1 秒あたりの数の上限
const SPARK_TONE = [5000, 9000] as const;
const SPARK_FULL = 1500; // 画面で飛んだ粒がこの数で、いちばん密になる
const SPARK_FADE = 0.13; // 粒が飛んだあと、音がまばらになる速さ(秒)
const FLICK_FADE = 0.08; // はじいたときの、粒の束の長さ(秒)
const PING = 0.3; // ノイズではなく、澄んだ「チッ」になる粒の割合
// 声
const VOICE_LEAST = 0.36; // いちばん小さな声の音量(いちばん大きな声 = 1)。小さな声も、自分の声だと分かるように
const VOICE_FOLLOW = 0.03; // 声に追いつく時間(秒)
const VOICE_OPEN = 0.12; // 「ｳｳうう」から「ああ」へ開く速さ(秒。約 2.5 倍の時間で開ききる)
const VOICE_END = 0.7; // 声が止まってから、閉じて消えるまで(秒)。voice-burst.ts の FADE_OUT と合わせる
const MOUTH_SHUT = 420; // 話し始めの「う」の、こもり具合(Hz)
const MOUTH_WIDE = [1700, 8500] as const; // 開ききった「あ」[小さく暗い声, 大きく明るい声]
const MOUTH_END = 230; // 終わりの「ん」
const VOICE_CROSS = 1.2; // 入ってくる側から、向こう側へ流れきるまで(秒。voice-burst.ts の TRAVEL と同じ)
const VOICE_SWIRL = [0.03, 0.12] as const; // 竜巻の羽根が通るたびの、濃い・薄いの差 [小さな声, 大きな声]。大きいと、一定の流れに聞こえない
// 響く音程。どれを同時に鳴らしても濁らない 5 音の音階(地を這う低音の、倍々の高さから数えた半音)だけを使う
const SCALE = [0, 2, 5, 7, 10];
const SONG_UP = 1; // 実際の声より、何オクターブ上で響くか
const CHORD = [0, 2, 5, 7, 10]; // 1 人の声で響く 5 つの音(音階で何段上か)
const RING = 14; // 芯の鋭さ。大きいほど、はっきりした音程。大きすぎると笛に、小さすぎるとただの風に聞こえる
// 粒の素材: 1 秒あたりの粒の数 [まばら, 密]
const SAND = [1300, 5200] as const;
const TAPS = [420, 1500] as const; // 響かせる粒

const TINY = 1e-4;
// 低いほうから高いほうへ、耳に同じ割合で上がっていく
const sweep = ([low, high]: readonly [number, number], k: number) => low * Math.pow(high / low, k);
// 1 つの音の強さ。人数だけで決まり、誰の音でも同じ
export const crowdGain = (people: number) => 1 / Math.sqrt(1 + CROWD * Math.max(0, people - 1));

// 短い音を鳴らす係。前の音から gap 秒たっていないとき・全部鳴っている途中のときは、鳴らさない(null)。
// 同じ音源を同じ瞬間に 2 回鳴らすと Tone.js がエラーを出すので、それも、ここで防ぐ
export function createPool<T>(voices: T[], busy: number) {
  const free = voices.map(() => -Infinity); // 鳴り終わる時刻
  let last = -Infinity;
  return {
    take(at: number, gap: number): T | null {
      if (at - last < gap) return null;
      const i = free.findIndex((time) => time <= at);
      if (i < 0) return null;
      free[i] = at + busy;
      last = at;
      return voices[i];
    },
  };
}

// 粒をばらばらの間合いで散らす時計。1 コマごとにまとめて鳴らすと、「ブー」という音に聞こえるため
export function createScatter(random = Math.random) {
  let next = 0,
    rate = 0;
  return {
    // from〜to の間に鳴らす時刻。perSecond = 1 秒あたりの数
    times(from: number, to: number, perSecond: number) {
      const out: number[] = [];
      if (perSecond < 0.5) {
        rate = 0;
        return out;
      }
      const wait = () => GRAIN_GAP - Math.log(1 - random() * 0.999) / perSecond;
      // 密になったら、前に決めた長い間合いを待たない
      if (perSecond > rate * 1.5) next = Math.min(next, from + random() * Math.min(0.012, 1 / perSecond));
      rate = perSecond;
      next = Math.max(next, from);
      for (; next < to; next += wait()) out.push(next);
      return out;
    },
  };
}

// 声の波形 1 周期(16 点)が、どんな倍音でできているか。1〜PARTIALS 倍音の強さ(2 乗の合計が 1)
const PARTIALS = 7;
export function partialsOf(wave: readonly number[]) {
  const out = Array.from({ length: PARTIALS }, (_, h) => {
    let c = 0,
      s = 0;
    wave.forEach((v, i) => {
      const a = ((h + 1) * i * Math.PI * 2) / wave.length;
      c += v * Math.cos(a);
      s += v * Math.sin(a);
    });
    return Math.hypot(c, s);
  });
  const all = Math.hypot(...out);
  return all > TINY ? out.map((v) => v / all) : out.map((_, h) => Number(h === 0));
}

// 実際の声の高さ(Hz)に、いちばん近い音階の音(地を這う低音から数えて何段目か)。
// was = いまの音。境目で行ったり来たりしないように、はっきり離れるまで動かない
const noteHz = (step: number) => DRONE_NOTE * Math.pow(2, Math.floor(step / SCALE.length) + SCALE[step % SCALE.length] / 12);
export function noteOf(hz: number, was = -1) {
  const far = (step: number) => Math.abs(Math.log2(noteHz(step) / hz));
  let best = 0;
  for (let step = 1; step < SCALE.length * 7; step++) if (far(step) < far(best)) best = step;
  return was >= 0 && far(was) < far(best) + 0.04 ? was : best;
}
export { noteHz };

// ---------- 音の出口 ----------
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

// Tone.Filter と Tone.Oscillator は、鳴っていなくても細かい計算を続けるので重い。ブラウザそのままの、軽いほうを使う
const filterOf = (type: BiquadFilterType, frequency: number, Q = 0.7) => new Tone.BiquadFilter({ type, frequency, Q });

// 鳴っていない音は、つなぎを外して休ませる(外れている間は、まったく計算されない)。これがないと、音の計算が間に合わずに途切れる
function createRest() {
  const all: { node: Tone.ToneAudioNode; out: Tone.ToneAudioNode; until: number; on: boolean }[] = [];
  return {
    // 戻ってきた関数を呼ぶと、その時刻まで起きている
    add(node: Tone.ToneAudioNode, out: Tone.ToneAudioNode) {
      const item = { node, out, until: -Infinity, on: false };
      all.push(item);
      return (until: number) => {
        item.until = Math.max(item.until, until);
        if (item.on) return;
        item.on = true;
        node.connect(out);
      };
    },
    sweep(now: number) {
      for (const item of all) {
        if (!item.on || now < item.until) continue;
        item.on = false;
        item.node.disconnect(item.out);
      }
    },
  };
}
type Rest = ReturnType<typeof createRest>;

function createMaster() {
  // リミッターは、ごく短い山を通してしまう。最後に、-1dB より上へは行かない天井を置く(ふだんは何もしない)
  const top = 0.89,
    knee = 0.7,
    ceiling = new Tone.WaveShaper((v) => {
      const x = Math.abs(v * 4);
      return Math.sign(v) * (x < knee ? x : knee + (top - knee) * Math.tanh((x - knee) / (top - knee)));
    }, 8193).toDestination();
  const duck = new Tone.Gain(1), // LOW の前
    duckAir = new Tone.Gain(1), // MID と HIGH の前
    ducks = [duck, duckAir].map(({ gain }) => gain);
  const limiter = new Tone.Limiter(-1).connect(new Tone.Gain(1 / 4).connect(ceiling)), // 天井は ±4 まで受け止める
    master = new Tone.Compressor({ threshold: -18, ratio: 4, attack: 0.003, release: 0.1 }).connect(limiter);

  const ambient = new Tone.Gain(LEVEL.ambient),
    duckAmbient = new Tone.Gain(1).connect(limiter);
  ambient.connect(duckAmbient);

  const low = new Tone.Gain(1),
    deep = filterOf('lowpass', 110),
    lowOut = new Tone.Gain(LEVEL.low).connect(master);
  low.chain(filterOf('lowpass', 110), deep, lowOut); // 2 つ重ねて -24dB/oct
  duck.connect(low);
  // 倍音は、低音だけを取り出したあとで足す(前で足すと、フィルターに消される)
  deep.chain(new Tone.Gain(8), new Tone.WaveShaper((v) => Math.tanh(v * 2), 2049), filterOf('bandpass', 150, 1.2), new Tone.Gain(LEVEL.warmth), lowOut);

  // 一撃と衝撃波は hit へ。下げられずに、短い残響だけを通る
  const hit = filterOf('highpass', 90);
  hit.chain(new Tone.Reverb({ decay: 1.4, wet: 0.14 }), new Tone.Gain(LEVEL.mid), master);
  const mid = new Tone.Gain(1),
    high = filterOf('highpass', 2500),
    air = new Tone.Gain(1); // HIGH の出口
  mid.connect(duckAir.connect(hit));
  const space = new Tone.PingPongDelay({ delayTime: '16n', feedback: 0.2, wet: 0.15 }); // 広い空間の入口。声の響きは、高い音だけに削らずに、ここから入る
  high.chain(space, new Tone.Reverb({ decay: 3.8, wet: 0.25 }), new Tone.Gain(LEVEL.high), air, master);
  return { low, deep, duck, mid, hit, high, space, ceiling, ambient, ducks: [...[...ducks, air.gain].map((gain) => ({ gain, depth: DUCK })), { gain: duckAmbient.gain, depth: DUCK_AMBIENT }] };
}

// ---------- 音の材料 ----------
type Master = ReturnType<typeof createMaster>;

// 鳴りっぱなしのノイズ。左右に走る音が 1 か所に固まらないように、別々のものを 2 つずつ
const createNoises = () => ({
  white: [0, 1].map(() => new Tone.Noise('white').start()),
  pink: [0, 1].map(() => new Tone.Noise('pink').start()),
  brown: new Tone.Noise('brown').start(),
});
type Noises = ReturnType<typeof createNoises>;

// 粒がたくさん入った数秒の素材を、はじめに作っておき、くり返し流す。1 粒ずつ鳴らすより、ずっと軽く、ずっと細かくできる
const SOIL = 3.7; // 長さ(秒)
type Grit = (put: (i: number, v: number) => void, rate: number, hard: number) => void; // 1 粒の形
// even = 粒の強さをそろえて、途切れない流れにする。ただし、なめらかなノイズにならないように、濃い所と薄い所を細かく混ぜる
function createSoil(perSecond: number, grit: Grit, even = false) {
  const { sampleRate: rate } = Tone.getContext(),
    length = Math.floor(SOIL * rate),
    sides = [new Float32Array(length), new Float32Array(length)];
  const patches = Array.from({ length: Math.round(SOIL / 0.022) }, () => 0.35 + 0.65 * Math.random());
  for (let n = 0; n < perSecond * SOIL; n++) {
    const from = Math.floor(Math.random() * length),
      turn = Math.random() * Math.PI * 0.5, // 1 粒ごとに、違う場所から
      left = Math.cos(turn),
      right = Math.sin(turn);
    const patch = even ? patches[Math.floor((from / length) * patches.length)] : 1;
    grit((i, v) => {
      const at = (from + i) % length; // 終わりは、はじめにつながる
      sides[0][at] += v * left;
      sides[1][at] += v * right;
    }, rate, patch * (even ? 0.4 + 0.6 * Math.random() : 0.15 + 0.85 * Math.random() ** 3)); // ふつうは、強い粒は少し、弱い粒はたくさん
  }
  // 素材ごとの音の大きさを、そろえる
  const loud = Math.sqrt(sides.reduce((sum, side) => sum + side.reduce((a, v) => a + v * v, 0), 0) / (length * 2));
  return Tone.ToneAudioBuffer.fromArray(sides.map((side) => side.map((v) => (v * 0.1) / loud)));
}
// 短く響いて消える粒。low〜high = 高さ(Hz), secs = 消える速さ
const pebble = (low: number, high: number, secs: readonly [number, number]): Grit => (put, rate, hard) => {
  const step = (sweep([low, high], Math.random()) * Math.PI * 2) / rate,
    fade = mix(...secs, Math.random()) * rate;
  for (let i = 0; i < fade * 6; i++) put(i, hard * Math.sin(i * step) * Math.exp(-i / fade));
};
// 低いうなりのひとかたまり。ふくらんで、しぼむ
const heave: Grit = (put, rate, hard) => {
  const step = (sweep([34, 82], Math.random()) * Math.PI * 2) / rate,
    long = mix(0.09, 0.24, Math.random()) * rate;
  for (let i = 0; i < long; i++) put(i, hard * Math.sin(i * step) * Math.sin((i / long) * Math.PI) ** 2);
};
const createSoils = () => ({
  sand: SAND.map((many) => createSoil(many, pebble(700, 9000, [0.0003, 0.0012]), true)),
  taps: TAPS.map((many) => createSoil(many, (put, _, hard) => put(0, Math.random() < 0.5 ? hard : -hard), true)),
  rocks: createSoil(85, pebble(170, 1500, [0.003, 0.016])),
  rubble: createSoil(420, pebble(80, 1100, [0.004, 0.02])), // 岩が割れる
  heaves: createSoil(26, heave),
});
type Soils = ReturnType<typeof createSoils>;
// 流し始める場所は、毎回ばらばら。同じ粒が、同時に鳴らないように
const pour = (soil: Tone.ToneAudioBuffer) => new Tone.ToneBufferSource({ url: soil, loop: true }).start(Tone.now(), Math.random() * SOIL);

// 細かい粒: ノイズの「ツッ」と、澄んだ「チッ」
const GRAIN_TIME = 0.026; // 1 粒の長さ(秒)
function createGrains({ high }: Master, rest: Rest, { white }: Noises, voices: number) {
  const all = new Tone.Gain(1),
    wake = rest.add(all, high);
  const ticks = Array.from({ length: voices }, (_, i) => {
    const pan = new Tone.Panner(0).connect(all),
      gain = new Tone.Gain(0).connect(pan),
      filter = filterOf('bandpass', DRAW_TONE[0], 3).connect(gain);
    white[i % 2].connect(filter);
    return { pan: pan.pan, gain: gain.gain, tone: filter.frequency };
  });
  const pings = Array.from({ length: voices / 2 }, () => {
    const pan = new Tone.Panner(0).connect(all);
    return { pan, synth: new Tone.MembraneSynth({ pitchDecay: 0.005, octaves: 1.7, envelope: { attack: 0.001, decay: 0.015, sustain: 0, release: 0.01 } }).connect(pan) };
  });
  const tickPool = createPool(ticks, GRAIN_TIME + 0.004),
    pingPool = createPool(pings, GRAIN_TIME + 0.004);
  // at = 時刻, tone = 高さ(Hz), pan = 左右(-1〜1)
  return (at: number, tone: number, pan: number, velocity: number) => {
    const side = clamp(pan, -1, 1),
      hard = clamp01(velocity);
    wake(at + 0.5);
    if (Math.random() < PING) {
      const ping = pingPool.take(at, GRAIN_GAP);
      if (!ping) return false;
      ping.pan.pan.setValueAtTime(side, at);
      ping.synth.triggerAttackRelease(tone, 0.016, at, hard * 0.4);
      return true;
    }
    const tick = tickPool.take(at, GRAIN_GAP);
    if (!tick) return false;
    tick.pan.setValueAtTime(side, at);
    tick.tone.setValueAtTime(tone, at);
    tick.gain.setValueAtTime(0, at);
    tick.gain.linearRampToValueAtTime(hard, at + 0.001);
    tick.gain.exponentialRampToValueAtTime(TINY, at + 0.016);
    tick.gain.linearRampToValueAtTime(0, at + GRAIN_TIME);
    return true;
  };
}

// 低い一撃
function createDrums(out: Tone.ToneAudioNode, rest: Rest, count: number, busy: number, options: { pitchDecay: number; octaves: number; decay: number; volume?: number }) {
  const { decay, ...pitch } = options,
    all = new Tone.Gain(1);
  const drums = Array.from({ length: count }, () => new Tone.MembraneSynth({ ...pitch, envelope: { attack: 0.001, decay, sustain: 0, release: 0.05 } }).connect(all));
  return { pool: createPool(drums, busy), decay, wake: rest.add(all, out) };
}

// 地を這う低音。ずっと鳴っていて、フィルターと音量だけが動く
function createDrone({ duck }: Master) {
  const gain = new Tone.Gain(0).connect(duck),
    filters = [filterOf('lowpass', DRONE_OPEN[0]), filterOf('lowpass', DRONE_OPEN[0])];
  filters[0].chain(filters[1], gain);
  const steady = { attack: 0.5, decay: 0, sustain: 1, release: 1 };
  new Tone.FMSynth({ harmonicity: 0.5, modulationIndex: 1.2, oscillator: { type: 'sine' }, modulation: { type: 'sine' }, envelope: steady, modulationEnvelope: steady, volume: 0 }).connect(filters[0]).triggerAttack(DRONE_NOTE);
  return { gain, filters };
}

// 吹き抜ける風: 高さと左右が、鳴りながら動く。tone = 高さ(Hz)[はじめ, いちばん強いとき, 終わり]
interface Swoosh {
  at: number;
  tone: readonly [number, number, number];
  rise: number;
  fall: number;
  pan: readonly [from: number, to: number];
  run?: number; // 左右に動く速さ(秒)。なければ、鳴っている間ずっと同じ速さで動く
  velocity: number;
}
function createSwoosh(out: Tone.ToneAudioNode, rest: Rest, noises: Tone.ToneAudioNode[], count: number, Q: number, type: BiquadFilterType = 'bandpass') {
  const winds = Array.from({ length: count }, (_, i) => {
    const pan = new Tone.Panner(0),
      gain = new Tone.Gain(0).connect(pan),
      filter = filterOf(type, 1000, Q).connect(gain);
    noises[i % noises.length].connect(filter);
    return { pan: pan.pan, gain: gain.gain, tone: filter.frequency, until: -Infinity, wake: rest.add(pan, out) };
  });
  return ({ at, tone, rise, fall, pan, run, velocity }: Swoosh) => {
    const wind = winds.find(({ until }) => until <= at);
    if (!wind || velocity < 0.01) return false;
    const top = at + rise,
      end = top + fall;
    wind.until = end + 0.01;
    wind.wake(end + 0.05);
    wind.gain.setValueAtTime(TINY, at);
    wind.gain.exponentialRampToValueAtTime(velocity, top);
    wind.gain.setTargetAtTime(0, top, fall / 4.5);
    wind.gain.setValueAtTime(0, end);
    wind.tone.setValueAtTime(tone[0], at);
    wind.tone.exponentialRampToValueAtTime(tone[1], top);
    wind.tone.exponentialRampToValueAtTime(tone[2], end);
    const [from, to] = pan.map((n) => clamp(n, -1, 1));
    wind.pan.setValueAtTime(from, at);
    if (run) wind.pan.setTargetAtTime(to, at, run);
    else wind.pan.linearRampToValueAtTime(to, end);
    return true;
  };
}

// グオーン 1 つ
function createRoar({ mid, low }: Master, rest: Rest, { white, pink, brown }: Noises, i: number) {
  const pan = new Tone.Panner(0),
    gain = new Tone.Gain(0).connect(pan),
    jet = new Tone.Delay({ delayTime: ROAR_JET[0], maxDelay: 0.03 }).connect(gain),
    both = new Tone.Gain(1).connect(gain).connect(jet),
    body = filterOf('bandpass', ROAR_BODY[0], 1.1).connect(new Tone.Gain(2.4).connect(both)),
    edge = filterOf('bandpass', ROAR_EDGE[0], 0.8).connect(both),
    fizz = new Tone.Gain(0).connect(both);
  brown.connect(body);
  pink[i % 2].connect(edge);
  white[i % 2].connect(filterOf('highpass', 5000).connect(fizz));
  const weight = new Tone.Gain(0.8); // 重さは、低い音のほうへも
  gain.connect(weight);
  const wakes = [rest.add(pan, mid), rest.add(weight, low)];
  return { pan, gain, jet, body, edge, fizz, wake: (until: number) => wakes.forEach((wake) => wake(until)) };
}

// 声の音 1 つ。流れる砂と、その粒が 5 つの音程で響く「歌」
function createThroat({ mid, space }: Master, rest: Rest, { sand, taps }: Soils) {
  const pan = new Tone.Panner({ pan: 0, channelCount: 2 }),
    far = new Tone.Gain(0.3), // 少しだけ、広い空間へ
    gain = new Tone.Gain(0).connect(pan),
    wave = new Tone.Gain(1).connect(gain),
    mouths = [filterOf('lowpass', MOUTH_SHUT, 1.3), filterOf('lowpass', MOUTH_SHUT, 0.6)], // 口: 開いて、閉じる
    swirl = new Tone.ToneOscillatorNode({ type: 'sine', frequency: 1 }).start(), // 竜巻の羽根が通るたびに、濃く・薄く
    depth = new Tone.Gain(0);
  pan.connect(far);
  mouths[0].chain(mouths[1], wave);
  swirl.connect(depth);
  depth.connect(wave.gain);
  // まばらな粒と、密な粒
  const mixed = (soils: Tone.ToneAudioBuffer[]) =>
    soils.map((soil) => {
      const amount = new Tone.Gain(0);
      pour(soil).connect(amount);
      return amount;
    });
  const dry = mixed(sand),
    core = mixed(taps),
    grit = new Tone.Gain(0).connect(mouths[0]),
    song = new Tone.Gain(0).connect(mouths[0]);
  for (const amount of dry) amount.connect(grit);
  const rings = CHORD.map(() => {
    const gain = new Tone.Gain(0).connect(song),
      ring = filterOf('bandpass', 1000, RING).connect(gain);
    for (const amount of core) amount.connect(ring);
    return { hz: ring.frequency, gain: gain.gain };
  });
  const wakes = [rest.add(pan, mid), rest.add(far, space)];
  return { pan: pan.pan, gain: gain.gain, mouths, amounts: [dry, core], grit: grit.gain, song: song.gain, rings, swirl, depth, note: -1, since: 0, open: 0, quiet: true, wake: (until: number) => wakes.forEach((wake) => wake(until)) };
}

// 地響き 1 つ。低いうなりと、岩が崩れる音
function createQuake({ duck, mid }: Master, rest: Rest, { rocks, heaves }: Soils) {
  const low = new Tone.Gain(0),
    pan = new Tone.Panner({ pan: 0, channelCount: 2 }),
    gain = new Tone.Gain(0).connect(pan),
    tone = filterOf('lowpass', QUAKE_ROCKS[0]).connect(gain),
    wakes = [rest.add(low, duck), rest.add(pan, mid)];
  low.channelCount = 1; // 低い音は、いつも真ん中
  low.channelCountMode = 'explicit';
  pour(heaves).connect(low);
  pour(rocks).connect(tone);
  return { low, pan, gain, tone, wake: (until: number) => wakes.forEach((wake) => wake(until)) };
}

function createGraph() {
  const master = createMaster(),
    noises = createNoises(),
    rest = createRest(),
    soils = createSoils(),
    { low, hit, mid } = master;
  return {
    master,
    rest,
    ambient: options.ambient ? createAmbient(master.ambient, noteHz) : null,
    drone: createDrone(master),
    draw: createGrains(master, rest, noises, GRAIN_VOICES),
    spark: createGrains(master, rest, noises, GRAIN_VOICES),
    accent: createGrains(master, rest, noises, ACCENT_VOICES),
    water: createDrums(low, rest, WATER_VOICES, 0.6, { pitchDecay: 0.05, octaves: 4, decay: 0.85, volume: 4 }),
    slap: createDrums(hit, rest, WATER_VOICES, 0.35, { pitchDecay: 0.045, octaves: 3, decay: 0.38, volume: 2 }), // 水面のへこみの胴
    burst: createSwoosh(hit, rest, noises.pink, 3, 0.7, 'lowpass'), // 水が割れる「ドバッ」
    spray: createSwoosh(hit, rest, [pour(soils.sand[1]), pour(soils.sand[1])], 4, 0.45), // しぶき。一撃で下げられない hit へ
    dance: createGrains(master, rest, noises, GRAIN_VOICES),
    impact: createDrums(low, rest, IMPACT_VOICES, 0.45, { pitchDecay: 0.08, octaves: 3, decay: 0.7, volume: 3 }),
    punch: createDrums(hit, rest, IMPACT_VOICES, 0.25, { pitchDecay: 0.05, octaves: 2.2, decay: 0.32, volume: 3 }), // どんっの胴
    roars: Array.from({ length: ROAR_SLOTS }, (_, i) => createRoar(master, rest, noises, i)),
    gust: createSwoosh(mid, rest, noises.white, 6, 0.9), // しゅぱっ・しぶき
    crack: createSwoosh(hit, rest, [pour(soils.rubble), pour(soils.rubble)], 6, 0.8, 'lowpass'), // 岩が割れる音
    throats: Array.from({ length: VOICE_SLOTS }, () => createThroat(master, rest, soils)),
    quakes: Array.from({ length: QUAKE_SLOTS }, () => createQuake(master, rest, soils)),
  };
}

// ---------- 画面からの知らせ ----------
export interface Head {
  fast: number; // 描く速さ(0..1)
  x: number; // 左右(-1..1)
  y: number; // 高さ(0..1)
  turn: number; // 曲がる速さ(0..1)
}
// 動いている山
export interface Quake {
  fast: number; // 動く速さ × 見えている濃さ(0..1)
  x: number; // 左右(-1..1)
}
export interface Singing {
  on: boolean; // いま話しているか
  loud: number; // 大きさ × 見えている濃さ(0..1)
  asked: number; // いまの声の大きさそのもの(0..1)。画面の波が育つ前の、話し始めに使う
  pitch: number; // 見た目の高さ(0..1)
  hz: number; // 実際の声の高さ
  wave: readonly number[]; // 声の波形 1 周期(16 点)
  clear: number; // 音程のはっきりさ(0..1)
  bright: number; // 音色の明るさ(0..1)
  hit: number; // 急に大きくなった衝撃(0..1)
  spin: number; // 羽根が通る回数(1 秒あたり)
  side: number; // 声が入ってくる側(1 = 左, -1 = 右)
}

// 人を音に割り当てる。空いていれば自分だけの音、なければ、いちばん近い人のいる音に加わる
export function createSeats<T>(count: number, far: (a: T, b: T) => number) {
  const seats: T[][] = Array.from({ length: count }, () => []);
  return (people: T[]) => {
    const here = new Set(people);
    for (const seat of seats) for (let i = seat.length - 1; i >= 0; i--) if (!here.delete(seat[i])) seat.splice(i, 1);
    for (const v of here) {
      const away = (seat: T[]) => (seat.length ? seat.reduce((sum, other) => sum + far(other, v), 0) / seat.length : -1);
      seats.reduce((a, b) => (away(b) < away(a) ? b : a)).push(v);
    }
    return seats;
  };
}
// 同じ音にいる人は、順番に鳴る。混ぜて平均すると、誰の声でもなくなるため
export const whoseTurn = <T>(people: T[], now: number) => people[Math.floor(now / VOICE_TURN) % people.length];

export function createSound() {
  let audio: ReturnType<typeof createGraph> | null = null; // 開始前は null。null の間は音を鳴らさない
  let speaker: HTMLAudioElement | null = null; // Safari だけ
  let ready = false;
  let flick = 0, // はじいた勢い。すぐ消える
    flickX = 0,
    spark = 0, // 飛び散っている粒の多さ
    shaking = 0, // 振っている人数
    drawing = 0, // 描いている人数
    played = 0,
    lastDraw = 0,
    lastFrame = 0,
    asleep: ReturnType<typeof setTimeout> | undefined;
  const paces: number[] = []; // グオーンごとの、前のコマの速さ
  const drawTimes = createScatter(),
    sparkTimes = createScatter(),
    danceTimes = createScatter(),
    falls: { at: number; x: number; k: number }[] = [], // 舞っている粒の、落ちた時刻・場所・勢い
    seatQuake = createSeats<Quake>(QUAKE_SLOTS, (a, b) => Math.abs(a.x - b.x)),
    shaken: number[] = [], // 地響きごとの、前のコマの速さ
    seatVoice = createSeats<Singing>(VOICE_SLOTS, (a, b) => Math.abs(a.pitch - b.pitch)),
    seatHead = createSeats<Head>(ROAR_SLOTS, (a, b) => Math.abs(a.x - b.x));
  let lastGust = -Infinity,
    lastShock = -Infinity;

  // 行き先がほとんど変わらないときは、何もしない(毎コマ、全部の音に予約を入れると重い)
  const goals = new WeakMap<object, number>();
  function glide(param: { rampTo(value: number, time: number): unknown }, to: number, time: number, coarse = 0.01) {
    const was = goals.get(param);
    if (was !== undefined && Math.abs(to - was) <= Math.abs(was) * coarse) return;
    goals.set(param, to);
    param.rampTo(to, time);
  }
  function strike({ pool, decay, wake }: ReturnType<typeof createDrums>, gap: number, note: number, velocity: number, at = Tone.now()) {
    const drum = pool.take(at, gap);
    if (!drum) return false;
    wake(at + decay + 0.2);
    drum.triggerAttackRelease(note, decay, at, clamp01(velocity));
    played++;
    return true;
  }
  // 一撃の瞬間に、ほかの音をすっと下げて、すぐ戻す
  function duck(k: number) {
    const at = Tone.now();
    for (const { gain, depth } of audio!.master.ducks) {
      gain.cancelScheduledValues(at);
      gain.setTargetAtTime(1 - depth * k, at, 0.004);
      gain.setTargetAtTime(1, at + DUCK_TIME[0], DUCK_TIME[1]);
    }
  }
  function gust(wind: Omit<Swoosh, 'at'>) {
    const at = Tone.now();
    if (at - lastGust < SWOOSH_GAP || !audio!.gust({ at, ...wind })) return;
    lastGust = at;
    played++;
  }
  const count = (rang: boolean) => void (played += Number(rang));

  function breathe(energy: number, voices: Singing[], shakers: number, quakes: Quake[]) {
    if (!audio) return;
    const { drone, throats } = audio,
      now = Tone.now(),
      dt = Math.min(0.05, now - lastFrame);
    lastFrame = now;
    audio.rest.sweep(now);
    shaking = shakers;
    const open = 1 - Math.exp(-energy * ENERGY);
    for (const filter of drone.filters) glide(filter.frequency, sweep(DRONE_OPEN, open), DRONE_FOLLOW);
    glide(drone.gain.gain, mix(LEVEL.drone[0], LEVEL.drone[1], open), DRONE_FOLLOW);
    audio.ambient?.breathe(open, now, glide);

    // 振りで飛び散る粒
    const many = Math.min(1, spark);
    for (const at of sparkTimes.times(now, now + dt, SPARK_RATE * many)) {
      const hard = LEVEL.spark * crowdGain(shaking) * (0.25 + 0.75 * Math.random() ** 2) * mix(0.35, 1, many);
      count(audio.spark(at, sweep(SPARK_TONE, Math.random()), Math.random() * 2 - 1, hard));
    }
    spark = many * Math.exp(-dt / SPARK_FADE);

    // 声
    const seats = seatVoice(voices),
      soft = crowdGain(voices.length) / Math.sqrt(Math.max(1, seats.filter((group) => group.length).length * 0.5));
    throats.forEach((throat, i) => {
      const group = seats[i].filter((v) => v.on),
        { mouths, rings } = throat;
      if (!group.length) {
        // 「〜んn」: 閉じながら、低くこもって消える
        glide(throat.gain, 0, VOICE_END);
        for (const { frequency } of mouths) glide(frequency, MOUTH_END, VOICE_END * 0.75);
        throat.open *= Math.exp(-dt / 0.2);
        throat.quiet = true;
        return;
      }
      const v = whoseTurn(group, now),
        { loud, asked, hz, bright, clear, side, hit } = v,
        voiced = clamp01((clear - 0.35) / 0.4),
        push = Math.max(loud, 0.85 * asked),
        first = throat.quiet && throat.open < 0.1; // 新しい声
      if (first) throat.since = now;
      throat.quiet = false;
      throat.wake(now + 1.2);
      throat.open += (1 - throat.open) * (1 - Math.exp(-dt / VOICE_OPEN));
      // 「ｳｳうう」から「ああああ」へ開く。大きく明るい声ほど広く。急な大声では、ぐっと広がる
      const wide = sweep(MOUTH_WIDE, clamp01(push * 0.75 + bright * 0.35)) * (1 + 0.7 * hit),
        mouth = sweep([MOUTH_SHUT, wide], throat.open);
      for (const { frequency } of mouths) glide(frequency, mouth, first ? 0.002 : 0.025);
      glide(throat.gain, soft * mix(VOICE_LEAST, 1, Math.pow(push, 1.2)) * (1 + 0.25 * hit), first ? 0.008 : VOICE_FOLLOW);
      // 大きな声ほど、密な流れへ
      for (const [thin, thick] of throat.amounts) {
        glide(thin.gain, Math.sqrt(1 - push), VOICE_FOLLOW);
        glide(thick.gain, Math.sqrt(push), VOICE_FOLLOW);
      }
      // 息の音(「し」「す」)では、芯が消えて、粒だけになる
      glide(throat.grit, LEVEL.sand * mix(2, 1, voiced), VOICE_FOLLOW);
      glide(throat.song, LEVEL.song * voiced, VOICE_FOLLOW);
      // 流れの芯: 声の高さで音程が、声色(倍音)で 5 つの音の混ざり方が決まる
      throat.note = noteOf(hz * 2 ** SONG_UP, throat.note);
      const [a, b, c, d, e, f, g] = partialsOf(v.wave);
      [a, b, c, Math.hypot(d, e), Math.hypot(f, g)].forEach((amount, h) => {
        const { hz, gain } = rings[h],
          tone = noteHz(throat.note + CHORD[h]);
        glide(hz, tone, first ? 0.002 : 0.03);
        glide(gain, amount * Math.sqrt(1000 / tone), 0.04, 0.05);
      });
      // 入ってくる側から、向こう側へ流れていく
      const across = clamp01((now - throat.since) / VOICE_CROSS);
      glide(throat.pan, side * mix(-0.75, 0.35, across), 0.05);
      glide(throat.swirl.frequency, Math.max(0.1, v.spin), 0.05);
      glide(throat.depth.gain, mix(...VOICE_SWIRL, push), 0.05);
    });

    // 地響き
    seatQuake(quakes).forEach((group, i) => {
      const { low, pan, gain, tone, wake } = audio!.quakes[i],
        fast = Math.max(0, ...group.map((quake) => quake.fast)),
        time = QUAKE_FOLLOW[fast > (shaken[i] ?? 0) ? 0 : 1],
        level = crowdGain(quakes.length) * Math.pow(fast, 0.7);
      shaken[i] = fast;
      if (fast) wake(now + 1.2);
      glide(low.gain, LEVEL.rumble * level, time);
      glide(gain.gain, LEVEL.rocks * level, time);
      glide(tone.frequency, sweep(QUAKE_ROCKS, fast), time);
      if (group.length) glide(pan.pan, group.reduce((sum, { x }) => sum + x, 0) / group.length, 0.05);
    });
  }
  // 舞う粒: 飛び上がって落ちる動きに合わせて、高さが上がって下がり、左右へ広がりながら、まばらになる
  function dance(now: number, dt: number) {
    while (falls.length && now - falls[0].at > DANCE_TIME) falls.shift();
    const many = falls.map(({ at, k }) => k * Math.pow(1 - clamp01((now - at) / DANCE_TIME), 1.3)),
      total = many.reduce((a, b) => a + b, 0);
    for (const at of danceTimes.times(now, now + dt, DANCE_RATE * Math.min(1.5, total))) {
      let left = Math.random() * total,
        i = 0;
      while (i < falls.length - 1 && (left -= many[i]) > 0) i++;
      const age = clamp01((at - falls[i].at) / DANCE_TIME),
        high = clamp01(0.35 + 2.6 * age - 3 * age * age + 0.35 * (Math.random() - 0.5)), // 投げ上げた粒の高さ
        wide = DANCE_WIDE * (0.25 + 0.75 * Math.sqrt(age)),
        hard = LEVEL.dance * crowdGain(drawing) * falls[i].k * mix(0.85, 0.3, age) * (0.25 + 0.75 * Math.random() ** 2);
      count(audio!.dance(at, sweep(DANCE_TONE, high), falls[i].x + (Math.random() * 2 - 1) * wide, hard));
    }
  }

  return {
    // ブラウザは操作があるまで音を出せないので、最初のクリックで開始する
    async start() {
      if (audio || !options.sound) return;
      if (!ready) Tone.setContext(new Tone.Context({ latencyHint: BUFFER as unknown as AudioContextLatencyCategory, lookAhead: 0 })); // Tone.js は、いつも 0.1 秒先に鳴らす。曲の演奏には安全だが、指の動きには遅れて聞こえるので 0 にする
      ready = true;
      if (SAFARI) speaker ??= openSpeaker();
      await Promise.all([Tone.start(), speaker?.play()]); // 操作の直後でないと許されないので、同時に始める
      audio ??= createGraph();
    },
    // 指を置いた・床へ軽く押し付けた: 小さな粒。y = 高さ(0..1), x = 左右(-1..1), k = 強さ(0..1)
    tick(y: number, x = 0, k = 1) {
      if (!audio) return;
      flick = Math.max(flick, 0.6 * k);
      flickX = x;
      count(audio.accent(Tone.now(), sweep(DRAW_TONE, clamp01(0.4 + 0.6 * y)), x, LEVEL.draw * k * crowdGain(drawing)));
    },
    // しゅぱっ: はじいた・速く放った。way = 動いた向き(左右。-1..1), k = 強さ(0..1)
    flick(y: number, x: number, way: number, k: number) {
      if (!audio) return;
      const at = Tone.now(),
        level = LEVEL.flick * crowdGain(drawing) * mix(0.45, 1, k);
      gust({ tone: [900, sweep([4500, 8500], clamp01(0.5 * y + 0.5 * k)), 2400], rise: FLICK_RISE, fall: FLICK_TAIL * mix(0.7, 1.2, k), pan: [x - way * 0.15, x + way * 0.8], velocity: level });
      for (const late of [0, 0.011, 0.026]) count(audio.accent(at + FLICK_RISE + late, sweep(DRAW_TONE, clamp01(0.5 + 0.5 * Math.random())), x + way * 0.2, level * (1 - late * 20)));
      flick = 1;
      flickX = x + way * 0.4;
    },
    // 水面に落ちた。k = 勢い(0..1)
    thud(k: number, x = 0) {
      if (!audio) return;
      const at = Tone.now(),
        hard = mix(0.55, 1, Math.sqrt(k)); // 弱い落下でも、はっきり聞こえるように
      if (strike(audio.water, WATER_GAP, mix(46, 37, k), LEVEL.water * hard, at)) {
        duck(mix(0.5, 1, k)); // 勢いがあるほど、深く
        strike(audio.slap, 0, mix(105, 80, k), LEVEL.slap * hard, at);
        count(audio.burst({ at, tone: [1700, 1300, 140], rise: 0.004, fall: 0.6 * mix(0.7, 1.1, k), pan: [x * 0.6, x * 0.3], velocity: LEVEL.burst * hard }));
      }
      count(audio.accent(at, 5500, x, LEVEL.drop * hard));
      // 左右へ飛び散るしぶき。舞う粒は、毎コマ dance で
      for (const way of [-1, 1]) {
        const vary = 0.9 + 0.2 * Math.random();
        count(audio.spray({ at, tone: [SPRAY_TONE[0], SPRAY_TONE[1] * vary, SPRAY_TONE[2]], rise: 0.012, fall: SPRAY_TIME * mix(0.7, 1.1, k) * vary, pan: [x + way * 0.15, x + way * DANCE_WIDE], run: 0.2, velocity: LEVEL.spray * hard * crowdGain(drawing) }));
      }
      falls.push({ at, x, k: hard });
      flick = Math.max(flick, 0.5 * k);
      flickX = x;
    },
    // どんっ。k = 強さ(0..1), big = 画面を走る大きな波が出たか(岩の割れる音も鳴る), x = 山の場所(-1..1)。
    // 低い一撃・胴・岩の割れる音を、全部同じ瞬間に始める。ずらすと、別々の音に聞こえる
    impact(k: number, big: boolean, x = 0) {
      if (!audio) return;
      const at = Tone.now(),
        crowd = 1 - Math.exp(-Math.max(0, shaking - 1) / 8),
        level = crowdGain(shaking) * mix(0.25, 1, k),
        vary = 0.92 + 0.16 * Math.random();
      if (strike(audio.impact, mix(...IMPACT_GAP, crowd), mix(48, 36, k) * vary, LEVEL.impact * level, at)) {
        duck(big ? k : 0.4 * k);
        strike(audio.punch, 0, mix(98, 72, k) * vary, LEVEL.punch * level, at);
      }
      if (!big || at - lastShock < mix(...SHOCK_GAP, crowd)) return;
      lastShock = at;
      for (const way of [-1, 1]) {
        const tone = CRACK_TONE[0] * (0.8 + 0.4 * Math.random());
        count(audio.crack({ at, tone: [tone, tone, CRACK_TONE[1]], rise: 0.002, fall: SHOCK_TIME * mix(0.75, 1.1, k), pan: [x * 0.3 + way * SHOCK_WIDE, way], run: SHOCK_RUN, velocity: LEVEL.crack * level }));
      }
    },
    // 振りで、粒が飛んだ。grains = 画面で飛んだ粒の数
    sparks(grains: number) {
      if (audio) spark += (SPARK_LATE * grains) / SPARK_FULL;
    },
    // 毎コマ: 描いている人の、速さと場所
    update(heads: Head[]) {
      if (!audio) return;
      const now = Tone.now(),
        dt = Math.min(0.05, now - lastDraw);
      lastDraw = now;
      drawing = heads.length;
      dance(now, dt);
      const pace = heads.map(({ fast }) => (fast > 0.01 ? Math.pow(fast, 0.7) : 0)),
        total = pace.reduce((a, b) => a + b, 0),
        rate = DRAW_RATE * (1 - Math.exp(-1.3 * total) + flick);
      for (const at of drawTimes.times(now, now + dt, rate)) {
        // 誰の粒かは、速さに合わせてくじ引き。左右と高さは、その人のいる所
        let left = Math.random() * (total + flick),
          i = 0;
        while (i < heads.length && (left -= pace[i]) > 0) i++;
        const k = pace[i] ?? 1,
          { x, y } = heads[i] ?? { x: flickX, y: 0.7 },
          tone = sweep(DRAW_TONE, clamp01(0.5 * k + 0.25 * y + 0.35 * Math.random())),
          hard = LEVEL.draw * crowdGain(drawing) * mix(0.18, 0.85, k) * (0.3 + 0.7 * Math.random() ** 2);
        count(audio.draw(at, tone, x * 0.8 + (Math.random() - 0.5) * 0.4, hard));
      }
      flick *= Math.exp(-dt / FLICK_FADE);
      if (flick < TINY) flick = 0;

      // グオーン
      const groups = seatHead(heads),
        busy = groups.filter((group) => group.some(({ fast }) => fast > 0.05)).length,
        soft = crowdGain(drawing) / Math.sqrt(Math.max(1, busy));
      audio.roars.forEach((roar, i) => {
        const group = groups[i],
          sum = group.reduce((all, { fast }) => all + fast, 0),
          mean = (key: 'x' | 'turn') => (sum > TINY ? group.reduce((all, head) => all + head[key] * head.fast, 0) / sum : 0),
          fast = Math.max(0, ...group.map((head) => head.fast)), // いちばん速い人の動きに、音の形を合わせる
          turn = mean('turn'),
          up = fast > (paces[i] ?? 0),
          time = ROAR_FOLLOW[up ? 0 : 1],
          k = Math.pow(fast, 0.75);
        paces[i] = fast;
        if (fast > 0.015) roar.wake(now + 1);
        glide(roar.gain.gain, fast > 0.015 ? LEVEL.roar * soft * Math.pow(fast, 0.8) : 0, time);
        glide(roar.body.frequency, sweep(ROAR_BODY, k), time);
        glide(roar.edge.frequency, sweep(ROAR_EDGE, k), time);
        glide(roar.jet.delayTime, sweep(ROAR_JET, clamp01(k - ROAR_TURN * turn)), time);
        glide(roar.fizz.gain, 0.16 * Math.pow(fast, 1.4), time);
        if (group.length) glide(roar.pan.pan, mean('x') * 0.85, 0.04);
      });
    },
    // 毎コマ: 全体の勢いの合計(1 人が全力 = 1)と、いま出ている声と、振っている人数と、動いている山
    breathe(energy: number, voices: Singing[], shakers: number, quakes: Quake[] = []) {
      if (!audio) return;
      breathe(energy, voices, shakers, quakes);
      // 画面が止まったら(別のタブを開いたときなど)、鳴りっぱなしにしない
      clearTimeout(asleep);
      asleep = setTimeout(() => breathe(0, [], 0, []), 500);
    },
    // 確認用: 出口の音と、低い音・高い音(残響の前)を、そのまま見る道具と、鳴らした数
    probe() {
      if (!audio) return null;
      const tap = (node: Tone.ToneAudioNode) => {
        const meter = new Tone.Analyser({ type: 'waveform', size: 4096, channels: 2 });
        node.connect(meter);
        return () => meter.getValue() as Float32Array[]; // [左, 右]
      };
      // 計算が間に合わずに途切れた長さの合計(ミリ秒)。数えてくれないブラウザでは null
      const raw = Tone.getContext().rawContext as unknown as { _nativeContext?: { playbackStats?: { underrunDuration: number } } },
        stats = raw._nativeContext?.playbackStats,
        lost = () => (stats ? Math.round(stats.underrunDuration * 1000) : null);
      const { ceiling, deep, hit, high } = audio.master;
      return { out: tap(ceiling), low: tap(deep), mid: tap(hit), high: tap(high), played: () => played, lost };
    },
  };
}
export type Sound = ReturnType<typeof createSound>;

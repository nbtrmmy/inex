// 声の形: 口の形とその人の声質(どの高さの音が強いか)から、波の輪郭を決める。
// 手元の線(pad.ts)と、スクリーンの波の輪郭(voice-burst.ts)で、同じ計算を使う。だから、手元で見えた自分の声の形が、そのままスクリーンに出る。
// 波形そのものは使わない: 1 周期の大きなうねりは、声の高さでほぼ決まってしまい、「あ」も「お」も同じに見える

// 音の高さを 7 つに分けた、その境目(Hz)。「あいうえお」の違いは、300〜2500 Hz のどこが強いかに出る
const EDGES = [200, 400, 650, 950, 1400, 2000, 2900, 4200];
export const BANDS = EDGES.length - 1;
export const SOUND_N = 4; // 子音と音の切れ目 [息, 弾ける音, 閉じた響き, 拍]
const DEPTH = 36; // いちばん強い所より、これだけ弱ければ 0 (dB)
const LIFT = 6; // 高い音ほど弱く出るのを、そろえる(1 オクターブあたり dB)

const level = (peaks: number[]) => {
  const lifted = peaks.map((db, i) => db + LIFT * Math.log2(Math.sqrt(EDGES[i] * EDGES[i + 1]) / 500)),
    top = Math.max(...lifted);
  return lifted.map((db) => Math.round(Math.min(1, Math.max(0, 1 + (db - top) / DEPTH)) * 100) / 100);
};
// 音の強さの並び(dB)から。その範囲のいちばん強い所を見るので、声の高さが変わっても、形はほとんど変わらない
export function bandsOf(spectrumDb: ArrayLike<number>, sampleRate: number) {
  const hz = sampleRate / 2 / spectrumDb.length;
  return level(
    Array.from({ length: BANDS }, (_, i) => {
      let peak = -120;
      for (let k = Math.round(EDGES[i] / hz); k < EDGES[i + 1] / hz && k < spectrumDb.length; k++) if (spectrumDb[k] > peak) peak = spectrumDb[k];
      return peak;
    })
  );
}
// 届いたのが 2 周期ぶんの波形だけのとき(スペースキーでの試しなど)
export function bandsOfWave(wave: number[], hz: number) {
  const peaks = new Array<number>(BANDS).fill(-120),
    n = wave.length;
  for (let k = 1; k <= n / 4; k++) {
    let re = 0,
      im = 0;
    wave.forEach((v, i) => {
      const a = (4 * Math.PI * k * i) / n;
      re += v * Math.cos(a);
      im += v * Math.sin(a);
    });
    const at = EDGES.findIndex((edge, i) => k * hz >= edge && k * hz < EDGES[i + 1]);
    if (at >= 0) peaks[at] = Math.max(peaks[at], 20 * Math.log10(Math.hypot(re, im) / n + 1e-6));
  }
  return level(peaks);
}

// ---------- 1 音ごとの形 ----------
// 普通に話すと、1 音は約 0.13 秒しかない。音が始まるたびに、くびれから描き始めて、その間に山 1 つを描ききる。伸ばした声では、ゆったりした模様へ移る
const QUICK = 6.5; // 音の始まりに、1 秒に描く山の数
const QUICK_FOR = 0.13, QUICK_EASE = 0.1; // それが続く長さと、ゆったりした速さへ移る長さ(秒)
export const paceAt = (since: number, slow: number) => slow + Math.max(0, QUICK - slow) * Math.exp(-Math.max(0, since - QUICK_FOR) / QUICK_EASE);
export const nextTurn = (turn: number) => Math.floor(turn) + 1.5; // 新しい音の、描き始め(谷)
const FADE_DB = 17; // その音が、話の中のいちばん大きい所よりこれだけ静かなら、いちばん細い (dB)
const NECK = [0.22, 0.6, 0.035]; // [いちばん細い所, 音の切れ目でくびれる割合, くびれから戻る秒数]
// 音のかたまりの太さ(0〜1)。db = いまの大きさ, top = 最近のいちばん大きい所, since = 音が始まってからの秒数
export const lumpOf = (db: number, top: number, since: number) => Math.max(NECK[0], Math.min(1, 1 + (db - top) / FADE_DB) * (1 - NECK[1] * Math.exp(-since / NECK[2])));

// ---------- 輪郭 ----------
//  - 口の開き(open): 「い・う」で 0、「あ・お」で 1。大きなうねりの高さ
//  - 舌の前後(front): 「う・お・あ」で 0、「え」で中くらい、「い」で 1。細かく鋭い歯
//  - 残りの音域の強さ: 2〜5 番目のうねり。人ごとの声質の違いが、ここに出る
// どれも続きで変わるので、間の音や、ほかの言葉の母音も、それぞれの形になる
const OPEN = [-0.45, 0.15], FRONT = [-0.05, 0.45];
const HILL = [0.22, 1]; // 大きなうねりの高さ [閉じた口, 開いた口]
const PEAK = 0.55; // 「あ」の、2 つ目の山
const OWN = [0.5, 0.42, 0.36]; // 声質のうねり(3〜5 番目)の強さ
const TEETH = [0.5, 0.7]; // 歯の高さ [粗い歯(え), 細かい歯(い)]
const COUNT = [4, 7]; // その数(うねり 1 つあたり)

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const between = ([a, b]: number[], n: number) => clamp01((n - a) / (b - a));
export const openOf = (b: ArrayLike<number>) => between(OPEN, (b[2] + b[3]) / 2 - b[0]);
export const frontOf = (b: ArrayLike<number>) => between(FRONT, (b[5] + b[6] - b[2] - b[3]) / 2);
const tooth = (a: number) => 0.64 - Math.abs(Math.sin(a / 2)) * 1.6; // 先だけがとがった山
// 位相 at(1 で 1 周り)での、輪郭の高さ。だいたい -1〜1。sharp = 歯の高さの倍率
export function outlineAt(b: ArrayLike<number>, at: number, sharp = 1) {
  const a = at * Math.PI * 2,
    open = openOf(b),
    front = frontOf(b);
  const y =
    (HILL[0] + (HILL[1] - HILL[0]) * open) * Math.cos(a) +
    PEAK * open * between([0.4, 1], b[4]) * Math.cos(2 * a + 0.9) +
    OWN[0] * (b[1] - 0.8) * Math.cos(3 * a + 2.1) +
    OWN[1] * (b[4] - 0.5) * Math.cos(4 * a + 4.4) +
    OWN[2] * (b[6] - 0.5) * Math.cos(5 * a + 1.2) +
    sharp * TEETH[0] * front * (1 - 0.8 * front) * tooth(COUNT[0] * a) +
    sharp * TEETH[1] * front * front * tooth(COUNT[1] * a);
  return Math.min(1.25, Math.max(-1.1, y));
}
// 同じ計算を、粒のシェーダーで行う。b0 = 音域 0〜3, b1 = 音域 4〜6
const f = (n: number) => n.toFixed(4);
export const OUTLINE_GLSL = /* glsl */ `
  float openOf(vec4 b0) { return clamp(((b0.z + b0.w) * 0.5 - b0.x - ${f(OPEN[0])}) / ${f(OPEN[1] - OPEN[0])}, 0.0, 1.0); }
  float hillAt(vec4 b0, float at) { return mix(${f(HILL[0])}, ${f(HILL[1])}, openOf(b0)) * cos(at * 6.28318); } // 大きなうねりだけ(軽い)
  float tooth(float a) { return 0.64 - abs(sin(a * 0.5)) * 1.6; }
  float outlineAt(vec4 b0, vec4 b1, float at, float sharp) { // sharp = 歯の高さの倍率
    float a = at * 6.28318, open = openOf(b0), front = clamp(((b1.y + b1.z - b0.z - b0.w) * 0.5 - ${f(FRONT[0])}) / ${f(FRONT[1] - FRONT[0])}, 0.0, 1.0);
    float y = mix(${f(HILL[0])}, ${f(HILL[1])}, open) * cos(a) + ${f(PEAK)} * open * clamp((b1.x - 0.4) / 0.6, 0.0, 1.0) * cos(2.0 * a + 0.9)
      + ${f(OWN[0])} * (b0.y - 0.8) * cos(3.0 * a + 2.1) + ${f(OWN[1])} * (b1.x - 0.5) * cos(4.0 * a + 4.4) + ${f(OWN[2])} * (b1.z - 0.5) * cos(5.0 * a + 1.2);
    if (front * sharp > 0.0) y += sharp * (${f(TEETH[0])} * front * (1.0 - 0.8 * front) * tooth(${f(COUNT[0])} * a) + ${f(TEETH[1])} * front * front * tooth(${f(COUNT[1])} * a));
    return clamp(y, -1.1, 1.25);
  }
`;

// 奥行き: 波は、手前を横切りながら横からの姿を見せ、だんだん奥へ曲がって、反対側の地平線の上の空へ抜けていく(川が曲がっていくように)。
// 長さ・高さ・厚みが、どこでも同じ割合で小さくなるので、波の形は崩れない(割合がずれると、山が詰まって、とげのようになる)
export const NEAR_BIG = 1.2; // 入口での大きさ(1 = 線を描く面。world.ts)
export const FAR_BIG = [0.3, 0.12] as const; // 向こう側での大きさ [小さな声, 大きな声]。大きな声ほど、遠くまで届く。大きな声の先は、振って動かせるいちばん奥の山(PLACES の 8.6)と同じ遠さ(1 ÷ 8.6)
export const AIM = [0.46, 0.56] as const; // 抜けていく先(画面の幅に対する割合。0 = 真ん中, 正 = 入口の反対側)。人ごとに決まっていて、大勢でも 1 か所に集まらない
export const CLIMB = [1.0, 0.35] as const; // 向こう側で、地平線を越えて、空へ昇る高さ(画面で) [低い声, 高い声]
// 手前側は、太さだけを少し増す。筒の口はほとんどこちらへ向けない(向けると、前と後ろの筋が混ざって、横からの形が見えなくなる)
export const FACE_TO = [0.15, 0.75] as const; // 画面の上の道のりで、[ここまでは、いっぱいに太く, ここで、もとの太さに戻る]
export const FACE = [0.15, 0.4] as const; // 入口での太さを、どれだけ増すか [低い声(もともと太い), 高い声]
export const FACE_LIFT = [0.5, -0.5] as const; // そのとき、画面の真ん中へ寄せる高さ(上と下のふちが、画面に収まるように)[低い声, 高い声]
export const facingAt = (gone: number) => {
  const k = Math.min(1, Math.max(0, (FACE_TO[1] - gone) / (FACE_TO[1] - FACE_TO[0])));
  return k * k * (3 - 2 * k);
};
export const TURN = 2.3; // 奥へ曲がり始める遅さ(大きいほど、長く横切ってから、急に奥へ曲がる)
// 道のり k(0 = 入口, 1 = 向こう側)の所の、大きさ big と、画面の上で進んだ割合 gone。far = 向こう側での大きさ。
// gone は big を足し合わせたもの。画面で進む長さが、いつもその場所の大きさに比例するので、山の形が詰まらない
export const wayAt = (k: number, far: number) => {
  const less = (NEAR_BIG - far) * k ** TURN;
  return { big: NEAR_BIG - less, gone: (k * (NEAR_BIG - less / (TURN + 1))) / (NEAR_BIG - (NEAR_BIG - far) / (TURN + 1)) };
};

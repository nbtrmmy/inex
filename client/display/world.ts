// 世界の寸法と、みんなが使う小さな計算
export const WORLD_H = 10; // ワールドの高さ(横幅は画面比率で決まる)
export const FLOOR_Y = -3.2; // 床の高さ。玉もしぶきも煙も、これより下へは行かない

export const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));
export const clamp01 = (k: number) => clamp(k, 0, 1);
export const mix = (a: number, b: number, k: number) => a + (b - a) * k;
export const smooth = (k: number) => k * k * (3 - 2 * k);
export const f = (n: number) => n.toFixed(4); // シェーダーへは必ず小数で渡す(1 と書くと整数になって壊れる)

// ---------- 奥行き: 高さで決まる ----------
// 上へ行くほど奥(小さく暗い)、下の床へ近づくほど手前(大きく明るい)。誰でも上にも下にも行けるので、人によるちがいではなく「いる高さ」のちがい。
// 落ちる玉は手前へ近づいて大きくなり、浮かぶ玉は遠ざかって小さくなる
const TOP_REF = 4.4; // いちばん奥になる高さ(スマホの上端より少し上)
const DEPTH_SIZE = [0.24, 2.4] as const; // 大きさの倍率 [これより小さくはならない, 水面の近く]。その間は、下の lineAt の遠さで決まる
const DEPTH_FALL = 1.25; // 遠さで、どれだけ小さくなるか(1 = 本物の遠近)
const DEPTH_LIGHT = [0.12, 0.95] as const; // 明るさの倍率(奥, 手前)
const nearAt = (y: number) => clamp01((TOP_REF - y) / (TOP_REF - FLOOR_Y)); // 1 = 手前(床の近く), 0 = 奥(空の高い所)
// 画面のその高さに見えている地面までの遠さ。線は、触った場所の地面の上に描かれる。
// 目から見て同じ方向の上で、手前や奥へ動かすだけなので、画面での場所は、触った場所のまま変わらない
export const lineAt = (y: number) => distanceAt(y, 1, 8);
const DEPTH_MOST = 1.6; // いちばん手前でも、これより大きくしない(なだらかに頭打ち)
export const sizeAt = (y: number) => {
  const size = Math.max(DEPTH_SIZE[0], DEPTH_SIZE[1] * lineAt(y) ** -DEPTH_FALL);
  return size / (1 + (size / DEPTH_MOST) ** 4) ** 0.25;
};
// 大きいものほど、面の明るさは抑える(手前で重なっても、白く焼けない)
export const calmAt = (y: number) => 1 / Math.max(1, sizeAt(y)) ** 1.6;
export const lightAt = (y: number) => mix(...DEPTH_LIGHT, nearAt(y));
// 水面に落ちた粒を、手前と奥へ散らす。1 本の線に並ばず、水の上に広がって見える。n = 粒の番号
export const FLOOR_SPREAD = /* glsl */ `
  float spreadAt(float y, float n) { return (fract(sin(n * 12.9898) * 43758.5453) - 0.42) * 1.7 * exp(-max(0.0, y - ${f(FLOOR_Y)}) * 2.4); }
`;
export const DRAW_Z = -2.9; // 描いたもの(頭・尾・粒)の、重なりの順

// lightAt の GLSL 版
export const LIGHT_AT = /* glsl */ `
  float lightAt(float y) { return mix(${f(DEPTH_LIGHT[0])}, ${f(DEPTH_LIGHT[1])}, clamp((${f(TOP_REF)} - y) / ${f(TOP_REF - FLOOR_Y)}, 0.0, 1.0)); }
`;

// ---------- 奥行き(大地と水): 本物の遠近 ----------
// 線と声は、目の前に立つ 1 枚の面の上にある(形も場所も、画面のまま)。その面までの距離を 1 として、大地の遠さを q で表す。
// q = 1 で画面と同じ大きさ、q = 2 で半分、q = 0.5 で 2 倍。水面の高さは 0 で、面の足もと(FLOOR_Y)に水がある
export const HORIZON = 3.4; // 目の高さ = 地平線の高さ(画面の上の端は 5)。下げるほど、空が広い
export const EYE = HORIZON - FLOOR_Y; // 水面から目までの高さ
export const PLANE = 12; // 目から、線と声の面までの距離。小さいほど、遠近が強い
export const NEAR_Q = 0.5; // いちばん手前(画面の下の端より、さらに手前)
export const FAR_Q = 10; // いちばん奥
// 行の割りふり: 奥ほど間隔を広くして、画面では同じくらいの細かさにする。v = 0(手前)〜1(奥)
const ROW = 0.4,
  T0 = NEAR_Q ** -ROW,
  T1 = FAR_Q ** -ROW;
export const rowOf = (q: number) => (T0 - q ** -ROW) / (T0 - T1);
export const distanceOf = (v: number) => (T0 - v * (T0 - T1)) ** (-1 / ROW);
export const footAt = (q: number) => HORIZON - EYE / q; // 遠さ q の水面が、画面のどの高さに見えるか
export const distanceAt = (y: number, low: number, high: number) => clamp(EYE / Math.max(0.01, HORIZON - y), low, high); // その逆
// 遠くの山ほど、実物を少し大きくする。割り当てられた場所のちがいで、見える大きさが大きく変わらないように(1 = どこでも同じ大きさに見える)
export const EVEN = 0.45;
const FAR_BIG = [0.6, 1.5, 3.4] as const; // 奥では、さらに大きくする [足す割合, 始まる遠さ, 足しきる遠さ]。奥で振ったとき、山が空へ突き出るように
export const scaleAt = (q: number) => q ** EVEN * (1 + FAR_BIG[0] * smooth(clamp01((q - FAR_BIG[1]) / (FAR_BIG[2] - FAR_BIG[1]))));

// 線や声を、面(遠さ 1)から離れた所に置いたときの、画面の場所。p = 横 X と、面の上での高さ y。q = 1 なら、そのまま。
// flip = 1 は、水に映る姿(水面で上下を返して描き、floor.ts がもう一度返して引く)
export const STAND = /* glsl */ `
  vec2 standAt(vec2 p, float q, float flip) {
    float y = ${f(HORIZON)} - (${f(HORIZON)} - mix(p.y, ${f(2 * FLOOR_Y)} - p.y, flip)) / q;
    return vec2(p.x / q, mix(y, ${f(2 * FLOOR_Y)} - y, flip));
  }
`;

// lineAt と、それによる粒の大きさ・動きの速さの倍率(線のまん中あたりの高さで、およそ 1)
export const GRAIN_AT = /* glsl */ `
  float lineAt(float y) { return clamp(${f(EYE)} / max(0.01, ${f(HORIZON)} - y), 1.0, 8.0); }
  float grainAt(float y) { return clamp(1.5 / sqrt(lineAt(y)), 0.6, 1.4); }
`;
// 重なりの前後。ほかの表現より奥の、ごく薄い範囲だけを使う
export const DEPTH_OF = /* glsl */ `
  float depthOf(float q) { return 0.985 + 0.014 * clamp((log(q) + 1.3) / 4.0, 0.0, 1.0); }
`;

// g = 大地の上の場所(横 X, 遠さ q)。w = 空間の中の場所(横 X, 遠さ q, 水面からの高さ)
export const PROJECT = /* glsl */ `
  uniform float uW;
  uniform vec2 uEye; // 目の位置のずれ。手前ほど大きく動いて見える(線と声の面は動かない)
  float rowOf(float q) { return (${f(T0)} - pow(q, ${f(-ROW)})) * ${f(1 / (T0 - T1))}; }
  float distanceOf(float v) { return pow(${f(T0)} - v * ${f(T0 - T1)}, ${f(-1 / ROW)}); }
  float scaleAt(float q) { return pow(q, ${f(EVEN)}) * (1.0 + ${f(FAR_BIG[0])} * smoothstep(${f(FAR_BIG[1])}, ${f(FAR_BIG[2])}, q)); }
  vec2 cell(vec2 g) { return vec2(g.x / (g.y * uW * 1.1) + 0.5, rowOf(g.y)); }
  ${DEPTH_OF}
`;

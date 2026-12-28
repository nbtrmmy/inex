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
const DEPTH_SIZE = [0.25, 2.0] as const; // 大きさの倍率(奥 = 空の高い所, 手前 = 床の近く)
const DEPTH_LIGHT = [0.12, 0.95] as const; // 明るさの倍率(奥, 手前)
const nearAt = (y: number) => clamp01((TOP_REF - y) / (TOP_REF - FLOOR_Y)); // 1 = 手前(床の近く), 0 = 奥(空の高い所)
export const sizeAt = (y: number) => mix(...DEPTH_SIZE, nearAt(y));
export const lightAt = (y: number) => mix(...DEPTH_LIGHT, nearAt(y));
export const DRAW_Z = -2.9; // 描いたもの(頭・尾・粒)の、重なりの順

// lightAt の GLSL 版
export const LIGHT_AT = /* glsl */ `
  float lightAt(float y) { return mix(${f(DEPTH_LIGHT[0])}, ${f(DEPTH_LIGHT[1])}, clamp((${f(TOP_REF)} - y) / ${f(TOP_REF - FLOOR_Y)}, 0.0, 1.0)); }
`;

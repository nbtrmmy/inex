import { EYE, FLOOR_Y, HORIZON, NEAR_Q, PLANE, PROJECT, WORLD_H, f } from './world.ts';

// 岩の大地の形。粒(shake-field.ts)・飛ぶ粒(shake-spray.ts)・水面(floor.ts)が、同じ形を読む。
// 奥は地平線まで続く岩、線と声の足もとには水、手前の両すみには低い岩。振ると、ここへ山と波が足される

// ---------- 調整 ----------
export const HEIGHT = 5.8; // 山の高さ(画面の高さが 10)
const LAND = 0.4; // 山の形のうち、地形(でたらめ)が決める割合。残りは、手の動きが決める
const RAGGED = 0.3; // 波の先端の細かいギザギザ(地面の起伏に引っかかる幅)
const BOWL = 1.35; // 地平線が、画面の両端でどれだけ持ち上がるか(谷の形の空になる)
const SHORE = 1.42; // 奥の岸までの遠さ
const SHORE_ROUGH = 0.5; // 岸の出入り
const BED = 0.55; // 水の深さ
const ROCK = 0.8; // 奥の岩の起伏
const FRONT = 3.6; // 手前の両すみの岩の高さ
const FAR_ROCK = 0.085; // 地平線の起伏
const CUT_DEEP = 0.6; // 描いた線の下の、溝の深さ
const CUT_EDGE = 0.22; // 溝の両側の、盛り上がった縁の高さ

// 水面の谷: 落ちた線が当たると、水が一気に沈んで谷になり、少しの間そのまま見えてから、閉じる
export const DENTS = 12; // 同時に見える数
export const DENT_LIFE = 2.2; // 消えるまでの秒数
const DENT_DEEP = 2.7; // いちばん強く当たったときの深さ
const DENT_WIDE = [1.2, 2.15] as const; // 半径 [弱い, 強い]
export const DENT_REACH = 2.2 * DENT_WIDE[1]; // これより離れると、谷の影響はない
const DENT_OPEN = 0.03; // 沈みきるまでの速さ(秒)
const DENT_HOLD = [0.35, 1.5] as const; // 閉じ始める時刻と、閉じきる時刻(秒)
const DENT_SWELL = 0.09; // 閉じたあと、行き過ぎて盛り上がる高さ(深さに対する割合)
const DENT_LIP = 0.16; // ふちが押し上げられる高さ(同じ)

export const GROUND = /* glsl */ `
  ${PROJECT}
  uniform vec4 uDents[${DENTS}]; // 横 X, 当たってからの秒数, 強さ(0 = なし), 形の種
  uniform vec3 uDentTones[${DENTS}]; // 落とした人の色
  uniform int uDentN;
  vec3 dentTone;
  // 水面が、どれだけ沈んでいるか(負 = 盛り上がっている)
  float dentAt(vec2 g) {
    float deep = 0.0, best = 0.0;
    for (int i = 0; i < uDentN; i++) {
      vec4 d = uDents[i];
      vec2 at = vec2(g.x - d.x, (g.y - 1.0) * ${f(PLANE)});
      float wide = mix(${f(DENT_WIDE[0])}, ${f(DENT_WIDE[1])}, d.z) * (0.75 + 0.25 * (1.0 - exp(-d.y * 9.0))), r = length(at) / wide;
      if (r > 2.2) continue; // DENT_REACH
      float a = atan(at.y, at.x);
      r *= 1.0 + 0.1 * sin(a * 3.0 + d.w * 40.0) + 0.06 * sin(a * 5.0 - d.w * 70.0) + 0.035 * sin(a * 11.0 + d.w * 20.0); // きれいな円にしない
      float shut = smoothstep(${f(DENT_HOLD[0])}, ${f(DENT_HOLD[1])}, d.y), open = (1.0 - exp(-d.y / ${f(DENT_OPEN)})) * (1.0 - shut);
      float bowl = 1.0 - smoothstep(0.0, 1.0, r), lip = exp(-pow((r - 1.12) / 0.2, 2.0));
      float swell = sin(clamp((d.y - 1.1) / ${f(DENT_LIFE - 1.1)}, 0.0, 1.0) * 3.14159);
      float one = ${f(DENT_DEEP)} * d.z * (open * (bowl - ${f(DENT_LIP)} * lip) - ${f(DENT_SWELL)} * swell * exp(-r * r * 1.6));
      deep += one;
      if (abs(one) > best) { best = abs(one); dentTone = uDentTones[i]; }
    }
    return deep;
  }
  uniform sampler2D uCut, uTrail; // 描いた線の [溝, 光]。画面の座標で持つので、山の上でも、線の真下に来る
  uniform sampler2D uMap, uPeaks, uLand, uTint; // uPeaks = どの地形が、どれだけ盛り上がっているか
  uniform sampler2D uTurn, uUpright; // 大地が 3D で回った分 [右へ, 奥へ, 上へ, 明るさ] / 上だった向きが、どれだけ動いたか
  uniform float uPx; // ワールドの 1 が、何ピクセルか
  uniform float uFlip; // 1 = 水面に映る姿を描いている
  vec4 mapAt(vec2 g) { return texture2D(uMap, cell(g)); }
  // 波と波頭は、地面の起伏に引っかかって、細かくギザギザになる。山は、正確な場所を読む
  vec4 feel(vec2 g, float l) {
    float off = (l - 0.35) * ${f(RAGGED)} * min(g.y, 3.0);
    vec4 m = mapAt(g), w = mapAt(g + vec2(off, -0.6 * off * ${f(1 / PLANE)}));
    return vec4(m.x, w.y, m.z, w.w);
  }
  float crestOf(vec4 m) { return 2.6 * (1.0 - exp(-m.w / 2.6)) * (1.0 - 0.75 * m.z); } // 描いている所では、低くする
  // 誰も振っていないときの岩。l = 地形
  float restAt(vec2 g, float l) {
    float q = g.y, side = abs(g.x) / (q * uW * 0.5);
    float inland = q - ${f(SHORE)} + (l - 0.42) * ${f(SHORE_ROUGH)} + 0.12 * side;
    // 岸では、はっきりした傾きで水から出る(ゆるいと、岸の線がにじむ)
    float behind = max(${f(-BED)}, inland * 1.6) * step(inland, 0.0) + step(0.0, inland) * (0.4 * (1.0 - exp(-inland * 4.0)) + ${f(ROCK)} * smoothstep(0.1, 1.2, inland) * (0.1 + l));
    float front = smoothstep(0.98, 0.7, q) * smoothstep(0.44, 0.7, q) * smoothstep(0.22, 1.05, side + (l - 0.4) * 0.12) * ${f(FRONT)} * (0.85 + 0.3 * l);
    return behind + front + ${f(FAR_ROCK)} * l * q * smoothstep(2.0, 7.0, q);
  }
  float ridge; // いま調べた所が、尾根にどれだけ近いか
  float heightAt(vec2 g) {
    vec2 c = cell(g);
    vec4 lands = texture2D(uLand, c);
    vec3 k = texture2D(uPeaks, c).rgb, q = lands.rgb;
    k /= max(0.0001, k.x + k.y + k.z);
    float l = lands.a;
    vec4 m = feel(g, l);
    float up = 1.9 * (1.0 - exp(-m.x / 1.9)); // 人の山が重なっても、高くなりすぎない
    ridge = smoothstep(0.5, 0.95, dot(k, q));
    q = mix(vec3(0.45), q, ${f(LAND)});
    float foot = smoothstep(${f(NEAR_Q)}, ${f(NEAR_Q + 0.1)}, g.y); // いちばん手前の端は持ち上げない(下から裏が見えないように)
    return foot * scaleAt(g.y) * (${f(HEIGHT)} * up * dot(k, 0.16 + q * sqrt(q) + 0.5 * up * up * (0.35 + q)) + m.y * (0.55 + 0.6 * l) + crestOf(m) * (0.7 + 0.8 * l) - 0.12 * m.z) + restAt(g, l);
  }
  vec3 upright = vec3(0.0, 0.0, 1.0); // いま調べた所の、大地の上の向き(右, 奥, 上)
  float turnLit = 0.0; // 明るさ
  // 空間の中の場所 → 画面の場所。水に映る姿は、水面で上下を返してから、floor.ts がもう一度返して引く
  vec2 seenFrom(vec3 w, float flip) {
    float s = 1.0 / w.y, x = (w.x - uEye.x) * s + uEye.x, side = x / (uW * 0.5);
    float y = ${f(HORIZON)} - (${f(EYE)} - mix(w.z, -w.z, flip)) * s + uEye.y * (1.0 - s) + ${f(BOWL)} * side * side * smoothstep(1.6, 8.0, w.y);
    return vec2(x, mix(y, ${f(2 * FLOOR_Y)} - y, flip));
  }
  vec2 seenAt(vec3 w) { return seenFrom(w, uFlip); }
  vec2 onScreen(vec2 at) { return vec2(at.x / uW + 0.5, (at.y - ${f(FLOOR_Y)}) * ${f(1 / (WORLD_H / 2 - FLOOR_Y))}); }
  float cutAt(vec2 at) { return texture2D(uCut, onScreen(at)).r; }
  vec2 spot = vec2(0.0); // いま調べた所が、溝を彫る前に、画面のどこに見えるか
  float dent = 0.0, dented = 0.0; // 谷の深さと、粒が水面に乗っている割合
  float carved = 0.0; // そこに溝を彫れるか(水の上だけ)
  // 大地の場所と高さ → 空間の中の場所。手首の向きで、大地ごと回る
  vec3 raise(vec2 g, float h) {
    vec2 c = cell(g);
    vec4 t = texture2D(uTurn, c);
    upright = normalize(vec3(0.0, 0.0, 1.0) + texture2D(uUpright, c).xyz);
    turnLit = t.w;
    vec3 to = t.xyz * smoothstep(${f(NEAR_Q)}, ${f(NEAR_Q + 0.12)}, g.y) + upright * h;
    vec3 w = vec3(g.x + to.x, max(0.36, g.y + to.y * ${f(1 / PLANE)}), to.z);
    // 線の形の溝。両側の縁は、少し盛り上がる
    spot = seenFrom(w, 0.0);
    // 水の中の粒は、谷では水面に乗って、谷の壁になる
    dent = dentAt(vec2(w.x, w.y));
    dented = smoothstep(0.02, 0.2, abs(dent)) * smoothstep(0.25, 0.0, w.z);
    w.z = mix(w.z, -dent, dented);
    carved = smoothstep(0.02, 0.3, w.z) * (1.0 - dented);
    float deep = cutAt(spot);
    w.z += carved * (${f(CUT_EDGE)} * smoothstep(0.02, 0.2, deep) * (1.0 - smoothstep(0.2, 0.5, deep)) - ${f(CUT_DEEP)} * smoothstep(0.25, 0.9, deep));
    return w;
  }
`;
// 頂点シェーダー用。away = 1 より大きいと、少し奥とみなす
export const PLACE = /* glsl */ `
  vec4 place(vec3 w, float away) {
    vec4 p = projectionMatrix * modelViewMatrix * vec4(seenAt(w), 0.0, 1.0);
    p.z = depthOf(w.y * away);
    return p;
  }
`;

// 粒の並び。列は地平線の 1 点へ集まり、遠くで込み合う所では、1 列おきに薄れて消える。
// 返す数: [横(画面の幅が 1), 遠さ] と、残る列か(1 = 残る, 0 = 薄れて消える)
export function gridOf(rows: number, gap: number, distanceOf: (v: number) => number) {
  const at: number[] = [];
  for (let r = 0; r < rows; r++) {
    const q = distanceOf((r + 0.5) / rows),
      octave = 2 ** Math.floor(Math.log2(q)),
      step = gap * octave,
      near = q / octave - 1, // この段の中で、どれだけ奥か(0〜1)
      half = Math.ceil((0.56 * q) / step);
    for (let c = -half; c <= half; c++) {
      const light = c & 1 ? 1 - Math.min(1, Math.max(0, near * 2 - 0.9)) : 1;
      if (light > 0.02) at.push((c + (r % 2) * 0.5) * step, q, light);
    }
  }
  return at;
}

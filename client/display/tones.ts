import * as THREE from 'three';

// 粒の光に使う、その人の色。描く・話す・振るで、同じ人は同じ色になる(スマホの画面の色とも同じ色相)
export const LIME = new THREE.Color(0xb8ff1f); // 色が決まっていないとき
const GLOW_LIGHT = [0.42, 0.6]; // 明るさ(相対輝度)の下限と上限。青や紫は同じ設定でも暗く見えるので、そろえる(人による差を作らない)
export function glowOf(color: THREE.Color) {
  const light = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b,
    out = color.clone();
  if (light(out) > GLOW_LIGHT[1]) return out.multiplyScalar(GLOW_LIGHT[1] / light(out));
  out.multiplyScalar(Math.min(1.7, GLOW_LIGHT[0] / light(out)));
  const short = GLOW_LIGHT[0] - light(out);
  return short > 0 ? out.lerp(new THREE.Color(1, 1, 1), short / (1 - light(out))) : out; // それでも足りない分は、白を混ぜる
}
// シェーダーへ渡す色の表: 0 = ライム, 1〜255 = 色相
const TONES = 256;
export const toneOf = (hue?: number) => (typeof hue === 'number' ? 1 + Math.round((((hue % 1) + 1) % 1) * (TONES - 2)) : 0);
export const toneColors = Array.from({ length: TONES }, (_, i) => (i ? glowOf(new THREE.Color().setHSL((i - 1) / (TONES - 2), 0.9, 0.6)) : LIME.clone()));
export const toneTex = new THREE.DataTexture(Float32Array.from(toneColors.flatMap((c) => [c.r, c.g, c.b, 1])), TONES, 1, THREE.RGBAFormat, THREE.FloatType);
toneTex.needsUpdate = true;

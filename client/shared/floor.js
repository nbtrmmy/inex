import * as THREE from 'three';

// 床と水面。真横から見た世界の「下」。
//  - 床の線: 細く光る線。玉が落ちて当たる高さ
//  - 水面  : 床から下。奥(床の線)ほど縞が詰まり、ゆっくり流れてちらつく。玉としぶきの映り込みは experience.js が重ねる
//  - 波紋  : 玉が落ちた所から、水面を横長の輪が広がる
// 色は白だけ(明るさは 1 を超えさせない。ブルームは光らせない)。板 1 枚のシェーダーなので軽い

export const FLOOR_Y = -3.2; // 床の高さ(ワールド座標)。玉もしぶきも煙も、これより下へは行かない
const MAX_RIPPLES = 12;
const RIPPLE_LIFE = 1.8; // 波紋が消えるまでの秒数
const RIPPLE_SPEED = 3.2; // 波紋の広がる速さ(ワールド単位/秒)
const WATER_DEPTH = 3.0; // 水面の板の深さ(画面の下まで届く長さ)

const VERT = /* glsl */ `
  varying vec2 vP;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vP = wp.xy;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FRAG = /* glsl */ `
  uniform float uT, uFloor;
  uniform vec4 uRip[${MAX_RIPPLES}]; // x, 経過秒, 強さ, 使わない
  varying vec2 vP;
  void main() {
    float dy = uFloor - vP.y; // 床の線から下へ測った距離(下 = 正)
    float below = smoothstep(-0.03, 0.05, dy);
    float depthv = clamp(dy / 1.8, 0.0, 1.0);

    // 床の線: 細い芯と、やわらかいにじみ
    float line = exp(-pow(dy / 0.014, 2.0)) * 0.5 + exp(-pow(dy / 0.16, 2.0)) * 0.1;

    // 水面の縞: 線に近いほど詰まる(奥行き)。横にもとぎれて、ゆっくり流れる
    float z = 1.0 / (depthv * 1.7 + 0.1);
    float rows = sin(z * 6.5 - uT * 0.8 + sin(vP.x * 0.6 + uT * 0.25) * 1.4);
    float streak = smoothstep(0.78, 1.0, rows);
    float seg = smoothstep(0.2, 0.75, sin(vP.x * (1.3 + z * 0.35) + z * 2.7 + uT * (0.3 + 0.1 * z)));
    float fade = pow(1.0 - depthv, 1.3);
    float water = streak * seg * fade * 0.2;

    // 波紋: 落ちた所から広がる横長の輪
    float rip = 0.0;
    for (int i = 0; i < ${MAX_RIPPLES}; i++) {
      vec4 r = uRip[i];
      if (r.z <= 0.0) continue;
      float d = length(vec2(vP.x - r.x, dy * 3.2));
      float ring = exp(-pow((d - r.y * ${RIPPLE_SPEED.toFixed(2)}) / 0.09, 2.0));
      float life = 1.0 - r.y / ${RIPPLE_LIFE.toFixed(2)};
      rip += ring * life * life * r.z;
    }
    float a = line + below * (water + rip * 0.45 * (1.0 - depthv * 0.5));
    gl_FragColor = vec4(vec3(a), 1.0);
    #include <colorspace_fragment>
  }
`;

export function createFloor({ worldW }) {
  const rips = Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector4());
  const mat = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uFloor: { value: FLOOR_Y }, uRip: { value: rips } },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  mesh.position.z = -4; // 背景の流体(-6)より手前、描いたものより奥
  mesh.frustumCulled = false;
  mesh.name = 'floor';

  function resize(w) {
    // 画面の幅より広く(カメラの揺れで端が見えないように)。床の少し上から、画面の下より先まで
    const h = WATER_DEPTH + 0.5;
    mesh.scale.set(w * 1.8, h, 1);
    mesh.position.set(0, FLOOR_Y + 0.5 - h / 2, -4);
  }
  resize(worldW);

  const live = []; // { x, age, s }
  function ripple(x, strength = 1) {
    if (live.length >= MAX_RIPPLES) live.shift();
    live.push({ x, age: 0, s: Math.min(1.2, strength) });
  }
  function update(dt, t) {
    mat.uniforms.uT.value = t;
    for (let i = live.length - 1; i >= 0; i--) {
      live[i].age += dt;
      if (live[i].age >= RIPPLE_LIFE) live.splice(i, 1);
    }
    for (let i = 0; i < MAX_RIPPLES; i++) {
      const r = live[i];
      if (r) rips[i].set(r.x, r.age, r.s, 0);
      else rips[i].set(0, 0, 0, 0);
    }
  }
  function clear() {
    live.length = 0;
  }
  return { mesh, resize, ripple, update, clear };
}

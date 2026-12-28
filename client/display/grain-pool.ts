import * as THREE from 'three';

// GPU で動く粒の入れ物。描く煙(smoke.ts)と塵(dust.ts)が使う。
//  - 粒の状態は 2 枚のテクスチャに入っていて、毎フレーム、シェーダー(advance)が書き換える
//  - CPU がするのは、生まれた粒を書き込むことだけ。粒の数が増えても、CPU の仕事は増えない
//  - 古い順に上書きする。生きている範囲だけを計算して描くので、誰も描いていなければ、何もしない
//
// advance と draw のシェーダーで使えるもの:
//   粒の状態  motion = (x, y, 速度 x, 速度 y) / extra = 自由に使う 4 つ
//   生まれ    birth, birth2 = 生まれたときに決まって、変わらない 4 つずつ

export interface Grain {
  motion: readonly [number, number, number, number];
  extra: readonly [number, number, number, number];
  birth: readonly [number, number, number, number];
  birth2: readonly [number, number, number, number];
}

type Uniforms = Record<string, THREE.IUniform>;

interface PoolOptions {
  renderer: THREE.WebGLRenderer;
  side: [width: number, height: number]; // 粒の数 = 横 × 縦
  lifetime: number; // いちばん長く生きる粒の秒数
  copies?: number; // 1 粒を何回描くか(シェーダーの gl_InstanceID)
  stepUniforms: Uniforms;
  advance: string; // void advance(inout vec4 motion, inout vec4 extra, vec4 birth, vec4 birth2, ivec2 cell)
  drawUniforms: Uniforms;
  draw: string; // void draw(vec4 motion, vec4 extra, vec4 birth, vec4 birth2, int id)。vCol を決める
  dotTex: THREE.Texture;
}

const DEAD = 9000; // x がこれより大きい粒は、もういない

const QUAD_VERT = /* glsl */ `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const FULL = { depthTest: false, depthWrite: false, blending: THREE.NoBlending, glslVersion: THREE.GLSL3 } as const;

export function createGrainPool(o: PoolOptions) {
  const [W, H] = o.side,
    MAX = W * H,
    { renderer } = o;
  const target = () =>
    new THREE.WebGLRenderTarget(W, H, { count: 2, type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false });
  let now = target(),
    next = target();
  const births = target();
  const camera = new THREE.Camera();

  // ---------- 動かす ----------
  const textures = { uMotion: { value: now.textures[0] }, uExtra: { value: now.textures[1] }, uBirth: { value: births.textures[0] }, uBirth2: { value: births.textures[1] } };
  const READ = /* glsl */ `uniform highp sampler2D uMotion, uExtra, uBirth, uBirth2;`;
  const stepScene = new THREE.Scene();
  const quad = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({
      ...FULL,
      uniforms: { ...textures, ...o.stepUniforms },
      vertexShader: QUAD_VERT,
      fragmentShader: /* glsl */ `
        layout(location = 0) out vec4 outMotion;
        layout(location = 1) out vec4 outExtra;
        ${READ}
        ${o.advance}
        void main() {
          ivec2 cell = ivec2(gl_FragCoord.xy);
          vec4 motion = texelFetch(uMotion, cell, 0), extra = texelFetch(uExtra, cell, 0);
          if (motion.x < ${DEAD.toFixed(1)}) advance(motion, extra, texelFetch(uBirth, cell, 0), texelFetch(uBirth2, cell, 0), cell);
          outMotion = motion;
          outExtra = extra;
        }
      `,
    })
  );
  quad.frustumCulled = false;
  stepScene.add(quad);

  // ---------- 生まれた粒を書き込む ----------
  // 1 粒 = 1 ピクセルの点として、状態のテクスチャに直接描く
  const fresh = { aA: new Float32Array(MAX * 4), aB: new Float32Array(MAX * 4) }, // 状態
    fixed = { aA: new Float32Array(MAX * 4), aB: new Float32Array(MAX * 4) }; // 生まれ
  const cells = new Float32Array(MAX * 3);
  const writer = (data: { aA: Float32Array; aB: Float32Array }) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(cells, 3).setUsage(THREE.DynamicDrawUsage));
    for (const [name, array] of Object.entries(data)) geo.setAttribute(name, new THREE.BufferAttribute(array, 4).setUsage(THREE.DynamicDrawUsage));
    const points = new THREE.Points(
      geo,
      new THREE.ShaderMaterial({
        ...FULL,
        vertexShader: /* glsl */ `
          in vec4 aA, aB;
          flat out vec4 vA, vB;
          void main() {
            vA = aA;
            vB = aB;
            gl_PointSize = 1.0;
            gl_Position = vec4((position.xy + 0.5) / vec2(${W}.0, ${H}.0) * 2.0 - 1.0, 0.0, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          layout(location = 0) out vec4 outA;
          layout(location = 1) out vec4 outB;
          flat in vec4 vA, vB;
          void main() { outA = vA; outB = vB; }
        `,
      })
    );
    points.frustumCulled = false;
    const scene = new THREE.Scene();
    scene.add(points);
    return { scene, geo };
  };
  const writeState = writer(fresh),
    writeBirth = writer(fixed);

  let head = 0, // 次に生まれる粒の番号
    born = 0, // このフレームで生まれた数
    live = 0, // 生きているかもしれない数(新しい順に数えて)
    clock = 0;
  const past: { at: number; n: number }[] = []; // いつ、何粒生まれたか。古い順

  function add({ motion, extra, birth, birth2 }: Grain) {
    if (born >= MAX) return;
    const cell = (head + born) % MAX,
      i = born * 4;
    cells[born * 3] = cell % W;
    cells[born * 3 + 1] = Math.floor(cell / W);
    fresh.aA.set(motion, i);
    fresh.aB.set(extra, i);
    fixed.aA.set(birth, i);
    fixed.aB.set(birth2, i);
    born++;
  }

  function render(scene: THREE.Scene, to: THREE.WebGLRenderTarget) {
    const before = renderer.getRenderTarget(),
      autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(to);
    renderer.render(scene, camera);
    renderer.setRenderTarget(before);
    renderer.autoClear = autoClear;
  }

  // ---------- 描く ----------
  const geo = new THREE.InstancedBufferGeometry();
  geo.instanceCount = o.copies ?? 1;
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX * 3), 3)); // 使わない(three.js が粒の数を知るため)
  const uFirst = { value: 0 };
  const points = new THREE.Points(
    geo,
    new THREE.ShaderMaterial({
      uniforms: { ...textures, ...o.drawUniforms, uFirst, map: { value: o.dotTex } },
      vertexShader: /* glsl */ `
        ${READ}
        uniform int uFirst;
        varying vec3 vCol;
        ${o.draw}
        void main() {
          int id = (uFirst + gl_VertexID) % ${MAX};
          ivec2 cell = ivec2(id % ${W}, id / ${W});
          vec4 motion = texelFetch(uMotion, cell, 0);
          gl_PointSize = 1.0;
          gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
          vCol = vec3(0.0);
          if (motion.x > ${DEAD.toFixed(1)}) return;
          draw(motion, texelFetch(uExtra, cell, 0), texelFetch(uBirth, cell, 0), texelFetch(uBirth2, cell, 0), id);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D map;
        varying vec3 vCol;
        void main() {
          gl_FragColor = vec4(vCol, texture2D(map, gl_PointCoord).a);
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );
  points.frustumCulled = false;
  points.visible = false;

  // 生まれた粒を書き込み、全部の粒を dt だけ進める
  function update(dt: number) {
    clock += dt;
    if (live) {
      textures.uMotion.value = now.textures[0];
      textures.uExtra.value = now.textures[1];
      render(stepScene, next);
      [now, next] = [next, now];
    }
    if (born) {
      for (const { scene, geo: g } of [writeState, writeBirth]) {
        for (const attribute of Object.values(g.attributes) as THREE.BufferAttribute[]) {
          attribute.clearUpdateRanges();
          attribute.addUpdateRange(0, born * attribute.itemSize);
          attribute.needsUpdate = true;
        }
        g.setDrawRange(0, born);
        render(scene, scene === writeState.scene ? now : births);
      }
      past.push({ at: clock, n: born });
      live += born;
      head = (head + born) % MAX;
      born = 0;
    }
    while (past.length && clock - past[0].at > o.lifetime) live -= past.shift()!.n;
    const count = Math.min(MAX, live);
    textures.uMotion.value = now.textures[0];
    textures.uExtra.value = now.textures[1];
    uFirst.value = (head - count + MAX) % MAX;
    geo.setDrawRange(0, count);
    points.visible = count > 0;
  }

  function clear() {
    born = live = 0;
    past.length = 0;
    points.visible = false;
  }

  return { points, add, update, clear, count: () => Math.min(MAX, live), setCopies: (n: number) => (geo.instanceCount = n) };
}

// 1 粒ごとに違う、0〜1 の数
export const HASH = /* glsl */ `
  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
`;

// 渦の流れ。なめらかな「流れ関数」psi の回転(カール)なので、粒はぶつからずに渦を巻く
// psi = sin(a x + t) cos(a y - 0.7t) + 0.5 sin(b(x + y) + 1.3t) + 0.8 cos(c x - 0.4t) sin(c y + 0.5t)
export const CURL = /* glsl */ `
  vec2 curl(vec2 p, float t) {
    const float a = 0.9, b = 1.7, c = 0.55;
    float dx = a * cos(a * p.x + t) * cos(a * p.y - 0.7 * t) + 0.5 * b * cos(b * (p.x + p.y) + 1.3 * t) - 0.8 * c * sin(c * p.x - 0.4 * t) * sin(c * p.y + 0.5 * t);
    float dy = -a * sin(a * p.x + t) * sin(a * p.y - 0.7 * t) + 0.5 * b * cos(b * (p.x + p.y) + 1.3 * t) + 0.8 * c * cos(c * p.x - 0.4 * t) * cos(c * p.y + 0.5 * t);
    return vec2(dy, -dx);
  }
`;

// 玉の光: 玉を光源にして、近くの粒だけを強く照らす。
// ブルームは強くせず(にじむとクリアさが消える)、粒そのものを明るく・白くする。L/(1+L) で頭打ちにするので重なっても白飛びしない
export const MAX_LIGHTS = 24;
const LIGHT_GAIN = 1.6; // 玉のすぐ近くで、粒が最大で何倍明るくなるか(1 + この値)
export const createLights = () => ({
  uLights: { value: Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector4()) }, // x, y, 照らす半径, 強さ
  uLightN: { value: 0 },
});
export type Lights = ReturnType<typeof createLights>;
export const LIT = /* glsl */ `
  uniform vec4 uLights[${MAX_LIGHTS}];
  uniform int uLightN;
  vec3 lit(vec3 col, vec2 at) {
    float L = 0.0;
    for (int i = 0; i < uLightN; i++) {
      vec2 d = at - uLights[i].xy;
      float k = max(0.0, 1.0 - dot(d, d) / (uLights[i].z * uLights[i].z));
      L += uLights[i].w * k * k * k;
    }
    L = L / (1.0 + L);
    col *= 1.0 + ${LIGHT_GAIN.toFixed(2)} * L;
    return mix(col, vec3(max(col.r, max(col.g, col.b))), 0.25 * L);
  }
`;

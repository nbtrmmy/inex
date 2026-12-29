import * as THREE from 'three';
import { FLOOR_Y, f, mix } from './world.ts';
import { toneTex } from './tones.ts';

// 振りで飛び散る粒。画面の平面ではなく、大地と同じ空間(横 x・奥行き z・高さ y)を飛ぶ。
//  - 走る波の先端の、あちこちから、時刻も勢いもばらばらに噴き出す(一斉に円くは出ない)。盛り上がる山のふもとからも、飛び出す
//  - 出た粒は、波と一緒に外へ運ばれる: 粒のまわりに「外へ走る波の風」が吹いていて、どの粒もそれに乗る。先端と一緒に走る粒も、遅れて尾を引く粒もある
//  - 山が動いても、ついていかない。生まれた所から外へ飛び、止まる前に消える。隆起している所にかかった粒は、見えなくなる(山にかぶらない)
//  - 重い粒は弧を描いて落ち、軽い粒は渦にゆられる。落ちても、大地の形に沿って外へ滑ってから消える
//  - 手前へ飛んだ粒は大きく、奥の粒は小さく見える。山の向こう側の粒は、山に隠れる
// 色は、振った人の色
const MAX = 60000; // 同時に飛べる粒の数
const AMOUNT = 20000; // いちばん強いひと振りで、波の先端から出る粒の数
const HILL = 8000; // 山がいちばん高くまで盛り上がるときに、ふもとから出る粒の数
const HILL_FOLLOW = 0.8; // ふもとから出た粒の、外へ流れる速さ(波の先端から出た粒に対する割合)
const CLEAR = [0.06, 0.3] as const; // 大地がこれだけ隆起した所では、粒が見えなくなる [薄れ始める, 消えきる]
const LAUNCH = [0.7, 1.5] as const; // 飛び出す速さ(波の先端の速さに対する割合)
const FOLLOW = [1.04, 0.25] as const; // 波について行く割合 [先端と一緒に走る粒, いちばん遅れる粒]。1 = 波と同じ速さ
const TRAIL = 1.7; // 大きいほど、多くの粒が先端と一緒に走り、少しだけが尾を引く
const CATCH = [9, 3.5] as const; // 風に乗る速さ [軽い粒, 重い粒]
const RISE = [0.1, 0.36] as const; // 飛び出す角度(大地からのラジアン)[いちばん低い, ばらつき]。大きいほど、上へ飛ぶ
const GRAVITY = [2, 14] as const; // 落ちる強さ [軽い粒, 重い粒]
const FALL_DRAG = [2.2, 0.3] as const; // 上下の動きの空気抵抗 [軽い, 重い]
const DRIFT = 16; // 渦にゆられる強さ
const LIFE = [0.4, 1.5] as const; // 一生(秒)
const SIZE = 0.0135; // 粒の大きさ
const GRAIN = [0.6, 1.7] as const; // 粒ごとの大きさの倍率 [ほとんどの粒, ごくまれな大きい粒]。そろった丸だと、魚の卵に見える
const TONE = 0.8; // その人の色の濃さ(1 = そのまま)。1 粒だけが目立って、斑点に見えないように、少し白へ寄せる
const LIGHT = 10; // 明るさ
const BRIGHTEST = 0.75; // 1 粒の明るさの上限。1 を超えると、1 粒ずつに光の輪が付いて、卵に見える(重なった所は、足し算で明るくなる)

const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) / 0.75; // だいたい -1〜1。まれに ±2
const SIN = Float32Array.from({ length: 1024 }, (_, i) => Math.sin((i / 1024) * Math.PI * 2)); // 粒が多いので、表で済ませる
const sin = (x: number) => SIN[(x * 162.975 + 1048576) & 1023];

// ひと振りの噴き出し方。生まれたときに決める。向きは、振った向きからのずれ(ラジアン)
export function makeJets() {
  const jets = Array.from({ length: 9 + Math.floor(Math.random() * 8) }, () => ({
    turn: gauss() * 1.25,
    from: 0.015 + 0.3 * Math.random() * Math.random(), // 波が生まれてから噴き出すまで(秒)
    time: 0.025 + 0.1 * Math.random(),
    wide: 0.12 + 0.5 * Math.random() * Math.random(),
    push: 0.55 + 0.75 * Math.random(),
    share: 0.2 + 2 * Math.random() * Math.random(), // 粒の多さ
    lift: 0.6 + 0.9 * Math.random(),
  }));
  // 噴き出しの間を埋める、先端の全体からぱらぱらと出る粒
  jets.push({ turn: 0, from: 0.01, time: 0.3, wide: 1.5, push: 0.7, share: 4, lift: 1 });
  return jets;
}

// ground = 大地の場所を画面へ写すシェーダーの部品(shake-field.js の GROUND), deep = 大地の奥行き
// runs = 波の走り方 [弾けて飛び出す長さ, 減速の速さ(秒), 残る速さ] を、種類ごとに(0 = 波, 1 = 波頭)
export type Jet = ReturnType<typeof makeJets>[number];
export type Run = readonly [long: number, brake: number, cruise: number];
type Front = (way: number) => { x: number; v: number; h: number } | null; // その向きの、粒が出る場所
interface Launch {
  speed: number;
  rise: number;
  since: number;
  follow: number;
  kind: number;
  scale: number;
  tone: number;
  twist?: number;
  late?: number;
}
interface Emit {
  front: Front;
  a: number;
  power: number;
  twist: number;
  amount: number;
  dt: number;
  kind: number;
  since: number;
  scale: number;
  tone: number;
}

export function createSpray({ uniforms, ground, deep, runs }: { uniforms: Record<string, THREE.IUniform>; ground: string; deep: number; runs: Run[] }) {
  const at = new Float32Array(MAX * 3), // x, 奥行き 0〜1, 高さ
    look = new Float32Array(MAX * 3), // 明るさ, 大きさ, 色の番号
    vel = new Float32Array(MAX * 3),
    wind = new Float32Array(MAX * 4), // 風の向き x, 奥行き / 風を受ける割合 / 波が生まれてからの秒数
    run = new Uint8Array(MAX),
    age = new Float32Array(MAX).fill(1),
    life = new Float32Array(MAX),
    heavy = new Float32Array(MAX),
    shine = new Float32Array(MAX);
  const paceAt = (t: number, [long, brake, cruise]: Run) => (long / brake) * Math.exp(-t / brake) + cruise; // 波の先端の速さ
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(at, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aLook', new THREE.BufferAttribute(look, 3).setUsage(THREE.DynamicDrawUsage));
  const points = new THREE.Points(
    geo,
    new THREE.ShaderMaterial({
      uniforms: { ...uniforms, uTones: { value: toneTex } },
      vertexShader: /* glsl */ `
        ${ground}
        attribute vec3 aLook;
        uniform sampler2D uTones;
        varying vec3 vTone;
        varying float vA;
        void main() {
          vA = 0.0;
          gl_PointSize = 1.0;
          gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
          if (aLook.x <= 0.0) return;
          vTone = mix(vec3(0.6), texelFetch(uTones, ivec2(int(aLook.z + 0.5), 0), 0).rgb, ${f(TONE)});
          vec2 g = position.xy, seen;
          float c = persp(g.y);
          float h = max(position.z, heightAt(vec2(g.x, max(g.y, 0.0))) + 0.04); // 大地より下へは行かない
          float size = uPx * ${f(SIZE)} * aLook.y * c;
          vA = ${f(LIGHT)} * aLook.x * min(1.0, size * size) * mix(1.0, 0.5, clamp(g.y, 0.0, 1.0)) * smoothstep(-0.16, -0.06, g.y);
          vA *= 1.0 - smoothstep(${f(CLEAR[0])}, ${f(CLEAR[1])}, mapAt(flatAt(vec2(g.x, max(g.y, 0.0)))).x);
          seen = raise(g, h);
          vA *= smoothstep(${f(FLOOR_Y)}, ${f(FLOOR_Y + 0.3)}, seen.y); // 水面の下には出ない
          gl_PointSize = max(1.0, size);
          gl_Position = place(seen, g.y, -0.0003);
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vA;
        varying vec3 vTone;
        void main() {
          float a = vA * (1.0 - smoothstep(0.35, 1.0, length(gl_PointCoord - 0.5) * 2.0));
          if (a < 0.003) discard;
          vec3 c = vTone * a;
          gl_FragColor = vec4(c * min(1.0, ${f(BRIGHTEST)} / max(c.r, max(c.g, c.b))), 1.0); // 色を保ったまま、明るさだけを抑える
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
    })
  );
  points.frustumCulled = false;
  points.renderOrder = -1;
  points.visible = false;
  points.name = 'shake-spray';

  let next = 0,
    alive = 0,
    clock = 0;
  // 1 粒を出す。from = 大地の上の場所, way = 外への向き, since = 波が生まれてからの秒数, follow = 波について行く割合
  function add({ x, v, h }: { x: number; v: number; h: number }, way: number, { speed, rise, since, follow, kind, scale, tone, twist = 0, late = 0 }: Launch) {
    const i = next,
      o = i * 3;
    next = (next + 1) % MAX;
    const m = Math.pow(Math.random(), 1.8), // 軽い粒が多く、重い粒は少し
      near = 1 + v, // 奥ほど、画面で同じ速さに見えるには、大地の上で速く動く
      bent = way + twist * 0.6, // ひねると、回った向きへも流れる
      ux = Math.cos(bent) * near * scale,
      uz = Math.sin(bent) * near * near * scale;
    wind[i * 4] = ux;
    wind[i * 4 + 1] = uz;
    wind[i * 4 + 2] = follow;
    wind[i * 4 + 3] = since;
    run[i] = kind;
    vel[o] = ux * speed + gauss() * 0.6;
    vel[o + 1] = uz * speed + gauss() * 0.6;
    vel[o + 2] = Math.sin(rise) * speed * scale + 0.3;
    at[o] = x + gauss() * 0.12 + vel[o] * late;
    at[o + 1] = v + (gauss() * 0.12 + vel[o + 1] * late) / deep;
    at[o + 2] = h + vel[o + 2] * late;
    age[i] = 0;
    life[i] = mix(...LIFE, Math.pow(Math.random(), 1.4));
    heavy[i] = m;
    shine[i] = 0.12 + 1.1 * Math.pow(Math.random(), 1.6); // 暗い粒が多く、明るい粒は少し
    look[o] = shine[i];
    look[o + 1] = mix(...GRAIN, Math.pow(Math.random(), 3));
    look[o + 2] = tone;
    points.visible = true;
  }
  const lag = () => mix(FOLLOW[0], FOLLOW[1], Math.pow(Math.random(), TRAIL));
  const whole = (n: number) => Math.floor(n + Math.random());
  // どちらも、出した粒の数を返す(音の多さになる)
  // 噴き出し J から、1 コマぶんの粒を出す。a = 向き(0 = 右, π/2 = 奥), front(向き) = その向きの、波の先端の場所 { x, v, h }
  function emit(J: Jet, { front, a, power, twist, amount, dt, kind, since, scale, tone }: Emit) {
    const pace = paceAt(since, runs[kind]);
    let thrown = 0;
    for (let k = whole((AMOUNT / 14) * J.share * Math.pow(power, 1.3) * amount * Math.min(1, dt / J.time)); k > 0; k--) {
      const spot = a + gauss() * J.wide, // 点からではなく、先端の弧に沿って出る
        from = front(spot);
      if (!from) continue;
      thrown++;
      add(from, spot + gauss() * 0.15, { speed: pace * mix(...LAUNCH, Math.random() * Math.random()) * J.push, rise: RISE[0] + Math.abs(gauss()) * RISE[1] * J.lift, since, follow: lag(), kind, scale, tone, twist, late: Math.random() * dt }); // late: 1 コマの間に、ばらばらに出る(縞にならないように)
    }
    return thrown;
  }
  // 山のふもとから、あらゆる向きへ飛び出す。grown = 盛り上がった高さ
  function pour(grown: number, { front, power, scale, tone }: { front: Front; power: number; scale: number; tone: number }) {
    let thrown = 0;
    for (let k = whole(HILL * grown); k > 0; k--) {
      const way = Math.random() * Math.PI * 2,
        from = front(way);
      if (!from) continue;
      thrown++;
      add(from, way + gauss() * 0.2, { speed: (5 + 13 * Math.random() * Math.random()) * mix(0.4, 1, power), rise: 0.3 + 0.5 * Math.random(), since: 0.1 + 0.25 * Math.random(), follow: lag() * HILL_FOLLOW, kind: 0, scale, tone });
    }
    return thrown;
  }
  function update(dt: number) {
    if (!points.visible) return;
    clock += dt;
    alive = 0;
    for (let i = 0; i < MAX; i++) {
      const o = i * 3;
      if (age[i] >= life[i]) {
        look[o] = 0;
        continue;
      }
      alive++;
      age[i] += dt;
      const w = i * 4,
        m = heavy[i],
        x = at[o],
        z = at[o + 1] * deep,
        y = at[o + 2],
        t = (wind[w + 3] += dt),
        pace = paceAt(t, runs[run[i]]) * wind[w + 2],
        hold = 1 - Math.exp(-mix(CATCH[0], CATCH[1], m) * dt), // 風に乗る
        blow = DRIFT * (1 - 0.7 * m) * dt;
      // 空気の渦。場所と時刻で決まるので、近くの粒はまとまって流れる
      const vx = vel[o] + (wind[w] * pace - vel[o]) * hold + blow * (sin(z * 0.9 + clock * 1.1) + 0.7 * sin(y * 1.7 - x * 0.6 + clock * 0.8)),
        vz = vel[o + 1] + (wind[w + 1] * pace - vel[o + 1]) * hold + blow * (sin(x * 0.8 - clock * 0.9) + 0.7 * sin(y * 1.4 + z * 1.1));
      let vy = vel[o + 2] * Math.exp(-mix(FALL_DRAG[0], FALL_DRAG[1], m) * dt) + blow * 0.4 * sin(x * 1.3 + z * 0.7 + clock * 1.3) - mix(GRAVITY[0], GRAVITY[1], m) * dt;
      at[o] = x + vx * dt;
      at[o + 1] = (z + vz * dt) / deep;
      at[o + 2] = y + vy * dt;
      if (at[o + 2] < 0) {
        // 大地に落ちた: 止まらずに外へ滑りながら、早めに消える
        at[o + 2] = 0;
        vy = 0;
        age[i] += dt * 0.8;
      }
      vel[o] = vx;
      vel[o + 1] = vz;
      vel[o + 2] = vy;
      const left = Math.max(0, 1 - age[i] / life[i]);
      look[o] = left * (2 - left) * shine[i];
    }
    points.visible = alive > 0;
    geo.attributes.position.needsUpdate = geo.attributes.aLook.needsUpdate = true;
  }
  function clear() {
    life.fill(0);
    look.fill(0);
    alive = 0;
    points.visible = false;
  }
  return { points, emit, pour, update, clear, count: () => alive };
}

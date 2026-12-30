import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { Floor } from './floor.ts';
import { options } from './options.ts';
import { FLOOR_Y, WORLD_H, clamp, clamp01, smooth } from './world.ts';

// 画面に描く仕組み(レンダラー・光のにじみ・水面の映り込み)と、カメラの動き

const BG = 0x0e0e0e; // 空の黒
// 光のにじみ(ブルーム)。控えめに: しきい値を高くして、いちばん明るい芯だけが光り、点の粒立ちは残す
const BLOOM_STRENGTH = 0.2; // 光の強さ
const BLOOM_RADIUS = 0.2; // にじみの広がり(小さいほど締まる)
const BLOOM_THRESHOLD = 1.0; // これより明るい所だけ光る(煙・背景は光らない)
const BLOOM_PULSE = 0.2; // みんなが勢いよく動くとき、強さが増える割合
const BLOOM_MAX = 0.4; // 強さの上限(50 人でも白飛びさせない)
// 画面の脈動(みんなの操作の勢いで、画面全体が呼吸する。特定の人は追わない)
const ZOOM_BASE = 1.08; // 常に少し寄っておく(揺れて端が見えないように)
const ZOOM_PUSH = 0.2; // みんなが勢いよく動くと、さらに寄る
const PULSE_GAIN = 0.25; // 勢いの合計がどれだけ早く最大に近づくか(大きいほど少人数でも効く)
const PULSE_W = 4; // 脈動の速さ
const PULSE_ZETA = 0.35; // 上がるときの弾み(小さいほど行き過ぎて揺り戻す)
const SWAY = 0.28; // 脈動が強いときのゆるい揺れ(ワールド単位)
const ROLL = 0.014; // 脈動が強いときのわずかな傾き(ラジアン)
// 焦点: 落ちている玉の行き先へ少し寄り(先読み)、床に当たった所へぐっと寄って、ゆっくり戻る。
// 誰の玉でも同じ。人が多いほど弱める(50 人が同時に動いても、画面が振り回されない)
const FOCUS_ZOOM = 0.14; // 寄る量(ZOOM_BASE に足す)
const FOCUS_HOLD = 1.2; // 衝撃の効きが薄れる時間(秒)。止めずに、なめらかに減っていく
const FOCUS_IN = 1.2,
  FOCUS_OUT = 0.5; // 寄る速さ / 戻る速さ(大きいほど速い。どちらもゆるく)
const FOCUS_FOLLOW = 0.9; // 横へ向きを変える速さ
const FOCUS_LEAD = 0.2; // 落ちている最中の、落ちる先への先読みの強さ(0..1)
const FOCUS_Y = 1.7; // 向ける、床からの高さ
const FOCUS_PAN = 0.6; // 向けた先へ、画面を寄せる割合(1 = 真ん中に据える。控えめに傾ける)

const MIRROR_TOP = 0.8; // 水面に映るのは、この高さまで。それより上は描かない(くぼみで映像が伸びても、ここまでは届かない)

export interface Motion {
  activity: number; // 描いている人の勢いの合計
  falling: { x: number; near: number } | null; // 落ちている玉の行き先と、床までの近さ(0..1)
}

// 描く先。テストでは、GPU を使わない代わりのものを渡す
export function createScreen() {
  const renderer = new THREE.WebGLRenderer({ antialias: !options.bloom }); // 光のにじみがあるときは、別の画像に描いてから画面へ写すので、画面側のアンチエイリアスは働かない(重くなるだけなので切る)
  renderer.setPixelRatio(options.pr);
  document.body.appendChild(renderer.domElement);
  return renderer;
}

export function createStage(renderer: THREE.WebGLRenderer) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BG);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);
  const canvasTarget = () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: options.pr >= 2 ? 0 : 4 });

  let composer: EffectComposer | null = null,
    bloom: UnrealBloomPass | null = null;
  if (options.bloom) {
    composer = new EffectComposer(renderer, canvasTarget());
    composer.addPass(new RenderPass(scene, camera));
    bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());
  }
  // 水面の映り込み: 床を隠して描いた世界を一度この画像に撮り、床のシェーダーが上下反転して引く
  const mirror = options.reflect ? canvasTarget() : null,
    mirrorView = new THREE.Matrix4(),
    mirrorTop = new THREE.Vector3();

  const pulse = { e: 0, v: 0 };
  const focus = { x: 0, k: 0, to: 0, hit: 0 };
  const stage = {
    renderer,
    scene,
    camera,
    worldW: WORLD_H,
    kick(power: number) {
      pulse.v += power; // 画面がどんと一度だけ揺れる
    },
    focusOn(x: number, power: number) {
      // すでに寄っている途中なら、行き先を平均して寄り方は控えめに(続けて落ちても、あちこちへ飛ばない)
      const busy = focus.hit > 0.15;
      focus.to = busy ? (focus.to + x) / 2 : x;
      focus.hit = busy ? Math.min(1, focus.hit * 0.5 + 0.45) : 0.65 + 0.35 * power;
    },
    resize() {
      const w = innerWidth,
        h = innerHeight;
      renderer.setSize(w, h);
      composer?.setSize(w, h);
      mirror?.setSize(Math.max(1, Math.floor(w * options.pr * options.reflectScale)), Math.max(1, Math.floor(h * options.pr * options.reflectScale)));
      stage.worldW = WORLD_H * (w / h);
      camera.left = -stage.worldW / 2;
      camera.right = stage.worldW / 2;
      camera.top = WORLD_H / 2;
      camera.bottom = -WORLD_H / 2;
      camera.updateProjectionMatrix();
    },
    // 粒の大きさの基準: ワールドの 1 が、いま何ピクセルか
    pixelsPerUnit: () => (innerHeight * options.pr * camera.zoom) / WORLD_H,

    // 誰か一人を追うのではなく、みんなの勢いの合計で画面全体が呼吸する。
    // 描いている人が多く、速いほど、ぐっと迫って微かに揺れる(飽和するので 50 人でも暴れない)。止まるとゆっくり戻る
    moveCamera(dt: number, t: number, { activity, falling }: Motion) {
      const to = 1 - Math.exp(-activity * PULSE_GAIN),
        pull = PULSE_W * PULSE_W,
        drag = 2 * (to > pulse.e ? PULSE_ZETA : 0.9) * PULSE_W, // 上がるときは弾み、戻るときはゆったり
        steps = Math.max(1, Math.ceil(dt * 120)),
        h = dt / steps;
      for (let i = 0; i < steps; i++) {
        pulse.v += (pull * (to - pulse.e) - drag * pulse.v) * h;
        pulse.e += pulse.v * h;
      }
      const beat = Math.max(0, pulse.e);
      focus.hit *= Math.exp(-dt / FOCUS_HOLD);
      let want = focus.hit > 0.02 ? focus.hit : 0;
      if (falling) {
        want = Math.max(want, FOCUS_LEAD * (0.4 + 0.6 * falling.near));
        if (focus.hit < 0.1) focus.to = falling.x;
      }
      want /= 1 + activity * 0.18; // 人が多いほど弱める
      focus.k += (want - focus.k) * (1 - Math.exp(-dt * (want > focus.k ? FOCUS_IN : FOCUS_OUT)));
      focus.x += (focus.to - focus.x) * (1 - Math.exp(-dt * FOCUS_FOLLOW));
      const close = smooth(clamp01(focus.k));
      camera.zoom = ZOOM_BASE + beat * ZOOM_PUSH + close * FOCUS_ZOOM;
      camera.updateProjectionMatrix();
      // 画面の端(世界の端)より外は映さない範囲で、焦点を画面の中心へ寄せる
      const limX = (stage.worldW / 2) * (1 - 1 / camera.zoom),
        limY = (WORLD_H / 2) * (1 - 1 / camera.zoom);
      camera.position.x = Math.sin(t * 0.9) * SWAY * beat + clamp(focus.x, -limX, limX) * close * FOCUS_PAN;
      camera.position.y = Math.cos(t * 0.7) * SWAY * 0.7 * beat + clamp(FLOOR_Y + FOCUS_Y, -limY, limY) * close * FOCUS_PAN;
      camera.rotation.z = Math.sin(t * 0.6) * ROLL * beat;
      if (bloom) bloom.strength = Math.min(BLOOM_MAX, BLOOM_STRENGTH * (1 + beat * BLOOM_PULSE));
    },

    // sketch(true) = 映り込みを描く間、粒の数を減らしてもらう
    render(floor: Floor, sketch: (on: boolean) => void) {
      if (mirror) {
        // 映り込み: 床を隠して世界を一度撮り、床のシェーダーに渡す(カメラの寄りや揺れも、そのまま反映される)
        camera.updateMatrixWorld();
        mirrorView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        const background = scene.background,
          before = renderer.getRenderTarget();
        floor.mesh.visible = false;
        scene.background = null;
        const top = (mirrorTop.set(0, MIRROR_TOP, 0).applyMatrix4(mirrorView).y + 1) / 2;
        mirror.scissorTest = true;
        mirror.scissor.set(0, 0, mirror.width, Math.ceil(mirror.height * clamp01(top)));
        sketch(true);
        renderer.setRenderTarget(mirror);
        renderer.clear();
        renderer.render(scene, camera);
        renderer.setRenderTarget(before);
        sketch(false);
        scene.background = background;
        floor.mesh.visible = true;
        floor.setReflection(mirror.texture, mirrorView);
      }
      if (composer) composer.render();
      else renderer.render(scene, camera);
    },
  };
  stage.resize();
  return stage;
}
export type Stage = ReturnType<typeof createStage>;

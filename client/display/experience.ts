import * as THREE from 'three';
import type { Draw, Shake, Voice } from '../../shared/protocol.ts';
import { createDust } from './dust.ts';
import { createFloor } from './floor.ts';
import { createFluidField, createWake } from './fluid-field.ts';
import { MAX_LIGHTS, createLights } from './grain-pool.ts';
import { sketchHeads } from './head.ts';
import { options } from './options.ts';
import { createShakeField } from './shake-field.ts';
import { createSmoke } from './smoke.ts';
import { createSound } from './sound.ts';
import { createScreen, createStage } from './stage.ts';
import { createStrokes } from './strokes.ts';
import { createVoiceBurst } from './voice-burst.ts';

// スクリーンに出すもの全部。hear… に入力を渡すと、描く・話す・振るが、それぞれの表現になる

// 粒を丸くするためのテクスチャ
function drawDot() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.beginPath();
  g.arc(32, 32, 30, 0, Math.PI * 2);
  g.fill();
  return new THREE.CanvasTexture(c);
}

// GPU がないと動かない部品。テストでは、代わりのものを渡す
const gpuParts = { createScreen, createSmoke, createDust, createFluidField, createWake };
export type GpuParts = typeof gpuParts;

export function createExperience(parts: GpuParts = gpuParts) {
  const renderer = parts.createScreen(),
    stage = createStage(renderer),
    { scene } = stage,
    PR = options.pr,
    dotTex = drawDot(),
    lights = createLights(),
    sound = createSound();

  const ground = options.shake ? createShakeField({ worldW: stage.worldW, renderer, sound }) : null, // 地平線まで続く、粒の岩の大地。振ると隆起する
    floor = createFloor({ worldW: stage.worldW, land: ground?.uniforms }), // 水面(下へ放った玉が落ちて当たる所。輪が広がる)
    smoke = parts.createSmoke({ renderer, PR, dotTex, lights }),
    dust = parts.createDust({ renderer, PR, dotTex, lights }),
    field = parts.createFluidField({ renderer, PR, dotTex, worldW: stage.worldW, idle: options.shake ? 0 : 1 }), // 背景の流体(全員で共有する。頭が近くを通ると巻き込まれ、光る)
    wake = parts.createWake({ renderer, PR }), // 航跡: 頭から流れ出す、その人の色の流体
    voice = options.voice ? createVoiceBurst({ worldW: stage.worldW }) : null, // 声が生み出す、粒のほとばしり
    strokes = createStrokes({ stage, dotTex, smoke, dust, floor, sound });
  scene.add(dust.points, smoke.points, field.points, wake.points, floor.mesh);
  if (voice) scene.add(voice.group);
  if (ground) scene.add(ground.group);

  addEventListener('resize', () => {
    stage.resize();
    for (const part of [floor, voice, ground]) part?.resize(stage.worldW);
  });

  function hearDraw(id: string, hue: number | undefined, d: Draw) {
    strokes.hear(id, hue, d);
    if (d.type !== 'clear' || !strokes.empty()) return;
    // 誰の線も残っていなければ、ほかの粒も元に戻す
    field.reset(stage.worldW);
    wake.reset();
    dust.clear();
    floor.clear();
  }
  const hearVoice = (id: string, hue: number | undefined, v: Voice) => voice?.hear(id, { ...v, hue });
  // 描いている人は自分の玉から、描いていない人は画面の空いている所が盛り上がる
  const hearShake = (id: string, hue: number | undefined, s: Shake) => ground?.hear(id, { ...s, hue }, strokes.at(id), strokes.places());
  function leave(id: string) {
    voice?.leave(id);
    ground?.leave(id);
    strokes.leave(id);
  }

  function sketch(on: boolean) {
    ground?.flip(on);
    voice?.flip(on);
    strokes.flip(on);
    dust.flip(on);
    smoke.sketch(on);
    sketchHeads(on);
  }

  let t = 0,
    last = performance.now();
  function frame(now: number) {
    const real = Math.max(1e-4, (now - last) / 1000),
      dt = Math.min(real, 1 / 30); // タブ復帰時などの大きな間で動きが暴れないようにする
    last = now;
    t += Math.min(real, 0.1);

    strokes.update(dt, now);
    const lit = strokes.lights().slice(0, MAX_LIGHTS);
    lit.forEach((light, i) => lights.uLights.value[i].set(light.x, light.y, light.r, light.power));
    lights.uLightN.value = lit.length;
    smoke.update(dt, t);
    dust.update(dt, t);
    const heads = strokes.movers(dt);
    // 水の中の指は、水の上の空気をかき混ぜない
    field.update(dt, t, { heads: heads.filter((head) => !head.wet), worldW: stage.worldW });
    wake.update(dt, t, { emitters: strokes.emitters() });
    floor.dive(strokes.divers());
    floor.update(dt, t);
    voice?.update(dt, { pixelsPerUnit: stage.pixelsPerUnit() });
    floor.hush(voice?.presence() ?? 0);
    ground?.update(dt, { pixelsPerUnit: stage.pixelsPerUnit(), heads, marks: strokes.marks(), t });
    const drawing = strokes.motion(),
      singing = voice?.singing() ?? [],
      shaking = ground?.motion() ?? { activity: 0, moving: 0, quakes: [] };
    sound.breathe(drawing.activity + singing.reduce((sum, { loud }) => sum + loud, 0) + shaking.activity, singing, shaking.moving, shaking.quakes);
    stage.moveCamera(Math.min(real, 0.1), t, drawing);
    stage.render(floor, sketch);
  }

  const gap = 1000 / options.fps;
  let drawn = -Infinity;
  renderer.setAnimationLoop((at) => {
    if (at - drawn < gap - 5) return; // 余裕をとる(75 回の画面で半分に落ちないように)
    drawn = at;
    frame(performance.now());
  });

  return {
    canvas: renderer.domElement,
    scene,
    frame,
    hearDraw,
    hearVoice,
    hearShake,
    leave,
    startAudio: sound.start,
    probeAudio: sound.probe,
    // 確認用の数値
    stats: () => ({ strokes: strokes.total(), smoke: smoke.count(), dust: dust.count(), shakes: ground?.count() ?? 0, grains: ground?.grains() ?? 0 }),
  };
}
export type Experience = ReturnType<typeof createExperience>;

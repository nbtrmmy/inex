import * as THREE from 'three';
import type { GpuParts } from '../client/display/experience.ts';

// スクリーンの表現を、GPU なしで動かすための道具。描画だけを空にして、計算は本物を使う

const nothing = () => {};
const gradient = () => ({ addColorStop: nothing });
const canvas = () => ({ getContext: () => ({ beginPath: nothing, arc: nothing, fill: nothing, fillRect: nothing, createRadialGradient: gradient }) });
Object.assign(globalThis, {
  document: { body: { appendChild: nothing }, createElement: canvas },
  location: { search: '?bloom=0&reflect=0' }, // にじみは、本物のレンダラーがないと作れない
  addEventListener: nothing,
  innerHeight: 1000,
});
// 乱数を固定する。模様は毎回ランダムなので、そのままだと、数を数えるテストがときどき失敗する
let seed = 1;
Math.random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
let clock = 1000;
performance.now = () => clock;

const { createExperience } = await import('../client/display/experience.ts');

export function createScene(width = 500) {
  Object.assign(globalThis, { innerWidth: width });
  const renderer = { domElement: {}, setPixelRatio: nothing, setSize: nothing, setAnimationLoop: nothing, render: nothing, clear: nothing, getRenderTarget: () => null, setRenderTarget: nothing };
  // 煙と塵は GPU の中で動くので、ここでは「誰が何粒出したか」だけを数える
  const smoke = new Map<number, number>();
  const parts = {
    createScreen: () => renderer,
    createSmoke: () => ({
      points: new THREE.Object3D(),
      add: (_x: number, _y: number, _vx: number, _vy: number, who: { owner: number }) => smoke.set(who.owner, (smoke.get(who.owner) ?? 0) + 1),
      erase: (owner: number) => smoke.delete(owner),
      setCalm: () => {},
      avoid: () => 0,
      split: nothing,
      shock: nothing,
      update: nothing,
      clear: nothing,
      count: () => 0,
      sketch: nothing,
    }),
    createDust: () => ({ points: new THREE.Object3D(), add: nothing, update: nothing, flip: nothing, clear: nothing, count: () => 0 }),
    createFluidField: () => ({ points: new THREE.Object3D(), update: nothing, reset: nothing }),
    createWake: () => ({ points: new THREE.Object3D(), update: nothing, reset: nothing }),
  } as unknown as GpuParts;
  const experience = createExperience(parts);
  return {
    experience,
    scene: experience.scene,
    smoke,
    tick: () => experience.frame((clock += 1000 / 30)), // 1 コマ = 1/30 秒
  };
}

// 名前で探す。中のバッファやシェーダーの値まで見るので、型は付けない
export const named = (scene: THREE.Scene, name: string): any[] => scene.children.filter((object) => object.name === name);

import type { Experience } from './experience.ts';
import { options } from './options.ts';
import { clamp01 } from './world.ts';

type Timer = ReturnType<typeof setInterval>;

// スマホを振らずに試す: スペースキー(?keys=1 のときは、スペースは声に使うので S キー)を押している間、マウスの動きを手の振りとして扱う。
// 離したあと、山が残っている間は、マウスの位置がスマホの角度になる(左右 = 傾き、上下 = 前後の傾き、ホイール = ひねり)。
// 素早く動かす・速く回すほど、スマホを素早く回したことになる。
// この画面の中だけで動き、サーバーへは送らない
export function startHand(experience: Experience) {
  if (options.keys) startKeys(experience);
  const shakeKey = options.keys ? 'KeyS' : 'Space';
  const FULL = 5; // 1 秒に画面の高さの何倍動かしたら、いちばん強い振りか
  let timer: Timer | null = null, tilt: Timer | null = null, until = 0, twist = 0, px = 0.5, py = 0.5, mx = 0, my = 0, last = 0, wheel = 0, was: { now: number; roll: number; pitch: number; held: boolean } | null = null;
  const send = (x: number, y: number) => {
    const now = performance.now(), roll = timer === null ? px * 2 - 1 : 0, pitch = timer === null ? 1 - py * 2 : 0;
    // 角度の変わる速さ。roll と pitch の 1 は約 0.75 ラジアン、いちばん速い回し方は 10 ラジアン/秒(motion.ts と合わせる)
    const speed = (to: number, from = 0) => (was && timer === null && !was.held ? (to - from) * 75 / Math.max(8, now - was.now) : 0);
    const spin = [speed(roll, was?.roll), speed(pitch, was?.pitch), wheel / 100], size = Math.hypot(...spin);
    const [rollSpeed, pitchSpeed, twistSpeed] = spin.map(n => (size < 0.1 ? 0 : n / Math.max(1, size)));
    was = { now, roll, pitch, held: timer !== null };
    wheel *= 0.5;
    if (size >= 0.25) until = Math.max(until, now + 2600);
    experience.hearShake('hand', undefined, { strength: Math.min(1, Math.hypot(x, y)), x, y, z: 0, roll, pitch, twist, rollSpeed, pitchSpeed, twistSpeed });
  };
  const stop = () => {
    if (timer === null) return;
    clearInterval(timer);
    timer = null;
    until = performance.now() + 2600;
    tilt ??= setInterval(() => {
      twist *= 0.98;
      if (timer === null) send(0, 0);
      if (performance.now() < until || timer !== null) return;
      clearInterval(tilt!);
      tilt = null;
    }, 32);
  };
  addEventListener('wheel', event => { wheel += event.deltaY; twist = Math.max(-1, Math.min(1, twist + event.deltaY / 600)); }, { passive: true });
  addEventListener('pointermove', event => { mx += event.movementX; my += event.movementY; px = event.clientX / innerWidth; py = event.clientY / innerHeight; });
  addEventListener('keydown', event => {
    if (event.code !== shakeKey) return;
    event.preventDefault();
    if (timer !== null) return;
    mx = my = 0;
    last = performance.now();
    timer = setInterval(() => {
      const now = performance.now(), k = 1000 / Math.max(1, now - last) / innerHeight / FULL;
      send(mx * k, -my * k);
      mx = my = 0;
      last = now;
    }, 24);
  });
  addEventListener('keyup', event => { if (event.code === shakeKey) stop(); });
  addEventListener('blur', stop);
}

// 声を出さずに試す(開発用): /display?keys=1。この画面の中だけで動き、サーバーへは送らない
//   ドラッグ = 描く(左ボタンを押したまま動かす)
//   スペースを押している間 = 声 / マウスの上下 = 声の高さ(上が高い) / 左右 = 声の大きさ(右が大きい。-36〜-14 dB)
function startKeys(experience: Experience) {
  let timer: Timer | null = null, x = 0.5, y = 0.5;
  const speak = () => {
    const pitch = 0.13 + 0.49 * (1 - y); // 話し声の範囲(約 100〜370Hz)
    const wave = Array.from({ length: 32 }, (_, i) => {
      const a = (i / 16) * Math.PI * 2;
      return (Math.sin(a) + 0.5 * y * Math.sin(a * 2) + 0.3 * y * Math.sin(a * 3)) / (1 + 0.8 * y);
    });
    experience.hearVoice('keys', undefined, { volume: 5 * 10 ** ((-36 + 22 * x) / 20), pitch, clarity: 0.95, brightness: 0.45, wave });
  };
  const stop = () => {
    if (timer === null) return;
    clearInterval(timer);
    timer = null;
    experience.hearVoice('keys', undefined, { volume: 0 });
  };
  let drawing = false;
  const draw = (type: 'start' | 'move' | 'end') => experience.hearDraw('hand', undefined, { type, x, y: clamp01((y - 0.08) / 0.63) }); // スマホの上端〜下端は、画面の 8〜71% の高さに映る。マウスの真下に線が出るように合わせる
  const at = (event: PointerEvent) => { x = clamp01(event.clientX / innerWidth); y = clamp01(event.clientY / innerHeight); };
  addEventListener('pointerdown', event => { if (event.button) return; at(event); drawing = true; draw('start'); });
  const lift = () => { if (drawing) draw('end'); drawing = false; };
  addEventListener('pointerup', lift);
  addEventListener('pointercancel', lift);
  addEventListener('pointermove', event => { at(event); if (drawing) draw('move'); if (timer !== null) speak(); });
  addEventListener('keydown', event => {
    if (event.code !== 'Space') return;
    event.preventDefault();
    if (timer !== null) return;
    speak();
    timer = setInterval(speak, 50);
  });
  addEventListener('keyup', event => { if (event.code === 'Space') stop(); });
  addEventListener('blur', stop);
}

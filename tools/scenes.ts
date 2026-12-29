// 確認用の場面。スクリーン(/display?demo=1)のページの中で動く。サーバーは通らない
//   1 人が描く: slow fast corner loop rest(止まる) release(止まってから離す) drop(下へ放つ) up(上へ放つ) back(自分の煙を通る)
//   大勢      : drawN voiceN shakeN(N = 人数) mixN(4 割が描き、3 割が話し、3 割が振る) allN(全員が全部。最悪の場合)。idle = 誰もいない
//   山を動かす: tilt(速く) lean(ゆっくり)。はじめに 1 回振ってから、スマホを左右に傾ける
export function playScene(scene: string) {
  const { sin, cos, min, max, abs, floor } = Math,
    { inex } = globalThis;
  document.getElementById('dim')?.classList.add('off');
  const clip = (n: number) => min(1, max(0, n)),
    ping = (t: number) => abs((((t % 2) + 2) % 2) - 1),
    T = performance.now(),
    clock = () => (performance.now() - T) / 1000;

  const [, kind, people] = /^(draw|voice|shake|mix|all)(\d+)$/.exec(scene) ?? [];
  if (kind) {
    const N = Number(people),
      does = (what: string, j: number) => kind === what || kind === 'all' || (kind === 'mix' && what === (j % 10 < 4 ? 'draw' : j % 10 < 7 ? 'voice' : 'shake'));
    let n = 0;
    setInterval(() => {
      const t = clock();
      for (let j = 0; j < N; j++) {
        const id = `p${j}`,
          hue = j / N,
          turn = (n + j * 7) % 140;
        if (does('draw', j)) {
          const type = n === 0 || turn === 20 ? 'start' : turn === 0 ? 'end' : 'move';
          if (n === 0 || turn === 0 || turn >= 20) inex.hearDraw(id, hue, { type, x: clip(0.5 + 0.45 * sin(t * (1 + (j % 5) * 0.4) + j * 2.4)), y: clip(0.45 + 0.38 * cos(t * (1.2 + (j % 4) * 0.35) + j * 1.7)) });
        }
        if (n % 2) continue;
        if (does('voice', j)) inex.hearVoice(id, hue, { volume: 0.25 + 0.2 * sin(t * 2 + j), pitch: 0.3 + (0.4 * (j % 7)) / 7, clarity: 0.9, brightness: 0.4, wave: Array.from({ length: 32 }, (_, i) => sin(i * 0.4 + t * 3)) });
        const q = sin(6.28 * (1.8 + (j % 7) * 0.2) * t + j);
        if (does('shake', j)) inex.hearShake(id, hue, { strength: abs(q), x: 0.8 * q, y: 0.2 * q, z: 0, roll: 0.3 * q, pitch: 0, twist: 0, rollSpeed: 0.7 * q, pitchSpeed: 0, twistSpeed: 0.25 * q });
      }
      n++;
    }, 16);
    return;
  }
  if (scene === 'idle') return;
  if (scene === 'tilt' || scene === 'lean') {
    setInterval(() => {
      const t = clock(),
        q = t % 2.4 < 0.16 ? sin((t % 2.4) * 19.6) * 0.3 : 0; // 山が沈まないように、ときどき軽く振る
      inex.hearShake('p0', 0.6, { strength: q, x: q, y: 0, z: 0, roll: sin(t * (scene === 'tilt' ? 5 : 1)), pitch: 0, twist: 0 });
    }, 24);
    return;
  }

  const corners = [[0.3, 0.3], [0.7, 0.3], [0.7, 0.65], [0.3, 0.65], [0.3, 0.3]];
  const paths: Record<string, (t: number) => number[]> = {
    slow: (t) => [0.25 + 0.12 * t, 0.45 + 0.06 * sin(t * 2)],
    fast: (t) => [0.12 + 0.76 * (1 - ping(t * 1.6)), 0.42 + 0.12 * sin(t * 2.3)],
    corner: (t) => {
      const k = t * 2.2,
        [a, b] = [corners[floor(k) % 4], corners[(floor(k) % 4) + 1]];
      return [a[0] + (b[0] - a[0]) * (k % 1), a[1] + (b[1] - a[1]) * (k % 1)];
    },
    loop: (t) => [0.5 + 0.2 * cos(t * 5), 0.45 + 0.22 * sin(t * 5)],
    rest: (t) => [0.3 + 0.25 * min(1, t * 2), 0.45],
    release: (t) => [0.3 + 0.25 * min(1, t * 2), 0.45],
    drop: (t) => [0.5, t < 0.4 ? 0.3 : 0.3 + 2.2 * (t - 0.4)],
    up: (t) => [0.5, t < 0.4 ? 0.75 : 0.75 - 2.2 * (t - 0.4)],
    back: (t) => [0.3 + 0.4 * (1 - ping(t * 1.1)), 0.45],
  };
  const path = paths[scene];
  if (!path) throw new Error(`知らない場面です: ${scene}`);
  const end = { release: 1.6, drop: 0.6, up: 0.6 }[scene] ?? Infinity;
  const send = (type: 'start' | 'move' | 'end', t: number) => {
    const [x, y] = path(t);
    inex.hearDraw('p0', 0.24, { type, x: clip(x), y: clip(y) });
  };
  send('start', 0);
  const timer = setInterval(() => {
    const t = clock();
    send(t < end ? 'move' : 'end', min(t, end));
    if (t >= end) clearInterval(timer);
  }, 16);
}

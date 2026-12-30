// 確認用の場面。スクリーン(/display?demo=1)のページの中で動く。サーバーは通らない
//   1 人が描く: slow fast corner loop rest(止まる) release(止まってから離す) drop(下へ放つ) up(上へ放つ) back(自分の煙を通る)
//             round(スマホで描いた円) face(続けて描いた顔) big(大きな円) tall(下から上へ描いた線) behind(ほかの人の山のうしろを通る線) swipe(スマホの横いっぱいを速く往復) edges(スマホのふちを 1 周) dive(指で水に潜って、出る)
//   1 人が話す: vowelA vowelI vowelU vowelO(大きさと高さは同じで、声の形だけが違う)
//             hush(小さい) call(大きい) deep(低い) sharp(高い) word(短い一言)
//   1 人が振る: tiltleft tiltright tiltaway tiltnear flat(傾けたまま、左右に振る。flat = 傾けない) edgeleft edgeright backleft backright frontright(端まで倒す) turning(手首を返しながら振る) twist(ひねる) circle(回す)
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
          if (n === 0 || turn === 0 || turn >= 20) inex.hearDraw(id, hue, { type, ratio: 0.5, x: clip(0.5 + 0.45 * sin(t * (1 + (j % 5) * 0.4) + j * 2.4)), y: clip(0.45 + 0.38 * cos(t * (1.2 + (j % 4) * 0.35) + j * 1.7)) });
        }
        if (n % 2) continue;
        if (does('voice', j)) inex.hearVoice(id, hue, { volume: 0.25 + 0.2 * sin(t * 2 + j), pitch: 0.3 + (0.4 * (j % 7)) / 7, clarity: 0.9, brightness: 0.4, wave: Array.from({ length: 32 }, (_, i) => sin(i * 0.4 + t * 3)) });
        const q = sin(6.28 * (1.8 + (j % 7) * 0.2) * t + j);
        if (does('shake', j)) inex.hearShake(id, hue, { strength: abs(q), x: 0.8 * q, y: 0.2 * q, z: 0, roll: 0.3 * q, pitch: 0, twist: 0, away: sin(j * 2.4), rollSpeed: 0.7 * q, pitchSpeed: 0, twistSpeed: 0.25 * q });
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

  // 口の形(共鳴する高さ)が違うと、声の波形が変わる
  const formants: Record<string, number[]> = { vowelA: [780, 1200], vowelI: [300, 2300], vowelU: [330, 1300], vowelO: [500, 850] };
  if (formants[scene]) {
    const hz = 170,
      strength = (n: number) => formants[scene].reduce((sum, at) => sum + 1 / (1 + ((n * hz - at) / 110) ** 2), 0.12) / n,
      raw = Array.from({ length: 32 }, (_, i) => Array.from({ length: 12 }, (_, n) => strength(n + 1) * sin(((n + 1) * i * Math.PI) / 8 + 0.35 * n)).reduce((a, b) => a + b)),
      top = max(...raw.map(abs));
    setInterval(() => inex.hearVoice('p0', 0.55, { volume: 0.5 + 0.06 * sin(clock() * 5), pitch: 0.33 + 0.02 * sin(clock() * 2), clarity: 0.95, brightness: 0.4, wave: raw.map((v) => v / top), side: 1 }), 33);
    return;
  }
  // 声の大きさと高さ。hush = 小さい, call = 大きい, deep = 低い, sharp = 高い, word = 短い一言(0.5 秒で終わる)
  const voices: Record<string, number[]> = { hush: [0.09, 0.33], call: [0.95, 0.33], deep: [0.6, 0.12], sharp: [0.8, 0.6], word: [0.8, 0.33] };
  if (voices[scene]) {
    const [volume, pitch] = voices[scene];
    const timer = setInterval(() => {
      const t = clock(), on = scene !== 'word' || t < 0.5;
      inex.hearVoice('p0', 0.93, { volume: on ? volume * (0.9 + 0.1 * sin(t * 9)) : 0, pitch, clarity: 0.95, brightness: 0.4, wave: Array.from({ length: 32 }, (_, i) => sin(i * 0.4) + 0.5 * sin(i * 0.8 + 1)), side: 1 });
      if (!on) clearInterval(timer);
    }, 33);
    return;
  }
  const gestures: Record<string, (t: number, q: number) => number[]> = {
    // [x, y, 右下がり, 奥へ, ひねり]
    tiltleft: (_, q) => [0.8 * q, 0.15 * q, -0.75, 0, 0],
    tiltright: (_, q) => [0.8 * q, 0.15 * q, 0.75, 0, 0],
    tiltaway: (_, q) => [0.8 * q, 0, 0, 0.75, 0],
    tiltnear: (_, q) => [0.8 * q, 0, 0, -0.75, 0],
    front: (_, q) => [0.8 * q, 0.1 * q, 0, 0, 0],
    away: (_, q) => [0.8 * q, 0.1 * q, 0, 0, 0],
    // 本物の手首と同じく、傾きも一緒に送る
    tipaway: (_, q) => [0.8 * q, 0.1 * q, 0, 0.75, 0],
    edgeleft: (_, q) => [0.8 * q, 0.1 * q, -1, 0, 0],
    edgeright: (_, q) => [0.8 * q, 0.1 * q, 1, 0, 0],
    backleft: (_, q) => [0.8 * q, 0.1 * q, -1, 0.75, 0],
    backright: (_, q) => [0.8 * q, 0.1 * q, 1, 0.75, 0],
    frontright: (_, q) => [0.8 * q, 0.1 * q, 1, -0.75, 0],
    flat: (_, q) => [0.8 * q, 0.1 * q, 0, 0, 0],
    turning: (t, q) => [0.8 * q, 0.2 * q, 0.8 * sin(t * 4), 0.6 * cos(t * 4), 0],
    twist: (t) => [0.05, 0, 0, 0, 0.8 * sin(t * 9)],
    circle: (t) => [0.8 * cos(t * 9), 0.8 * sin(t * 9), 0.3 * cos(t * 9), 0.3 * sin(t * 9), 0],
  };
  if (gestures[scene]) {
    const move = (t: number) => gestures[scene](t, cos(6.28 * 2.2 * t));
    setInterval(() => {
      const t = clock(),
        [x, y, roll, pitch, twist] = move(t),
        soon = move(t + 0.01),
        speed = [2, 3, 4].map((i) => max(-1, min(1, (soon[i] - move(t)[i]) * 7.5)));
      inex.hearShake('p0', 0.08, { strength: min(1, Math.hypot(x, y)), x, y, z: 0, roll, pitch, twist, away: { front: -1, away: 1, tipaway: 1, backleft: 1, backright: 1, frontright: -1 }[scene] ?? pitch, rollSpeed: speed[0], pitchSpeed: speed[1], twistSpeed: speed[2] });
    }, 32);
    return;
  }

  // スマホで描いたもの。[横, 縦] は、縦の長さを 1 とした、スマホの上の場所
  const RATIO = 0.5,
    ringOf = (x: number, y: number, r: number) => (k: number) => [x + r * cos(k * 6.4 - 1.6), y + r * sin(k * 6.4 - 1.6)],
    strokesOf: Record<string, { from: number; time: number; at: (k: number) => number[] }[]> = {
      round: [{ from: 0, time: 0.9, at: ringOf(0.25, 0.45, 0.17) }],
      face: [
        { from: 0, time: 0.6, at: ringOf(0.25, 0.45, 0.2) },
        { from: 0.75, time: 0.12, at: (k) => [0.18, 0.38 + 0.05 * k] },
        { from: 1.0, time: 0.12, at: (k) => [0.32, 0.38 + 0.05 * k] },
        { from: 1.25, time: 0.25, at: (k) => [0.17 + 0.16 * k, 0.52 + 0.05 * sin(k * 3.14)] },
      ],
      big: [{ from: 0, time: 1.0, at: ringOf(0.25, 0.55, 0.23) }],
      tall: [{ from: 0, time: 1.0, at: (k) => [0.25 + 0.03 * sin(k * 9), 0.92 - 0.88 * k] }],
      // 真ん中から始めて、スマホのふちを 1 周する
      edges: [{ from: 0, time: 1.5, at: (k) => { const [a, b, i] = [[0.25, 0.3], [0.25, 0], [0.5, 0], [0.5, 1], [0, 1], [0, 0], [0.25, 0]].reduce((all, p, n, list) => (n === floor(min(5.999, k * 6)) ? [p, list[n + 1], n] : all), [[0, 0], [0, 0], 0] as [number[], number[], number]), m = k * 6 - i; return [a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m]; } }],
      // 指で水に潜り、水の中を進んで、また出る
      dive: [{ from: 0, time: 1.8, at: (k) => (k < 0.25 ? [0.12, 0.35 + 2.24 * k] : k < 0.7 ? [0.12 + 0.55 * (k - 0.25), 0.91 + 0.04 * sin((k - 0.25) * 22)] : [0.367 + 0.1 * (k - 0.7), max(0.4, 0.91 - 2 * (k - 0.7))]) }],
      swipe: Array.from({ length: 6 }, (_, i) => ({ from: i * 0.45, time: 0.18, at: (k: number) => [i % 2 ? 0.46 - 0.42 * k : 0.04 + 0.42 * k, 0.4 + 0.02 * i] })),
    };
  if (strokesOf[scene]) {
    for (const { from, time, at } of strokesOf[scene]) {
      const put = (type: 'start' | 'move' | 'end', k: number) => {
        const [x, y] = at(k);
        inex.hearDraw('p0', 0.55, { type, x: clip(x / RATIO), y: clip(y), ratio: RATIO });
      };
      setTimeout(() => {
        const begun = clock();
        put('start', 0);
        const timer = setInterval(() => {
          const k = min(1, (clock() - begun) / time);
          put(k < 1 ? 'move' : 'end', k);
          if (k >= 1) clearInterval(timer);
        }, 16);
      }, from * 1000);
    }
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
  if (scene === 'behind') {
    setInterval(() => {
      const q = cos(6.28 * 2.2 * clock());
      inex.hearShake('p1', 0.08, { strength: abs(q), x: 0.8 * q, y: 0, z: 0, roll: 0.7, pitch: -0.1, twist: 0 });
    }, 32);
  }
  const path = paths[scene === 'behind' ? 'loop' : scene];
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

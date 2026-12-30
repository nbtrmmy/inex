import assert from 'node:assert/strict';
import test from 'node:test';
import { createScene, named } from './scene.ts';
import { FLOOR_Y, belowAt } from '../client/display/world.ts';

test('simultaneous participants keep separate brush strokes and clear only their own marks', () => {
  const { experience: e, scene, smoke, tick } = createScene();
  e.hearDraw('a', 0, { type: 'start', x: 0.1, y: 0.5 });
  e.hearDraw('b', 0.5, { type: 'start', x: 0.9, y: 0.5 });
  e.hearDraw('a', undefined, { type: 'move', x: 0.2, y: 0.5 });
  e.hearDraw('b', undefined, { type: 'move', x: 0.8, y: 0.5 });
  tick(); tick(); tick();
  const strokes = named(scene, 'stroke');
  assert.equal(strokes.length, 2);
  const [a, b] = strokes;
  assert.equal(a.userData.sourceId, 'a');
  const tintA = a.material.uniforms.uTint.value, tintB = b.material.uniforms.uTint.value;
  assert.ok(tintA.x > tintA.z && tintB.z > tintB.x);   // each line glows in its owner's hue
  assert.ok(a.geometry.drawRange.count > 0 && b.geometry.drawRange.count > 0);
  assert.ok(a.geometry.attributes.position.getX(0) < 0);
  assert.ok(b.geometry.attributes.position.getX(0) > 0);
  assert.ok(smoke.size === 2 && [...smoke.values()].every((n) => n > 100)); // それぞれの煙

  e.hearDraw('a', undefined, { type: 'clear' });
  assert.deepEqual(named(scene, 'stroke'), [b]);
  assert.equal(smoke.size, 1); // 消えるのは、自分の煙だけ

  // b keeps drawing after a cleared
  const before = b.geometry.drawRange.count;
  e.hearDraw('b', undefined, { type: 'move', x: 0.6, y: 0.5 });
  tick();
  assert.ok(b.geometry.drawRange.count > before);
  e.hearDraw('b', undefined, { type: 'end', x: 0.6, y: 0.5 });
  assert.equal(e.stats().strokes, 2);
});

test('the light of a line is closed round at its start and at its moving tip', () => {
  const { experience: e, scene, tick } = createScene();
  e.hearDraw('a', 0, { type: 'start', x: 0.1, y: 0.5 });
  for (let i = 1; i <= 8; i++) { e.hearDraw('a', undefined, { type: 'move', x: 0.1 + i * 0.09, y: 0.5 }); tick(); }
  const { geometry } = named(scene, 'stroke')[0];
  const cap = geometry.attributes.aCap, at = geometry.attributes.position;
  const last = geometry.drawRange.count / 6 * 2;   // 最後の点の、さらに先に足した頂点
  assert.equal(cap.getX(0), 1);
  assert.equal(cap.getX(last), 1);
  assert.equal(cap.getX(last - 2), 0);
  const width = Math.hypot(at.getX(last - 2) - at.getX(last - 1), at.getY(last - 2) - at.getY(last - 1)) / 2;
  const ahead = Math.hypot(at.getX(last) - at.getX(last - 2), at.getY(last) - at.getY(last - 2));
  assert.ok(width > 0 && Math.abs(ahead - width) < 1e-3, `${ahead} / ${width}`);   // 幅と同じだけ先へ = 丸い
  assert.ok(at.getX(last) > at.getX(last - 2));   // 進む向きへ
});

test('a line that is already being drawn appears on a screen opened later, and points sent together are all followed', () => {
  const { experience: e, scene, tick } = createScene();
  for (const x of [0.3, 0.5, 0.7]) e.hearDraw('a', 0.2, { type: 'move', x, y: 0.5 }); // start は届いていない
  assert.equal(named(scene, 'stroke').length, 1);
  for (let i = 0; i < 20; i++) tick();
  const { geometry } = named(scene, 'stroke')[0], at = geometry.attributes.position;
  const last = geometry.drawRange.count / 6 * 2 - 2;
  assert.ok(Math.abs(at.getX(last) - 0.2 * 5) < 0.3, `${at.getX(last)}`); // 最後の点まで来ている(画面の横幅は 5)
});

const TOP = 5 / 1.14, SIDE = 8.9 / 1.14; // いつも画面に映っている範囲の、上の端と右の端(画面の横幅が 17.8 のとき)

// 線の左右・上下の端
const box = (stroke: any) => {
  const at = stroke.geometry.attributes.position, last = stroke.geometry.drawRange.count / 6 * 2;
  const xs: number[] = [], ys: number[] = [];
  for (let i = 0; i < last; i += 2) { xs.push((at.getX(i) + at.getX(i + 1)) / 2); ys.push((at.getY(i) + at.getY(i + 1)) / 2); }
  return { left: Math.min(...xs), right: Math.max(...xs), wide: Math.max(...xs) - Math.min(...xs), high: Math.max(...ys) - Math.min(...ys) };
};

test('a circle drawn on a tall phone stays a circle on the wide screen', () => {
  const { experience: e, scene, tick } = createScene(1780);
  const ratio = 0.5;
  for (let i = 0; i <= 60; i++) {
    const a = (i / 60) * Math.PI * 2;
    e.hearDraw('a', 0, { type: i ? 'move' : 'start', x: 0.5 + (0.2 / ratio) * Math.sin(a), y: 0.45 - 0.2 * Math.cos(a), ratio });
    tick();
  }
  const { wide, high } = box(named(scene, 'stroke')[0]);
  assert.ok(Math.abs(wide / high - 1) < 0.05, `${wide} x ${high}`);
});

test('the first touch reaches both edges of the screen, and strokes drawn one after another keep their distance', () => {
  const { experience: e, scene, tick } = createScene(1780);   // 画面の横幅は 17.8
  const dash = (id: string, x: number) => {
    e.hearDraw(id, 0, { type: 'start', x, y: 0.3, ratio: 0.5 });
    for (let i = 1; i < 8; i++) { e.hearDraw(id, 0, { type: 'move', x, y: 0.3 + i * 0.01, ratio: 0.5 }); tick(); }
    e.hearDraw(id, 0, { type: 'end', x, y: 0.37, ratio: 0.5 });
    return box(named(scene, 'stroke').at(-1)).left;
  };
  assert.ok(Math.abs(dash('left', 0) + SIDE) < 0.1 && Math.abs(dash('right', 1) - SIDE) < 0.1);
  const one = dash('eyes', 0.3), two = dash('eyes', 0.7);   // 左の目と、右の目
  assert.ok(Math.abs(two - one - 0.4 * 0.5 * 2 * TOP) < 0.2, `${two - one}`);
  for (let i = 0; i < 70; i++) tick();   // 前の線が消えたあとは、また触れた場所から
  assert.ok(Math.abs(dash('eyes', 1) - SIDE) < 0.1);
});

test('the end of a round shape is not mistaken for a throw, but a straight flick up is', () => {
  const top = (path: (k: number) => [number, number]) => {
    const { experience: e, scene, tick } = createScene(1780);
    for (let i = 0; i <= 18; i++) { const [x, y] = path(i / 18); e.hearDraw('a', 0, { type: i ? (i < 18 ? 'move' : 'end') : 'start', x, y, ratio: 0.5 }); tick(); }
    for (let i = 0; i < 25; i++) tick();
    const at = named(scene, 'stroke')[0].geometry;
    let high = -Infinity;
    for (let i = 0; i < at.drawRange.count / 3; i++) high = Math.max(high, at.attributes.position.getY(i));
    return high;
  };
  const circle = top((k) => [0.5 + 0.4 * Math.sin(k * 6.28), 0.45 - 0.2 * Math.cos(k * 6.28)]), flick = top((k) => [0.5, 0.9 - 0.65 * k * k]);
  assert.ok(circle < 3.2 && flick > 3.5, `${circle} / ${flick}`);
});

const ring = (e: any, tick: () => void, id = 'a') => {
  for (let i = 0; i <= 40; i++) {
    const a = (i / 40) * Math.PI * 2;
    e.hearDraw(id, 0, { type: i ? (i < 40 ? 'move' : 'end') : 'start', x: 0.5 + 0.4 * Math.sin(a), y: 0.45 - 0.2 * Math.cos(a), ratio: 0.5 });
    tick();
  }
};

test('a touch lands on the same place of the screen as ever, and is nearer the lower it is', () => {
  const { experience: e, scene, tick } = createScene(1780);
  const dash = (y: number) => {
    for (let i = 0; i < 30; i++) { e.hearDraw(`at${y}`, 0, { type: i ? 'move' : 'start', x: 0.5 + i * 0.01, y, ratio: 0.5 }); tick(); }
    const at = named(scene, 'stroke').at(-1).geometry, n = at.drawRange.count / 6;   // 真ん中あたりの、高さと太さ
    const [a, b] = [0, 1].map((side) => at.attributes.position.getY((n >> 1) * 2 + side));
    return { y: (a + b) / 2, thick: Math.abs(a - b) };
  };
  const top = dash(0), middle = dash(0.5), near = dash(0.8), bottom = dash(1);
  assert.ok(Math.abs(top.y - TOP) < 0.02 && Math.abs(middle.y) < 0.02 && Math.abs(bottom.y + TOP) < 0.02, `${top.y} ${middle.y} ${bottom.y}`);
  assert.ok(near.thick > middle.thick * 1.5 && middle.thick > top.thick * 1.5, `${top.thick} ${middle.thick} ${near.thick}`);
});

test('a finger that starts in the middle reaches the side edges too, without a jump on the way', () => {
  for (const way of [-1, 1]) {
    const { experience: e, scene, tick } = createScene(1780);
    e.hearDraw('a', 0, { type: 'start', x: 0.5, y: 0.5, ratio: 0.5 });
    for (let i = 1; i <= 60; i++) { e.hearDraw('a', 0, { type: 'move', x: 0.5 + way * Math.min(0.5, i / 100), y: 0.5, ratio: 0.5 }); tick(); }
    const { left, right } = box(named(scene, 'stroke')[0]);
    assert.ok(Math.abs((way > 0 ? right : left) - way * SIDE) < 0.4, `${left} ${right}`); // バネの行き過ぎの分だけ、少し先へ出てもよい
  }
});

test('a finger can dive under the water and come out again: one valley each way, and the line goes on below', () => {
  const dive = (steps: number) => {
    const { experience: e, scene, tick } = createScene(1780), { uDentN, uDents } = named(scene, 'floor')[0].material.uniforms;
    const go = (from: number, to: number) => { for (let i = 1; i <= steps; i++) { e.hearDraw('a', 0, { type: 'move', x: 0.5, y: from + ((to - from) * i) / steps, ratio: 0.5 }); tick(); } for (let i = 0; i < 8; i++) tick(); };
    e.hearDraw('a', 0, { type: 'start', x: 0.5, y: 0.6, ratio: 0.5 });
    go(0.6, 0.95);
    const down = uDentN.value, strong = uDents.value[0].z, { attributes } = named(scene, 'stroke')[0].geometry, low = Math.min(...Array.from({ length: 200 }, (_, i) => attributes.position.getY(i)));
    for (let i = 0; i < 20; i++) { e.hearDraw('a', 0, { type: 'move', x: 0.5 + i * 0.01, y: 0.95, ratio: 0.5 }); tick(); }
    const still = uDentN.value;
    go(0.95, 0.6);
    return { down, still, up: uDentN.value, low, strong };
  };
  const slow = dive(20), fast = dive(3);
  for (const { down, still, up, low } of [slow, fast]) assert.ok(down === 1 && still === 1 && up === 2 && low < -3.9, JSON.stringify({ down, still, up, low }));
  assert.ok(fast.strong > slow.strong * 1.3, `${slow.strong} ${fast.strong}`);
});

test('points that arrive late, all at once, are still followed in order, and the line catches up soon', () => {
  const zigzag = (bunch: number) => {
    const { experience: e, scene, tick } = createScene(1780), at = (i: number) => ({ x: 0.3 + i * 0.01, y: 0.4 + 0.1 * Math.abs(((i / 10) % 2) - 1), ratio: 0.5 });
    e.hearDraw('a', 0, { type: 'start', ...at(0) });
    for (let i = 1; i <= 40; i++) {
      e.hearDraw('a', 0, { type: 'move', ...at(i) });
      if (i % bunch === 0) for (let j = 0; j < bunch; j++) tick(); // まとめて届く
    }
    const { geometry } = named(scene, 'stroke')[0], n = geometry.drawRange.count / 6;
    for (let i = 0; i < 4; i++) tick();
    return { ...box(named(scene, 'stroke')[0]), n };
  };
  const smooth = zigzag(1), late = zigzag(20);
  assert.ok(Math.abs(late.high / smooth.high - 1) < 0.1 && Math.abs(late.wide / smooth.wide - 1) < 0.1, JSON.stringify([smooth, late]));
});

// 線が真下の地面に落とす光の強さ。y = 画面での高さ
const lightOn = (scene: any, x: number, y: number) => {
  const { uTrail, uW } = named(scene, 'shake')[0].children[1].material.uniforms, { data, width, height } = uTrail.value.image;
  return data[(Math.round(((y - FLOOR_Y) / 8.2) * height - 0.5) * width + Math.round((x / uW.value + 0.5) * width - 0.5)) * 4 + 3];
};

test('a drawing stays where it was drawn, floats above the ground and only sheds light straight below it', () => {
  const { experience: e, scene, tick } = createScene(1780);
  ring(e, tick);
  const stroke = named(scene, 'stroke')[0], at = stroke.geometry.attributes.position, before = [...at.array.slice(0, 120)];
  assert.equal(named(scene, 'shake')[0].children[1].material.uniforms.uCut, undefined);   // 地面は彫らない
  // 円の下の端の光は、線のうしろではなく、線より下に落ちる
  const { left, wide } = box(stroke), x = left + wide / 2, low = TOP - 2 * TOP * 0.65;
  assert.ok(lightOn(scene, x, belowAt(low)) > 1.5 * lightOn(scene, x, low + 0.5), `${lightOn(scene, x, belowAt(low))} ${lightOn(scene, x, low + 0.5)}`);
  for (let i = 0; i < 24; i++) tick();   // 0.8 秒後
  assert.deepEqual([...at.array.slice(0, 120)], before);
  assert.ok(stroke.position.x === 0 && stroke.position.y === 0 && stroke.scale.x === 1);
  for (let i = 0; i < 36; i++) tick();
  assert.equal(named(scene, 'stroke').length, 0);
  for (let i = 0; i < 200; i++) tick();
  assert.equal(lightOn(scene, x, belowAt(low)), 0);
});

test('a line thrown down still falls into the water, and cuts no groove on its way', () => {
  const { experience: e, scene, tick } = createScene(1780);
  for (let i = 0; i <= 10; i++) { e.hearDraw('a', 0, { type: i ? (i < 10 ? 'move' : 'end') : 'start', x: 0.5, y: 0.2 + 0.6 * (i / 10) ** 2, ratio: 0.5 }); tick(); }
  const stroke = named(scene, 'stroke')[0];
  let low = Infinity;
  for (let i = 0; i < 25; i++) {
    tick();
    const at = stroke.geometry;
    for (let j = 0; j < at.drawRange.count / 3; j++) low = Math.min(low, at.attributes.position.getY(j));
  }
  assert.ok(low < -3.3, `${low}`);
});

test('a line thrown into the water opens a valley where it lands, deeper for a harder throw, and the water closes again', () => {
  const landing = (step: number) => {
    const { experience: e, scene, tick } = createScene(1780);
    const { uDents, uDentN } = named(scene, 'floor')[0].material.uniforms;
    let y = 0.2, seen = 0, at = 0;
    e.hearDraw('a', undefined, { type: 'start', x: 0.5, y, ratio: 0.5 });
    for (let i = 0; i < 20 && y < 0.95; i++) {
      e.hearDraw('a', undefined, { type: 'move', x: 0.5, y: (y += step), ratio: 0.5 });
      tick();
    }
    e.hearDraw('a', undefined, { type: 'end', x: 0.5, y, ratio: 0.5 });
    for (let i = 0; i < 30; i++) {
      tick();
      if (uDentN.value && uDents.value[0].z > seen) [seen, at] = [uDents.value[0].z, uDents.value[0].x];
    }
    // 大地の粒も、同じ谷を読む
    assert.equal(named(scene, 'shake')[0].children[1].material.uniforms.uDents.value, uDents.value);
    for (let i = 0; i < 90; i++) tick();
    assert.equal(uDentN.value, 0);
    return { seen, at };
  };
  const soft = landing(0.055), hard = landing(0.14);
  assert.ok(hard.seen > 0.4 && Math.abs(hard.at) < 1, JSON.stringify(hard));
  assert.ok(hard.seen >= soft.seen, JSON.stringify([soft, hard]));
});

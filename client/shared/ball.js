import * as THREE from 'three';

// Draw の頭: 粒でできた立体の球。
// ref/movie.mp4(POP Fluid Solver の塊)の動きを写したもの:
//  - 内側までぎっしり粒が詰まった球。ふちが明るく(リム)、光の当たる側がより明るい
//  - 動かすと塊が進む向きに押しつぶされ、後ろの粒が尾を引いて涙形に伸びる(粒ごとに遅れ方がちがう)
//  - 表面から細い毛(フィラメント)が生え、速いほど後ろへなびく
//  - 進む向きに合わせて転がる(回転軸は速度に垂直)。止まっていてもゆっくり息をして回る
// 平行投影のカメラでも立体に見えるよう、粒の位置を球として回してから明るさを決める。

const LIGHT = new THREE.Vector3(-0.35, 0.55, 0.76).normalize();
const UP = new THREE.Vector3(0.3, 1, 0.2).normalize();
const _q = new THREE.Quaternion(),
  _axis = new THREE.Vector3(),
  _v = new THREE.Vector3();

export function createBall({ color, dotTex, PR = 1, radius = 0.5, count = 1100, hairs = 80 }) {
  const R = radius;
  const group = new THREE.Group();

  // ---- 粒 ----
  const dir = new Float32Array(count * 3); // 回転済みの単位ベクトル(毎フレーム回して持ち越す)
  const rad = new Float32Array(count), // 中心からの距離(0..1)。ふち寄りに多く、内側にも少し
    lag = new Float32Array(count), // 動いた時の遅れやすさ
    ph = new Float32Array(count),
    sp = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    _v.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
    if (_v.lengthSq() < 1e-4) _v.set(1, 0, 0);
    _v.normalize();
    dir.set([_v.x, _v.y, _v.z], i * 3);
    rad[i] = Math.random() < 0.62 ? 0.86 + Math.random() * 0.14 : Math.pow(Math.random(), 0.6) * 0.9;
    lag[i] = Math.pow(Math.random(), 1.6);
    ph[i] = Math.random() * Math.PI * 2;
    sp[i] = 0.8 + Math.random() * 1.6;
  }
  const pPos = new Float32Array(count * 3),
    pCol = new Float32Array(count * 3);
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
  const pMat = new THREE.PointsMaterial({
    map: dotTex,
    vertexColors: true,
    size: 1.8 * PR,
    sizeAttenuation: false,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(pGeo, pMat);
  points.frustumCulled = false;

  // ---- 毛(2 区間の折れ線: 付け根 → 途中 → 先) ----
  const hDir = new Float32Array(hairs * 3),
    hLen = new Float32Array(hairs),
    hPh = new Float32Array(hairs),
    hSp = new Float32Array(hairs);
  for (let i = 0; i < hairs; i++) {
    _v.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
    hDir.set([_v.x, _v.y, _v.z], i * 3);
    hLen[i] = 0.3 + Math.random() * 0.8;
    hPh[i] = Math.random() * Math.PI * 2;
    hSp[i] = 1 + Math.random() * 2;
  }
  const lPos = new Float32Array(hairs * 4 * 3),
    lCol = new Float32Array(hairs * 4 * 3);
  const lGeo = new THREE.BufferGeometry();
  lGeo.setAttribute('position', new THREE.BufferAttribute(lPos, 3));
  lGeo.setAttribute('color', new THREE.BufferAttribute(lCol, 3));
  const lines = new THREE.LineSegments(
    lGeo,
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  );
  lines.frustumCulled = false;

  // ---- ワイヤーフレームの殻: 低ポリの多面体(角ばった線)。球と、まわりの粒の輪(AVOID_R)の隙間を埋める ----
  // 頂点は少しずつずれ、約 0.09 秒ごとにパチッと切り替わる。線の明るさもときどき瞬く(パリパリ感)
  const WIRE_R = R * 1.3;
  const ico = new THREE.IcosahedronGeometry(1, 1).toNonIndexed();
  const ipos = ico.attributes.position;
  const vIndex = new Map(),
    wd = [],
    edgeSet = new Set(),
    edges = [];
  const vid = (k) => {
    const key = `${ipos.getX(k).toFixed(3)},${ipos.getY(k).toFixed(3)},${ipos.getZ(k).toFixed(3)}`;
    if (!vIndex.has(key)) {
      vIndex.set(key, wd.length / 3);
      _v.set(ipos.getX(k), ipos.getY(k), ipos.getZ(k)).normalize();
      wd.push(_v.x, _v.y, _v.z);
    }
    return vIndex.get(key);
  };
  for (let f = 0; f < ipos.count; f += 3) {
    const ids = [vid(f), vid(f + 1), vid(f + 2)];
    for (let e = 0; e < 3; e++) {
      const i0 = ids[e],
        i1 = ids[(e + 1) % 3];
      const key = i0 < i1 ? `${i0}-${i1}` : `${i1}-${i0}`;
      if (!edgeSet.has(key)) {
        edgeSet.add(key);
        edges.push(i0, i1);
      }
    }
  }
  ico.dispose();
  const wn = wd.length / 3,
    ne = edges.length / 2;
  const wDir = new Float32Array(wd),
    wLag = Float32Array.from({ length: wn }, () => Math.random()),
    wJit = new Float32Array(wn), // 頂点のずれ(-1..1)。一定間隔で振り直す
    eFlick = new Float32Array(ne).fill(1),
    vP = new Float32Array(wn * 3);
  let wClock = 0;
  const wPos = new Float32Array(ne * 2 * 3),
    wCol = new Float32Array(ne * 2 * 3);
  const wGeo = new THREE.BufferGeometry();
  wGeo.setAttribute('position', new THREE.BufferAttribute(wPos, 3));
  wGeo.setAttribute('color', new THREE.BufferAttribute(wCol, 3));
  const wire = new THREE.LineSegments(
    wGeo,
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  );
  wire.frustumCulled = false;

  group.add(points, lines, wire);

  const base = new THREE.Color(0xffffff).lerp(color, 0.25);
  let vx = 0,
    vy = 0; // なめらかにした速度(進む向きの尾の向き)

  function rotate(arr, n, q) {
    for (let i = 0; i < n; i++) {
      _v.set(arr[i * 3], arr[i * 3 + 1], arr[i * 3 + 2]).applyQuaternion(q).normalize();
      arr[i * 3] = _v.x;
      arr[i * 3 + 1] = _v.y;
      arr[i * 3 + 2] = _v.z;
    }
  }

  // vel: ワールド座標の速度(単位/秒)、fast: 0..1 の速さ、size: 奥行きによる大きさ
  function update(dt, t, velX, velY, speed, fast, size) {
    const k = Math.min(1, dt * 12);
    vx += (velX - vx) * k;
    vy += (velY - vy) * k;
    const sm = Math.hypot(vx, vy);
    const hx = sm > 0.5 ? vx / sm : 0,
      hy = sm > 0.5 ? vy / sm : 0;

    // 転がる: 回転軸は速度に垂直、角速度 = 速さ / 半径(上限あり)。止まっていてもゆっくり回る
    _axis.set(-hy, hx, 0);
    const roll = Math.min(9, sm / R) * (sm > 0.5 ? 0.8 : 0);
    if (roll > 0.01) {
      _q.setFromAxisAngle(_axis, roll * dt);
      rotate(dir, count, _q);
      rotate(hDir, hairs, _q);
      rotate(wDir, wn, _q);
    }
    _q.setFromAxisAngle(UP, 0.55 * dt);
    rotate(dir, count, _q);
    rotate(hDir, hairs, _q);
    rotate(wDir, wn, _q);

    const amp = 0.06 + 0.15 * fast; // 表面のゆらぎ
    for (let i = 0; i < count; i++) {
      const wx = dir[i * 3],
        wy = dir[i * 3 + 1],
        wz = dir[i * 3 + 2];
      const n =
        1 +
        amp * (0.6 * Math.sin(t * sp[i] + ph[i] + wx * 3.1) + 0.4 * Math.sin(t * 1.9 * sp[i] - ph[i] * 1.3 + wy * 4.3));
      const r = rad[i] * n * R;
      const dotv = wx * hx + wy * hy;
      const behind = 0.5 - 0.5 * dotv; // 0 = 進む側, 1 = 後ろ側
      const trail = fast * R * lag[i] * (0.3 + 2.2 * behind); // 後ろの粒ほど大きく遅れる
      const squash = fast * R * 0.14 * Math.max(0, dotv); // 進む側は少しつぶれる
      pPos[i * 3] = wx * r - hx * (trail + squash);
      pPos[i * 3 + 1] = wy * r - hy * (trail + squash);
      pPos[i * 3 + 2] = wz * r;

      // 明るさ: 光の当たる側 + ふちの光(リム)。奥側(wz < 0)と内側の粒は暗く、遅れた粒は薄れる
      const lam = Math.max(0, wx * LIGHT.x + wy * LIGHT.y + wz * LIGHT.z);
      const rim = Math.pow(1 - Math.abs(wz), 2.5);
      const b = ((0.22 + 0.78 * lam) * (wz > 0 ? 1 : 0.4) + 0.55 * rim) * (0.45 + 0.55 * rad[i]) * (1 - 0.6 * lag[i] * fast * behind);
      pCol[i * 3] = base.r * b;
      pCol[i * 3 + 1] = base.g * b;
      pCol[i * 3 + 2] = base.b * b;
    }
    pGeo.attributes.position.needsUpdate = true;
    pGeo.attributes.color.needsUpdate = true;
    pMat.size = Math.max(1.1, Math.min(3.2, 1.5 * Math.sqrt(size))) * PR;

    // 殻: 球と同じ向きに引きずられて伸びる。頂点は一定間隔でパチッとずれ、線は瞬く
    wClock += dt;
    const tick = wClock > 0.09;
    if (tick) {
      wClock = 0;
      for (let i = 0; i < wn; i++) wJit[i] = (Math.random() - 0.5) * 2;
      for (let e = 0; e < ne; e++) eFlick[e] = Math.random() < 0.1 ? 1.6 : 0.55 + Math.random() * 0.45;
    }
    const jit = 0.05 + 0.16 * fast;
    for (let i = 0; i < wn; i++) {
      const wx = wDir[i * 3],
        wy = wDir[i * 3 + 1],
        wz = wDir[i * 3 + 2];
      const behind = 0.5 - 0.5 * (wx * hx + wy * hy);
      const trail = fast * R * wLag[i] * (0.2 + 1.6 * behind);
      const squash = fast * R * 0.12 * Math.max(0, wx * hx + wy * hy);
      const r = WIRE_R * (1 + jit * wJit[i]);
      vP[i * 3] = wx * r - hx * (trail + squash);
      vP[i * 3 + 1] = wy * r - hy * (trail + squash);
      vP[i * 3 + 2] = wz * r;
    }
    for (let e = 0; e < ne; e++) {
      const i0 = edges[e * 2],
        i1 = edges[e * 2 + 1];
      const mz = (wDir[i0 * 3 + 2] + wDir[i1 * 3 + 2]) / 2,
        mx = (wDir[i0 * 3] + wDir[i1 * 3]) / 2,
        my = (wDir[i0 * 3 + 1] + wDir[i1 * 3 + 1]) / 2;
      const lam = Math.max(0, mx * LIGHT.x + my * LIGHT.y + mz * LIGHT.z);
      const rim = Math.pow(1 - Math.min(1, Math.abs(mz)), 2);
      const fade = 1 - 0.7 * ((wLag[i0] + wLag[i1]) / 2) * fast;
      const b = (0.3 + 0.5 * lam + 0.5 * rim) * (mz > 0 ? 1 : 0.5) * eFlick[e] * fade;
      for (let k = 0; k < 2; k++) {
        const i = k ? i1 : i0,
          o = (e * 2 + k) * 3;
        wPos[o] = vP[i * 3];
        wPos[o + 1] = vP[i * 3 + 1];
        wPos[o + 2] = vP[i * 3 + 2];
        wCol[o] = base.r * b;
        wCol[o + 1] = base.g * b;
        wCol[o + 2] = base.b * b;
      }
    }
    wGeo.attributes.position.needsUpdate = true;
    wGeo.attributes.color.needsUpdate = true;

    for (let i = 0; i < hairs; i++) {
      const wx = hDir[i * 3],
        wy = hDir[i * 3 + 1],
        wz = hDir[i * 3 + 2];
      const flick = 0.5 + 0.5 * Math.sin(t * hSp[i] + hPh[i]);
      const len = hLen[i] * (0.35 + 0.65 * flick) * (0.8 + 0.8 * fast) * R;
      const behind = 0.5 - 0.5 * (wx * hx + wy * hy);
      const bend = fast * len * 1.3 * (0.4 + behind); // 速いほど後ろへなびく
      const x0 = wx * R * 0.96,
        y0 = wy * R * 0.96,
        z0 = wz * R * 0.96;
      const mx = x0 + wx * len * 0.5 - hx * bend * 0.3,
        my = y0 + wy * len * 0.5 - hy * bend * 0.3;
      const tx = x0 + wx * len - hx * bend,
        ty = y0 + wy * len - hy * bend,
        tz = z0 + wz * len;
      const o = i * 12;
      lPos.set([x0, y0, z0, mx, my, (z0 + tz) / 2, mx, my, (z0 + tz) / 2, tx, ty, tz], o);
      const vis = wz > 0 ? 1 : 0.45;
      const c0 = 0.6 * vis,
        c1 = 0.32 * vis;
      lCol.set(
        [
          base.r * c0, base.g * c0, base.b * c0,
          base.r * c1, base.g * c1, base.b * c1,
          base.r * c1, base.g * c1, base.b * c1,
          0, 0, 0,
        ],
        o
      );
    }
    lGeo.attributes.position.needsUpdate = true;
    lGeo.attributes.color.needsUpdate = true;
  }

  function dispose() {
    pGeo.dispose();
    pMat.dispose();
    lGeo.dispose();
    lines.material.dispose();
    wGeo.dispose();
    wire.material.dispose();
  }

  return { group, points, lines, wire, update, dispose };
}

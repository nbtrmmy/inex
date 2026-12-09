
import * as THREE from 'three';

export function createExperience() {

    // ---------- Scene ----------
    const WORLD_H = 10;                       // ワールドの高さ(横幅は画面比率で決まる)
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    document.body.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b1020);
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);
    let worldW = WORLD_H;

    function resize() {
      const w = innerWidth, h = innerHeight;
      renderer.setSize(w, h);
      worldW = WORLD_H * (w / h);
      camera.left = -worldW / 2; camera.right = worldW / 2;
      camera.top = WORLD_H / 2;  camera.bottom = -WORLD_H / 2;
      camera.updateProjectionMatrix();
    }
    addEventListener('resize', resize);
    resize();

    // 入力は 0..1 の座標。ワールド座標に変換する
    const toWorld = (x, y) => new THREE.Vector3((x - 0.5) * worldW, (0.5 - y) * WORLD_H, 0);
    const color = (h, s = 0.75, l = 0.62) => new THREE.Color().setHSL(((h % 1) + 1) % 1, s, l);

    // ---------- Voice: 中央の図形(音量で大きさと色が変わる) ----------
    const blob = new THREE.Mesh(
      new THREE.IcosahedronGeometry(1, 2),
      new THREE.MeshBasicMaterial({ color: color(0.55), wireframe: true, transparent: true, opacity: 0.55 })
    );
    blob.position.z = -1;
    scene.add(blob);
    let voiceTarget = 0, voiceLevel = 0;

    // ---------- Drawing: 軌跡 + 花 ----------
    const MAX_POINTS = 2000, MAX_FLOWERS = 250, FLOWER_SPACING = 0.7;
    const strokes = [];
    const flowers = [];
    const active = new Map();
    const voices = new Map();

    const petalGeo = new THREE.CircleGeometry(0.5, 20);
    const centerGeo = new THREE.CircleGeometry(0.16, 16);
    const centerMat = new THREE.MeshBasicMaterial({ color: 0xffe9a8 });

    function newStroke(p, sourceId) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_POINTS * 3), 3));
      geo.setDrawRange(0, 0);
      const hue = Math.random();
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: color(hue, 0.8, 0.7) }));
      line.frustumCulled = false;
      scene.add(line);
      const s = { sourceId, line, count: 0, hue, last: p.clone() };
      strokes.push(s);
      if (strokes.length > 160) {
        const old = strokes.shift();
        if (active.get(old.sourceId) === old) active.delete(old.sourceId);
        scene.remove(old.line); old.line.geometry.dispose(); old.line.material.dispose();
      }
      addPoint(s, p);
      return s;
    }
    function addPoint(s, p) {
      if (s.count >= MAX_POINTS) return;
      s.line.geometry.attributes.position.setXYZ(s.count++, p.x, p.y, 0);
      s.line.geometry.attributes.position.needsUpdate = true;
      s.line.geometry.setDrawRange(0, s.count);
    }
    function spawnFlower(p, hue, sourceId) {
      const g = new THREE.Group();
      const petals = 5 + Math.floor(Math.random() * 3);
      const mat = new THREE.MeshBasicMaterial({ color: color(hue + (Math.random() - 0.5) * 0.12, 0.85, 0.66), transparent: true, opacity: 0.9 });
      for (let i = 0; i < petals; i++) {
        const petal = new THREE.Mesh(petalGeo, mat);
        const a = (i / petals) * Math.PI * 2;
        petal.scale.set(0.5, 1, 1);                       // 縦長のだ円=花びら
        petal.position.set(Math.cos(a) * 0.38, Math.sin(a) * 0.38, 0);
        petal.rotation.z = a - Math.PI / 2;
        g.add(petal);
      }
      g.add(new THREE.Mesh(centerGeo, centerMat));
      g.position.copy(p);
      g.rotation.z = Math.random() * Math.PI * 2;
      const size = 0.55 + Math.random() * 0.6;
      g.scale.setScalar(0.001);
      g.userData = { sourceId, born: performance.now(), size, spin: (Math.random() - 0.5) * 0.4, mat };
      scene.add(g);
      flowers.push(g);
      if (flowers.length > MAX_FLOWERS) {
        const old = flowers.shift();
        scene.remove(old);
        old.userData.mat.dispose();
      }
    }
    function clearDrawing(sourceId) {
      for (let i = strokes.length - 1; i >= 0; i--) {
        const s = strokes[i];
        if (s.sourceId !== sourceId) continue;
        scene.remove(s.line); s.line.geometry.dispose(); s.line.material.dispose();
        strokes.splice(i, 1);
      }
      active.delete(sourceId);
      for (let i = flowers.length - 1; i >= 0; i--) {
        const f = flowers[i];
        if (f.userData.sourceId !== sourceId) continue;
        scene.remove(f); f.userData.mat.dispose(); flowers.splice(i, 1);
      }
    }

    // ---------- Shake: 広がるリング + 画面の揺れ ----------
    const rings = [];
    let shakeEnergy = 0;
    function pulse(strength) {
      const mat = new THREE.MeshBasicMaterial({ color: color(Math.random(), 0.8, 0.65), transparent: true, opacity: 0.8, side: THREE.DoubleSide });
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.95, 1, 64), mat);
      ring.position.z = -0.5;
      ring.userData = { born: performance.now(), max: 3 + strength * 12, life: 900 + strength * 700 };
      ring.scale.setScalar(0.01);
      scene.add(ring);
      rings.push(ring);
      shakeEnergy = Math.max(shakeEnergy, strength);
    }

    // ---------- Sound (Tone.js) ----------
    // ブラウザは操作があるまで音を出せないので、最初のクリックで開始する
    const PENTATONIC = ['C4', 'D4', 'E4', 'G4', 'A4', 'C5', 'D5', 'E5', 'G5', 'A5'];
    let audio = null;       // 開始前は null。null の間は音を鳴らさない

    async function startAudio() {
      if (audio) return;
      await Tone.start();
      const limiter = new Tone.Limiter(-3).toDestination();
      // 描く: 花が咲くたびにやさしい音。x 位置で音程が決まる(ペンタトニックなので重なっても濁らない)
      const pluck = new Tone.PolySynth(Tone.Synth, {
        oscillator: { type: 'triangle' },
        envelope: { attack: 0.005, decay: 0.3, sustain: 0, release: 0.6 }
      }).connect(new Tone.Reverb({ decay: 2.5, wet: 0.35 }).connect(limiter));
      pluck.maxPolyphony = 8;
      pluck.volume.value = -10;
      // 振る: 低い「ブーン」。振りの強さに音量とフィルターを連動させる
      const filter = new Tone.Filter(200, 'lowpass').connect(limiter);
      const drone = new Tone.Gain(0).connect(filter);
      const osc = new Tone.Oscillator('A1', 'sawtooth').connect(drone);
      osc.start();
      audio = { pluck, drone, filter };

    }


    function playFlower(x) {
      if (!audio) return;
      const note = PENTATONIC[Math.min(PENTATONIC.length - 1, Math.floor(x * PENTATONIC.length))];
      audio.pluck.triggerAttackRelease(note, '8n', undefined, 0.5 + Math.random() * 0.3);
    }

    function receive(event, d = {}) {
      const sourceId = d.sourceId || 'local';
      if (event === 'voice') { voices.set(sourceId, d.volume); return; }
      if (event === 'shake') { if (d.strength > 0) pulse(d.strength); return; }
      if (event === 'source-left') { active.delete(sourceId); voices.delete(sourceId); return; }
      if (event === 'draw-clear') { clearDrawing(sourceId); return; }
      if (event !== 'draw') return;
      const p = toWorld(d.x, d.y);
      let current = active.get(sourceId);
      if (d.type === 'start') {
        current = newStroke(p, sourceId); active.set(sourceId, current);
        spawnFlower(p, current.hue, sourceId); playFlower(d.x); return;
      }
      if (!current) return;
      addPoint(current, p);
      if (current.last.distanceTo(p) >= FLOWER_SPACING) {
        spawnFlower(p, current.hue, sourceId); playFlower(d.x); current.last.copy(p);
      }
      if (d.type === 'end') active.delete(sourceId);
    }

    // ---------- Loop ----------
    const clock = new THREE.Clock();
    renderer.setAnimationLoop(() => {
      const dt = clock.getDelta(), t = clock.elapsedTime, now = performance.now();

      voiceTarget = 0;
      for (const [id, volume] of voices) {
        voiceTarget += volume;
        const next = volume * Math.pow(0.15, dt);
        if (next < 0.001) voices.delete(id); else voices.set(id, next);
      }
      voiceTarget = Math.min(1, voiceTarget);
      voiceLevel += (voiceTarget - voiceLevel) * Math.min(1, dt * 10);
      voiceTarget *= Math.pow(0.15, dt);                    // 入力が止まったら自然に静まる
      blob.scale.setScalar(0.8 + voiceLevel * 4.5);
      blob.rotation.x = t * 0.3; blob.rotation.y = t * 0.45;
      blob.material.color.copy(color(0.55 + voiceLevel * 0.35));

      for (let i = flowers.length - 1; i >= 0; i--) {
        const g = flowers[i], u = g.userData;
        const k = Math.min(1, (now - u.born) / 600);
        g.scale.setScalar(u.size * (1 - Math.pow(1 - k, 3)));  // ease-out で咲く
        g.rotation.z += u.spin * dt;
      }

      for (let i = rings.length - 1; i >= 0; i--) {
        const r = rings[i], u = r.userData, k = (now - u.born) / u.life;
        if (k >= 1) { scene.remove(r); r.geometry.dispose(); r.material.dispose(); rings.splice(i, 1); continue; }
        r.scale.setScalar(0.01 + u.max * (1 - Math.pow(1 - k, 2)));
        r.material.opacity = 0.8 * (1 - k);
      }

      if (audio) {                                          // 振りの強さ → ブーンの音量と明るさ
        audio.drone.gain.rampTo(Math.min(0.5, shakeEnergy * 0.6), 0.05);
        audio.filter.frequency.rampTo(200 + shakeEnergy * 1500, 0.05);
      }

      shakeEnergy *= Math.pow(0.02, dt);
      camera.position.x = (Math.random() - 0.5) * shakeEnergy * 0.5;
      camera.position.y = (Math.random() - 0.5) * shakeEnergy * 0.5;

      renderer.render(scene, camera);
    });
  
return { canvas: renderer.domElement, receive, startAudio };
}

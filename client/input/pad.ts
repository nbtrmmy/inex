// スマホの画面。表現はスクリーンにだけ出すので、手元は「楽器」として最小限の反応だけ返す。
//   - 画面全体がうっすら自分の色(スクリーン上の自分の筆先と同じ色)
//   - 触れた場所に小さな波紋
//   - 声で色の光がふくらみ、振ると一瞬光る
export function createPad() {
  const canvas = document.createElement('canvas');
  document.body.prepend(canvas);
  const g = canvas.getContext('2d')!;
  let w = 0, h = 0, dpr = 1;
  function resize() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    w = innerWidth; h = innerHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
  }
  addEventListener('resize', resize);
  resize();

  let rgb = '184,255,31';                     // 色が割り当てられるまではライム
  let voice = 0, flash = 0;
  const ripples: { x: number; y: number; born: number; big: boolean }[] = [];

  function setColor(hue: number) {
    // HSL(hue, 90%, 60%) → RGB
    const s = 0.9, l = 0.6, a = s * Math.min(l, 1 - l);
    const f = (n: number) => { const k = (n + hue * 12) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
    rgb = `${f(0)},${f(8)},${f(4)}`;
    return `rgb(${rgb})`;
  }

  // 触れた場所の波紋(start = 触れはじめ)
  function touch(x: number, y: number, start: boolean) {
    ripples.push({ x: x * w, y: y * h, born: performance.now(), big: start });
    if (ripples.length > 80) ripples.shift();
  }

  let last = performance.now();
  function frame(now: number) {
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    voice *= Math.pow(0.15, dt); flash *= Math.pow(0.02, dt);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#151515'; g.fillRect(0, 0, w, h);
    // 自分の色の光(声でふくらむ)
    const glow = g.createRadialGradient(w / 2, h * 0.55, 0, w / 2, h * 0.55, Math.max(w, h) * (0.55 + voice * 0.6));
    glow.addColorStop(0, `rgba(${rgb},${0.22 + voice * 0.4})`);
    glow.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = glow; g.fillRect(0, 0, w, h);
    if (flash > 0.01) { g.fillStyle = `rgba(${rgb},${flash * 0.45})`; g.fillRect(0, 0, w, h); }
    // 波紋
    for (let i = ripples.length - 1; i >= 0; i--) {
      const r = ripples[i], k = (now - r.born) / (r.big ? 700 : 450);
      if (k >= 1) { ripples.splice(i, 1); continue; }
      g.strokeStyle = `rgba(${rgb},${(1 - k) * 0.8})`;
      g.lineWidth = r.big ? 2 : 1.2;
      g.beginPath(); g.arc(r.x, r.y, (r.big ? 10 + k * 60 : 4 + k * 22), 0, Math.PI * 2); g.stroke();
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  return {
    canvas,
    setColor,
    touch,
    voice: (volume: number) => { voice = Math.max(voice, volume); },
    shake: (strength: number) => { flash = Math.max(flash, strength); },
    clear: () => { flash = 0.6; },
  };
}

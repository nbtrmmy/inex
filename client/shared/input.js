import { createPad } from './pad.js';
import { analyzeVoice, isDue, isOnset, newestLoudness } from './voice-analysis.js';

// スマホはコントローラー。表現はスクリーンにだけ出し、手元には最小限の反応(波紋・自分の色・振動)だけ返す。
const pad = createPad();
const socket = io();
const status = document.getElementById('status');
const notes = new Set();
let started = false, full = false;
function updateStatus() {
  if (full) { status.textContent = 'いまは満員です。少し待ってから再読み込みしてください'; return; }
  status.textContent = [socket.connected ? 'スクリーンを見ながら描いてみよう' : '再接続中…', ...notes].join(' · ');
}
// 同時参加の上限に達しているとき、サーバーが接続を断る(自動では再接続しない)
socket.on('full', () => { full = true; updateStatus(); });
socket.on('connect', updateStatus);
socket.on('disconnect', updateStatus);
// サーバーが割り当てた自分の色。スクリーン上の自分の筆先も同じ色で光る
socket.on('assigned', ({ hue }) => {
  const color = pad.setColor(hue);
  document.documentElement.style.setProperty('--me', color);
});

// Local feedback never waits for the network and never receives other participants' input.
function send(event, data = {}) {
  pad.receive(event, data);
  if (socket.connected) socket.emit(event, data);
}

let stream, audioContext, micFrame;
async function startMicrophone() {
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('unavailable');
    // Request and resume in the initial user gesture, before awaiting permission.
    audioContext = new AudioContext();
    const resume = audioContext.resume();
    const permission = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const results = await Promise.allSettled([permission, resume]);
    if (results[0].status === 'fulfilled') stream = results[0].value;
    if (results.some(result => result.status === 'rejected')) throw new Error('microphone');
    const source = audioContext.createMediaStreamSource(stream);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const spectrum = new Float32Array(analyser.frequencyBinCount);
    let last = -Infinity, pitch = 0.5, silent = true;
    function tick(now) {
      const elapsed = now - last;
      if (silent || isDue(elapsed)) analyser.getFloatTimeDomainData(samples);
      const loud = silent ? newestLoudness(samples) : 0;
      const onset = isOnset(silent, elapsed, loud);
      if (onset || isDue(elapsed)) {
        last = now;
        analyser.getFloatFrequencyData(spectrum);
        const voice = analyzeVoice(samples, spectrum, audioContext.sampleRate, pitch);
        pitch = voice.pitch;
        if (onset) voice.volume = Math.max(voice.volume, Math.round(loud * 100) / 100); // 出だしは、長い区間ではまだ小さく測られる
        // 静かな間は送らない(静かになった最初の1回だけ送る)
        if (voice.volume > 0.02) { silent = false; send('voice', voice); }
        else if (!silent) { silent = true; send('voice', { volume: 0 }); }
      }
      micFrame = requestAnimationFrame(tick);
    }
    micFrame = requestAnimationFrame(tick);
    stream.getAudioTracks()[0].addEventListener('ended', () => {
      cancelAnimationFrame(micFrame);
      send('voice', { volume: 0 });
      notes.add('マイクが停止しました。再読み込みで再開'); updateStatus();
    });
  } catch {
    stream?.getTracks().forEach(track => track.stop());
    await audioContext?.close().catch(() => {});
    notes.add('マイクを使うにはブラウザで許可して再読み込み');
  }
  updateStatus();
}
async function startMotion() {
  try {
    if (typeof DeviceMotionEvent === 'undefined') {
      notes.add('この端末は振る操作に非対応'); return;
    }
    if (typeof DeviceMotionEvent.requestPermission === 'function') {
      const permission = await DeviceMotionEvent.requestPermission();
      if (permission !== 'granted') throw new Error('denied');
    }
    let last = -Infinity;
    window.addEventListener('devicemotion', event => {
      if (document.hidden) return;
      const a = event.accelerationIncludingGravity;
      if (!a || ![a.x, a.y, a.z].every(Number.isFinite)) return;
      const now = performance.now();
      if (now - last < 100) return;
      last = now;
      const strength = Math.min(1, Math.max(0, (Math.abs(Math.hypot(a.x, a.y, a.z) - 9.81) - 1) / 15));
      if (strength > 0) send('shake', { strength });
    });
  } catch {
    notes.add('振る操作を使うには動きへのアクセスを許可して再読み込み');
  } finally { updateStatus(); }
}
document.getElementById('start').addEventListener('click', () => {
  if (started) return;
  started = true;
  document.getElementById('welcome').classList.add('hidden');
  // Start all three from the same tap; no mode selection is needed afterward.
  if (window.isSecureContext) {
    startMotion();
    startMicrophone();
  } else {
    notes.add('マイク・振る操作にはHTTPS接続が必要です');
  }
  updateStatus();
});

const canvas = pad.canvas;
let pointerId = null, lastDraw = -Infinity, lastPoint = null;
const point = event => {
  const rect = canvas.getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
  };
};
// 指を離した通知が届かなかったとき(システムの操作や、画面の端のスワイプなど)に、押しっぱなしのまま固まらないよう片づける
function release() {
  if (pointerId === null) return;
  send('draw', { type: 'end', ...(lastPoint ?? { x: 0.5, y: 0.5 }) });
  pointerId = null;
}
canvas.addEventListener('pointerdown', event => {
  if (!started || (event.pointerType === 'mouse' && event.button !== 0)) return;
  if (pointerId !== null) {
    // まだ押している指が本当にある間は、2 本目は無視する。キャプチャを失っていたら、古い描きとして片づけて、新しく始める
    let held = false;
    try { held = canvas.hasPointerCapture(pointerId); } catch { /* 無効なポインタ */ }
    if (held) return;
    release();
  }
  try { canvas.setPointerCapture(event.pointerId); } catch { /* 取れなくても、描くことはできる */ }
  pointerId = event.pointerId;
  lastPoint = point(event); lastDraw = performance.now();
  if (typeof navigator !== 'undefined') navigator.vibrate?.(8);   // Android のみ(iOS Safari は非対応)
  send('draw', { type: 'start', ...lastPoint });
});
canvas.addEventListener('pointermove', event => {
  if (event.pointerId !== pointerId) return;
  lastPoint = point(event);
  const now = performance.now();
  if (now - lastDraw < 16) return;
  lastDraw = now;
  send('draw', { type: 'move', ...lastPoint });
});
function end(event) {
  if (event.pointerId !== pointerId) return;
  send('draw', { type: 'end', ...(event.type === 'pointerup' ? point(event) : lastPoint) });
  pointerId = null;
}
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(event, end);
for (const event of ['pointerup', 'pointercancel']) window.addEventListener(event, end);
window.addEventListener('blur', release);
document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });
document.getElementById('clear').addEventListener('click', () => {
  if (pointerId !== null && canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
  pointerId = null;
  send('draw-clear');
});
window.addEventListener('pagehide', () => {
  cancelAnimationFrame(micFrame);
  stream?.getTracks().forEach(track => track.stop());
  audioContext?.close().catch(() => {});
  socket.disconnect();
});
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

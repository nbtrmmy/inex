import { createPad } from './pad.js';
import { createVoiceGate } from './voice-analysis.js';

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
    // autoGainControl: 小さな雑音を持ち上げ、声の大小の差をつぶしてしまうので、使わない(非対応の端末では無視される)
    // echoCancellation / noiseSuppression: 端末の中で音をためて処理するので、その分遅れ、声の出だしも削られる。スマホからは音を出さず、まわりの騒音は voice-analysis.js で見分けるので、使わない
    // 比べるとき: /input?mic=1&clean=1 で、端末の処理を入れる
    const clean = new URLSearchParams(location.search).get('clean') === '1';
    const permission = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: clean, noiseSuppression: clean, autoGainControl: false } });
    const results = await Promise.allSettled([permission, resume]);
    if (results[0].status === 'fulfilled') stream = results[0].value;
    if (results.some(result => result.status === 'rejected')) throw new Error('microphone');
    const source = audioContext.createMediaStreamSource(stream);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const spectrum = new Float32Array(analyser.frequencyBinCount);
    const gate = createVoiceGate();
    const readSamples = () => { analyser.getFloatTimeDomainData(samples); return samples; };
    const readSpectrum = () => { analyser.getFloatFrequencyData(spectrum); return spectrum; };
    // 確認用(/input?mic=1): マイクの音が、どう判定されているかを出す。しきい値を実機に合わせるため
    const meter = new URLSearchParams(location.search).get('mic') === '1' ? showMeter(stream) : null;
    function tick(now) {
      const voice = gate.step(now, readSamples, readSpectrum, audioContext.sampleRate); // 声でない間は、何も返らない
      if (voice) send('voice', voice);
      meter?.(gate.state, now);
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
function showMeter(stream) {
  const box = document.createElement('pre');
  box.style.cssText = 'position:fixed;left:12px;top:50%;margin:0;color:#fff;font:14px/1.6 monospace;pointer-events:none;z-index:10';
  document.body.appendChild(box);
  const set = stream.getAudioTracks()[0].getSettings?.() ?? {}, say = v => (v === undefined ? '不明' : v ? 'オン' : 'オフ');
  let last = -Infinity, peak = -100, was = false;
  return ({ open, db, noise, clarity, took }, now) => {
    peak = Math.max(peak, db);
    if (now - last < 200 && open === was) return; // 数字は読めるようにゆっくり、声の始まりと終わりはすぐ書き換える
    was = open;
    last = now;
    box.textContent = `${open ? '● 声' : '○ 静か'}\n音量   ${peak.toFixed(0)} dB\n騒音   ${noise.toFixed(0)} dB\n声らしさ ${clarity.toFixed(2)}\n判定まで ${took ?? '-'} ms\n自動音量 ${say(set.autoGainControl)} / エコー除去 ${say(set.echoCancellation)} / 雑音除去 ${say(set.noiseSuppression)}`;
    peak = -100;
  };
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

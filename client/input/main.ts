import { io, type Socket } from 'socket.io-client';
import { DIRECT, isHue, isId, type Draw, type PhoneToServer, type ServerToClient, type Shake, type Voice } from '../../shared/protocol.ts';
import { createEar } from './ear.ts';
import { createSwing, type Hand } from './motion.ts';
import { createOutbox } from './outbox.ts';
import { createPad } from './pad.ts';
import { createVoiceGate, type GateState } from './voice-analysis.ts';

// スマホはコントローラー。表現はスクリーンにだけ出し、手元には測ったままの信号を、白黒の線で映す(pad.ts)。
const pad = createPad();
const element = (id: string) => document.getElementById(id)!;
// 自分の番号と色を、このタブが開いている間は覚えておく。電波が切れても、サーバーが再起動しても、同じ人・同じ色のまま戻れる
const saved = JSON.parse(sessionStorage.getItem('me') ?? '{}');
const me: { id: string; hue?: number } = { id: isId(saved.id) ? saved.id : makeId(), hue: isHue(saved.hue) ? saved.hue : undefined };
function makeId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
}
const socket: Socket<ServerToClient, PhoneToServer> = io({ ...DIRECT, auth: (give) => give(me) });
const status = element('status');
const notes = new Set<string>();
let started = false, full = false;
// ふだんは何も書かない。困ったときだけ、理由を出す
function updateStatus() {
  pad.connected(socket.connected && !full);
  if (full) status.textContent = 'Full';
  else status.textContent = [...(socket.connected ? [] : ['Connecting']), ...notes].join(' · ');
}
// ?net=1: スマホ → サーバー → スマホの往復の時間を、上に出す(Wi-Fi とテザリングを比べる用)
if (new URLSearchParams(location.search).has('net')) {
  const times: number[] = [];
  setInterval(() => {
    const sent = performance.now();
    if (socket.connected) socket.emit('echo', () => {
      times.push(performance.now() - sent);
      if (times.length > 25) times.shift();
      const sorted = times.toSorted((a, b) => a - b);
      notes.clear();
      notes.add(`${Math.round(sorted[sorted.length >> 1])} ms (max ${Math.round(sorted.at(-1)!)}) ${socket.io.engine.transport.name}`);
      updateStatus();
    });
  }, 200);
}
setTimeout(updateStatus, 1000); // すぐにつながれば、「Connecting」は出ない
// 同時参加の上限に達しているとき、サーバーが接続を断る(自動では再接続しない)
socket.on('full', () => { full = true; element('start').classList.add('hidden'); updateStatus(); });
socket.on('disconnect', updateStatus);
// サーバーが割り当てた自分の色。スクリーン上の自分の筆先も同じ色で光る
socket.on('assigned', ({ hue }) => {
  me.hue = hue;
  pad.color(hue);
  sessionStorage.setItem('me', JSON.stringify(me));
  updateStatus();
});

// 手元の反応は、通信を待たない。ほかの人の入力は受け取らない
const outbox = createOutbox((input) => socket.connected && !!socket.emit('input', input));
const round = (n: number) => Math.round(n * 1e4) / 1e4;
let talking = false;
// 声が入ってくる側(1 = 左, -1 = 右)。手元の線も、スクリーンの波も、同じ側から入る。声がしばらく途切れるたびに、反対側へ移る
const NEXT_VOICE = 1500; // これより長く途切れたら、次は反対側から(ms)。前の声が流れきって、手元の線がまっすぐに戻ってから(pad.ts の TRAVEL より長く)
let side: 1 | -1 = Math.random() < 0.5 ? 1 : -1, stopped = Infinity;
let heard: Voice | null = null; // いま送っている声
function sendVoice(voice: Voice) {
  if (voice.volume > 0) voice.side = side;
  const before = heard?.volume ?? 0, leap = Math.max(voice.volume, before) > 1.5 * Math.min(voice.volume, before);
  outbox.add({ voice }, talking !== voice.volume > 0 || leap); // 声の始まりと終わり、急な強弱は、すぐ送る
  if (talking && !voice.volume) stopped = performance.now();
  talking = voice.volume > 0;
  heard = talking ? voice : null;
}
function sendShake(shake: Shake) {
  outbox.add({ shake: Object.fromEntries(Object.entries(shake).map(([key, n]) => [key, Array.isArray(n) ? n.map(round) : round(n)])) as unknown as Shake });
}
function sendDraw(draw: Exclude<Draw, { type: 'clear' }>) {
  if (draw.type === 'end') pad.release();
  else pad.touch(draw.x, draw.y);
  outbox.add({ draw: [{ ...draw, x: round(draw.x), y: round(draw.y), ratio: round(Math.min(10, Math.max(0.1, canvas.clientWidth / Math.max(1, canvas.clientHeight)))) }] }, draw.type !== 'move');
}

let stream: MediaStream | undefined, audioContext: AudioContext | undefined, micFrame = 0;
async function startMicrophone() {
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('unavailable');
    // Request and resume in the initial user gesture, before awaiting permission.
    const context = (audioContext = new AudioContext());
    const resume = context.resume();
    // autoGainControl: 小さな雑音を持ち上げ、声の大小の差をつぶしてしまうので、使わない(非対応の端末では無視される)
    // echoCancellation / noiseSuppression: 端末の中で音をためて処理するので、その分遅れ、声の出だしも削られる。スマホからは音を出さず、まわりの騒音は voice-analysis.ts で見分けるので、使わない
    // 比べるとき: /input?mic=1&clean=1 で、端末の処理を入れる
    const clean = new URLSearchParams(location.search).get('clean') === '1';
    const permission = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: clean, noiseSuppression: clean, autoGainControl: false } });
    const results = await Promise.allSettled([permission, resume]);
    if (results[0].status === 'fulfilled') stream = results[0].value;
    if (results.some(result => result.status === 'rejected')) throw new Error('microphone');
    const mic = stream!;
    const source = context.createMediaStreamSource(mic);
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.35; // 既定(0.8)では、前の音が残って、母音の変わり目が遅れる
    source.connect(analyser);
    // 子音は短いので、短い区間を、ならさずに見る
    const quick = context.createAnalyser();
    quick.fftSize = 512;
    quick.smoothingTimeConstant = 0;
    source.connect(quick);
    const quickSpectrum = new Float32Array(quick.frequencyBinCount), ear = createEar();
    const samples = new Float32Array(analyser.fftSize);
    const spectrum = new Float32Array(analyser.frequencyBinCount);
    const gate = createVoiceGate();
    const readSamples = () => { analyser.getFloatTimeDomainData(samples); return samples; };
    const readSpectrum = () => { analyser.getFloatFrequencyData(spectrum); return spectrum; };
    // 確認用(/input?mic=1): マイクの音が、どう判定されているかを出す。しきい値を実機に合わせるため
    const meter = new URLSearchParams(location.search).get('mic') === '1' ? showMeter(mic) : null;
    function tick(now: number) {
      const voice = gate.step(now, readSamples, readSpectrum, context.sampleRate); // 声でない間は、何も返らない
      quick.getFloatFrequencyData(quickSpectrum);
      ear.step(now, quickSpectrum, context.sampleRate, gate.state.noise, gate.state.open);
      if (voice) sendVoice(voice.volume > 0 ? { ...voice, sound: ear.take() } : voice);
      if (!talking && performance.now() - stopped > NEXT_VOICE) { side = side === 1 ? -1 : 1; stopped = Infinity; }
      pad.wave(readSamples(), heard && { ...heard, sound: ear.now() }, side);
      meter?.(gate.state, now);
      micFrame = requestAnimationFrame(tick);
    }
    micFrame = requestAnimationFrame(tick);
    mic.getAudioTracks()[0].addEventListener('ended', () => {
      cancelAnimationFrame(micFrame);
      sendVoice({ volume: 0 });
      pad.wave(null, null, side);
      notes.add('Mic off'); updateStatus();
    });
  } catch {
    stream?.getTracks().forEach(track => track.stop());
    await audioContext?.close().catch(() => {});
    notes.add('Mic off');
  }
  updateStatus();
}
function showMeter(stream: MediaStream) {
  const box = document.createElement('pre');
  box.style.cssText = 'position:fixed;left:12px;top:50%;margin:0;color:#fff;font:14px/1.6 monospace;pointer-events:none;z-index:10';
  document.body.appendChild(box);
  const set = stream.getAudioTracks()[0].getSettings?.() ?? {}, say = (v: unknown) => (v === undefined ? '不明' : v ? 'オン' : 'オフ');
  let last = -Infinity, peak = -100, was = false;
  return ({ open, db, noise, clarity, took }: GateState, now: number) => {
    peak = Math.max(peak, db);
    if (now - last < 200 && open === was) return; // 数字は読めるようにゆっくり、声の始まりと終わりはすぐ書き換える
    was = open;
    last = now;
    box.textContent = `${open ? '● 声' : '○ 静か'}\n音量   ${peak.toFixed(0)} dB\n騒音   ${noise.toFixed(0)} dB\n声らしさ ${clarity.toFixed(2)}\n判定まで ${took ?? '-'} ms\n自動音量 ${say(set.autoGainControl)} / エコー除去 ${say(set.echoCancellation)} / 雑音除去 ${say(set.noiseSuppression)}`;
    peak = -100;
  };
}
function showSwing(swing: ReturnType<typeof createSwing>) {
  const box = document.createElement('pre');
  box.style.cssText = 'position:fixed;left:12px;top:20%;margin:0;color:#fff;font:14px/1.6 monospace;pointer-events:none;z-index:10';
  document.body.appendChild(box);
  let best: Shake = { strength: 0, x: 0, y: 0, z: 0 }, at = 0, drawn = 0;
  // 少し前までの、いちばん強かった振りを、読めるように残す
  return (hand: Hand, now: number) => {
    const size = (h: Shake) => Math.max(h.strength, Math.hypot(h.rollSpeed ?? 0, h.pitchSpeed ?? 0, h.twistSpeed ?? 0));
    if (size(hand) >= size(best) || now - at >= 800) { best = hand; at = now; }
    if (now - drawn < 60) return; // 角度は、いまの値
    drawn = now;
    const say = (n: number, plus: string, minus: string) => `${n >= 0 ? plus : minus} ${Math.abs(n).toFixed(2)}`;
    box.textContent = `振り   ${best.strength.toFixed(2)}\n${say(best.x, '右', '左')}\n${say(best.y, '上', '下')}\n${say(best.z, '手前', '奥')}\n傾き   ${say(hand.roll, '右', '左')}\n前後   ${say(hand.pitch, '奥', '手前')}\n山の場所 ${say(hand.away, '奥', '手前')}\nひねり ${say(hand.twist, '右', '左')}\n回す速さ ${Math.hypot(best.rollSpeed ?? 0, best.pitchSpeed ?? 0, best.twistSpeed ?? 0).toFixed(2)}\n符号 ${swing.sign() < 0 ? '逆(iPhone)' : '規格どおり'}`;
  };
}
async function startMotion() {
  try {
    if (typeof DeviceMotionEvent === 'undefined') {
      notes.add('Motion off'); return;
    }
    const { requestPermission } = DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> }; // iPhone だけにある
    if (requestPermission) {
      const permission = await requestPermission.call(DeviceMotionEvent);
      if (permission !== 'granted') throw new Error('denied');
    }
    const SEND_MS = 32; // 送る間隔
    const swing = createSwing();
    // 確認用(/input?move=1): 手の動きが、どの向きと読まれているかを出す
    const meter = new URLSearchParams(location.search).get('move') === '1' ? showSwing(swing) : null;
    let last = -Infinity, before: number | null = null, moving = false;
    const stop = () => {
      if (!moving) return;
      moving = false;
      sendShake({ strength: 0, x: 0, y: 0, z: 0 });
    };
    document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
    window.addEventListener('devicemotion', event => {
      const now = performance.now(), dt = before === null ? 0 : (now - before) / 1000;
      before = now;
      if (document.hidden) return;
      const hand = swing.step(event.acceleration, event.accelerationIncludingGravity, dt, event.rotationRate);
      if (!hand) return;
      meter?.(hand, now);
      pad.move(hand);
      // 振っていないときは送らない。手を止めても、スクリーンに光が残っている間は、角度を送り続ける
      if (!hand.awake) { stop(); return; }
      // 振り始めはすぐ送り、続いている間は、間隔ごとに、いまの向き・強さ・角度を送る
      if (now - last < SEND_MS) return;
      last = now;
      moving = true;
      const { awake, pose, ...data } = hand;
      sendShake(data);
    });
  } catch {
    notes.add('Motion off');
  } finally { updateStatus(); }
}
// 声や振りだけのときは画面に触れないので、放っておくとスマホが眠ってしまう。使っている間は起こしておく(非対応の端末では何もしない)
async function stayAwake() {
  try { await navigator.wakeLock?.request('screen'); } catch { /* 省電力モードなどで断られても、使うことはできる */ }
}
document.addEventListener('visibilitychange', () => { if (started && !document.hidden) stayAwake(); }); // 画面を離れると解かれるので、戻ったら頼み直す
element('start').addEventListener('click', () => {
  if (started) return;
  started = true;
  stayAwake();
  element('start').classList.add('hidden');
  // Start all three from the same tap; no mode selection is needed afterward.
  if (window.isSecureContext) {
    startMotion();
    startMicrophone();
  } else {
    notes.add('HTTPS required');
  }
  updateStatus();
});

const canvas = pad.canvas;
let pointerId: number | null = null, lastDraw = -Infinity, lastPoint = { x: 0.5, y: 0.5 };
const point = (event: PointerEvent) => {
  const rect = canvas.getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
  };
};
// 指を離した通知が届かなかったとき(システムの操作や、画面の端のスワイプなど)に、押しっぱなしのまま固まらないよう片づける
function release() {
  if (pointerId === null) return;
  sendDraw({ type: 'end', ...lastPoint });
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
  navigator.vibrate?.(8);   // Android のみ(iOS Safari は非対応)
  sendDraw({ type: 'start', ...lastPoint });
});
canvas.addEventListener('pointermove', event => {
  if (event.pointerId !== pointerId) return;
  lastPoint = point(event);
  const now = performance.now();
  if (now - lastDraw < 16) return;
  lastDraw = now;
  sendDraw({ type: 'move', ...lastPoint });
});
function end(event: PointerEvent) {
  if (event.pointerId !== pointerId) return;
  sendDraw({ type: 'end', ...(event.type === 'pointerup' ? point(event) : lastPoint) });
  pointerId = null;
}
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) canvas.addEventListener(event, end);
for (const event of ['pointerup', 'pointercancel'] as const) window.addEventListener(event, end);
window.addEventListener('blur', release);
document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });
window.addEventListener('pagehide', () => {
  cancelAnimationFrame(micFrame);
  stream?.getTracks().forEach(track => track.stop());
  audioContext?.close().catch(() => {});
  socket.disconnect();
});
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

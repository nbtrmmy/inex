import { createExperience } from './experience.js';

// 振ったとき、HUD のライムブロックも一瞬ずらす
const hudBlocks = [...document.querySelectorAll('.block')];
let glitchTimer = null;
function jitterHud(strength) {
  for (const el of hudBlocks) el.style.transform = `translate(${(Math.random() - 0.5) * 40 * strength}px, ${(Math.random() - 0.5) * 20 * strength}px)`;
  clearTimeout(glitchTimer);
  glitchTimer = setTimeout(() => hudBlocks.forEach(el => el.style.transform = ''), 120);
}

const experience = createExperience({ onShake: jitterHud });

const start = document.getElementById('start');
start.addEventListener('click', async () => {
  try { await experience.startAudio(); start.classList.add('hidden'); }
  catch { start.firstElementChild.textContent = 'COULD NOT START SOUND — CLICK AGAIN'; }
});

const statusEl = document.getElementById('status');
const liveEl = document.getElementById('live');
const socket = io();
socket.on('connect', () => { statusEl.textContent = 'connected'; liveEl.classList.remove('off'); socket.emit('join-display'); });
socket.on('disconnect', () => { statusEl.textContent = 'disconnected'; liveEl.classList.add('off'); });
// スマホの参加用 QR。サーバーがトンネルの URL を決めたら届く
socket.on('join-info', ({ url, qr }) => {
  document.getElementById('joinQr').innerHTML = qr;
  document.getElementById('joinUrl').textContent = url.replace(/^https:\/\//, '');
  document.getElementById('join').classList.add('ready');
});
for (const event of ['voice', 'shake', 'draw', 'draw-clear', 'source-left']) {
  socket.on(event, data => experience.receive(event, data));
}

// ---------- HUD の数値(10fps で十分) ----------
const $ = id => document.getElementById(id);
const meters = [['draw', $('mDraw'), $('vDraw')], ['voice', $('mVoice'), $('vVoice')], ['shake', $('mShake'), $('vShake')]];
const clockEl = $('clock'), countEl = $('count');
setInterval(() => {
  const s = experience.stats();
  for (const [key, bar, value] of meters) { bar.style.width = (s[key] * 100).toFixed(0) + '%'; value.textContent = s[key].toFixed(2); }
  clockEl.textContent = new Date().toTimeString().slice(0, 8);
  countEl.textContent = 'strokes ' + String(s.strokes).padStart(3, '0');
}, 100);

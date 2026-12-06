import { createExperience } from './experience.js';
const experience = createExperience();
const status = document.getElementById('status');
const start = document.getElementById('start');
start.addEventListener('click', async () => {
  try { await experience.startAudio(); start.classList.add('hidden'); }
  catch { start.textContent = '音を開始できませんでした。もう一度タップ'; }
});
const socket = io();
socket.on('connect', () => { status.textContent = '接続成功'; socket.emit('join-display'); });
socket.on('disconnect', () => { status.textContent = '再接続中…'; });
for (const event of ['voice', 'shake', 'draw', 'draw-clear', 'source-left']) {
  socket.on(event, data => experience.receive(event, data));
}

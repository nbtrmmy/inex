import { createExperience } from './experience.js';

const experience = createExperience({});

// 音は、ブラウザの制限で最初の操作が必要。見えるボタンは置かず、どこを触っても始まる
let audioStarted = false;
async function startAudio() {
  if (audioStarted) return;
  try { await experience.startAudio(); audioStarted = true; document.getElementById('dim').classList.add('off'); removeEventListener('pointerdown', startAudio); removeEventListener('keydown', startAudio); }
  catch { /* 次の操作でもう一度試す */ }
}
addEventListener('pointerdown', startAudio);
addEventListener('keydown', startAudio);
startAudio();

const socket = io();
socket.on('connect', () => socket.emit('join-display'));
// スマホの参加用 QR(文字なし)。サーバーがトンネルの URL を決めたら届く
socket.on('join-info', ({ qr }) => {
  document.getElementById('joinQr').innerHTML = qr;
  document.getElementById('join').classList.add('ready');
});
for (const event of ['voice', 'shake', 'draw', 'draw-clear', 'source-left']) {
  socket.on(event, data => experience.receive(event, data));
}

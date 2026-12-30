import { io, type Socket } from 'socket.io-client';
import { DIRECT, type PhoneToServer, type ServerToClient } from '../../shared/protocol.ts';
import { createExperience, type Experience } from './experience.ts';
import { startHand } from './hand.ts';
import { options } from './options.ts';

declare global {
  var inex: Experience; // 確認用の道具(tools/)が使う
}

const experience = (globalThis.inex = createExperience());
const element = (id: string) => document.getElementById(id)!;

// 音は、ブラウザの制限で最初の操作が必要。見えるボタンは置かず、どこを触っても始まる
async function startAudio() {
  try {
    await experience.startAudio();
  } catch {
    return; // 次の操作でもう一度試す
  }
  element('dim').classList.add('off');
  removeEventListener('pointerdown', startAudio);
  removeEventListener('keydown', startAudio);
}
addEventListener('pointerdown', startAudio);
addEventListener('keydown', startAudio);
startAudio();
startHand(experience);
if (options.info) import('./info.ts').then(({ showInfo }) => showInfo(experience));

if (!options.demo) {
  const socket: Socket<ServerToClient, PhoneToServer> = io(DIRECT);
  socket.on('connect', () => socket.emit('join-display'));
  // スマホの参加用 QR(文字なし)。サーバーがトンネルの URL を決めたら届く
  socket.on('join-info', ({ qr }) => {
    element('joinQr').innerHTML = qr;
    element('join').classList.add('ready');
  });
  socket.on('frame', ({ people, left }) => {
    for (const { id, hue, draw, voice, shake } of people) {
      for (const d of draw ?? []) experience.hearDraw(id, hue, d);
      if (voice) experience.hearVoice(id, hue, voice);
      if (shake) experience.hearShake(id, hue, shake);
    }
    for (const id of left) experience.leave(id);
  });
}

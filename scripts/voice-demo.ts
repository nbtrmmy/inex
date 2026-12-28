// 声の表現の確認用: 擬似スマホが「歌う」。音程が上下し、声ごとに音色(倍音)が違う。
// スマホと同じ解析(voice-analysis.ts)を合成した音に通して送るので、スクリーンの反応は実際の声に近い。
//   npm run voice-demo                      … 4人・60秒
//   npm run voice-demo -- --singers 8 --seconds 30 --url http://127.0.0.1:3100
import { io, type Socket } from 'socket.io-client';
import { analyzeVoice } from '../client/input/voice-analysis.ts';
import type { PhoneToServer, ServerToClient, Voice } from '../shared/protocol.ts';
import { readArgs } from './args.ts';

const args = readArgs({ url: 'http://127.0.0.1:3000', singers: '4', seconds: '60' });
const { url } = args,
  count = Number(args.singers),
  seconds = Number(args.seconds);
const SR = 48000, N = 2048;

// 声の種類: 基本の高さ・倍音(音色)・息の混ざり具合・歌い方
const kinds = [
  { base: 110, harmonics: [1, 0.6, 0.4, 0.2], breath: 0.05, glide: 0.5 },   // 低い声
  { base: 330, harmonics: [1, 0.1], breath: 0.02, glide: 0.9 },             // 澄んだ高い声
  { base: 196, harmonics: [1, 0.8, 0.7, 0.6, 0.5], breath: 0.15, glide: 0.3 }, // ざらついた声
  { base: 0, harmonics: [], breath: 1, glide: 0 },                          // ささやき(「シー」)
];

const singers = Array.from({ length: count }, (_, i) => {
  const kind = kinds[i % kinds.length];
  const socket: Socket<ServerToClient, PhoneToServer> = io(url, { transports: ['websocket'], auth: { id: `voice-demo-${process.pid}-${i}` } });
  return { kind, socket, phase: Math.random() * 10, pitch: 0.5 };
});

function sing(singer: (typeof singers)[number], t: number): Voice {
  const { kind } = singer;
  // 2秒ほど歌って1秒休む。音程はゆっくり上下にうねる
  const cycle = (t + singer.phase) % 3;
  const loud = cycle < 2 ? Math.sin((cycle / 2) * Math.PI) ** 0.5 : 0;
  if (loud === 0) return { volume: 0 };
  const f = kind.base * 2 ** (kind.glide * Math.sin((t + singer.phase) * 1.3));
  const samples = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    let v = 0;
    kind.harmonics.forEach((a, h) => { v += a * Math.sin(2 * Math.PI * f * (h + 1) * i / SR); });
    v += kind.breath * (Math.random() - 0.5) * 2;
    samples[i] = v * 0.12 * loud;
  }
  // 明るさ用の簡易スペクトル: 倍音が多い・息が多いほど高域が強い
  const bins = 1024, spectrum = new Float32Array(bins);
  const tilt = 40 - kind.harmonics.length * 4 - kind.breath * 25;
  for (let b = 0; b < bins; b++) spectrum[b] = -30 - (b / bins) * tilt;
  const voice = analyzeVoice(samples, spectrum, SR, singer.pitch);
  singer.pitch = voice.pitch;
  return voice;
}

const started = Date.now();
const timer = setInterval(() => {
  const t = (Date.now() - started) / 1000;
  for (const s of singers) if (s.socket.connected) s.socket.emit('input', { voice: sing(s, t) });
  if (t > seconds) {
    clearInterval(timer);
    singers.forEach(s => s.socket.disconnect());
    console.log('おわり');
  }
}, 66);
console.log(`${count}人が ${seconds}秒 歌います → ${url}/display`);

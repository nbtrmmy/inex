import type { Server, Socket } from 'socket.io';
import { addInput, FRAME_MS, isHue, isId, paced, readInput, type Frame, type Person, type PersonInput, type PhoneToServer, type ServerToClient } from '../shared/protocol.ts';

export type Io = Server<PhoneToServer, ServerToClient>;
export type Client = Socket<PhoneToServer, ServerToClient>;

interface Options {
  isHost?: (socket: Client) => boolean; // この Mac からの接続か。共有画面になれて、人数にも数えない
  onDisplayJoin?: (socket: Client) => void;
  maxClients?: number; // 同時に参加できるスマホの上限
}

// スマホの入力を、確かめて、1 通にまとめて、共有画面へ流す
export function attachRelay(io: Io, { isHost = () => true, onDisplayJoin = () => {}, maxClients = Infinity }: Options = {}) {
  const participants = new Map<string, Client>(); // id → いまの接続
  const hues = new Map<string, number>(); // 色は、つなぎ直しても変わらないように覚えておく
  const stats = { events: 0, refused: 0 };
  const phones = () => [...participants.values()].filter((socket) => !isHost(socket)).length; // 参加しているスマホの数
  let joined = 0;
  // 黄金比で進めると、続けて入った人どうしの色が離れる
  const nextHue = () => Math.round(((joined++ * 0.618034) % 1) * 1000) / 1000;

  let waiting = new Map<string, PersonInput>(),
    left: string[] = [];
  const frames = paced(FRAME_MS, () => {
    const frame: Frame = { people: [...waiting.values()], left };
    waiting = new Map();
    left = [];
    io.to('displays').emit('frame', frame);
  });

  io.on('connection', (socket) => {
    const host = isHost(socket);
    socket.on('join-display', () => {
      if (!host) return;
      socket.join('displays');
      onDisplayJoin(socket);
      console.log('表示画面参加:', socket.id);
    });

    const auth = socket.handshake.auth ?? {},
      id = isId(auth.id) ? auth.id : socket.id;
    const before = participants.get(id);
    if (!host && !before && phones() >= maxClients) {
      stats.refused++;
      socket.emit('full');
      socket.disconnect(true);
      console.log('満員のため接続を断りました:', id);
      return;
    }
    // 同じ人がつなぎ直した(電波が変わったなど)。古い接続は、切れたと分かる前に置き換える
    participants.set(id, socket);
    before?.disconnect(true);
    const hue = hues.get(id) ?? (isHue(auth.hue) ? auth.hue : nextHue()),
      me: Person = { id, hue };
    hues.set(id, hue);
    socket.emit('assigned', { hue });
    console.log('接続:', id);

    socket.on('input', (data) => {
      if (participants.get(id) !== socket) return;
      const input = readInput(data);
      if (!Object.keys(input).length) return;
      stats.events++;
      if (!waiting.has(id)) waiting.set(id, { ...me });
      addInput(waiting.get(id)!, input);
      frames.request();
    });

    socket.on('echo', (reply) => { if (typeof reply === 'function') reply(); }); // 往復の時間を測る(/input?net=1)

    socket.on('disconnect', () => {
      if (participants.get(id) !== socket) return; // もう新しい接続に置き換わっている
      participants.delete(id);
      waiting.delete(id);
      left.push(id);
      frames.request();
      console.log('切断:', id);
    });
  });

  return { stats, participants, phones };
}

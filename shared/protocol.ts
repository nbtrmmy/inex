// スマホ → サーバー → スクリーンで流れるデータの形。3 か所とも、ここの定義だけを使う。
//
//   スマホ     --input(Input)-->  サーバー   … 起きたことを 1 通にまとめて、最大で毎秒 30 通
//   サーバー   --frame(Frame)-->  スクリーン … 全員の分を 1 通にまとめて、最大で毎秒 60 通

import { BANDS, SOUND_N } from './voice-shape.ts';

export const WAVE_N = 32; // 声の波形の点の数
export const INPUT_MS = 33; // スマホが送る間隔。小さくすると描く反応が速くなり、通信量が増える
export const FRAME_MS = 16; // サーバーがスクリーンへ送る間隔
const MAX_POINTS = 32; // 1 通に入れられる、描く点の数

// ratio = 描く面の 横 ÷ 縦。縦長のスマホで描いた円が、横長のスクリーンでも円のままになるように。途中から見る画面でも分かるように、どの点にも付ける
export type Draw = { type: 'start' | 'move' | 'end'; x: number; y: number; ratio?: number } | { type: 'clear' };

// volume 0 = 声が止まった
export interface Voice {
  volume: number;
  pitch?: number;
  clarity?: number;
  brightness?: number;
  wave?: number[];
  bands?: number[]; // どの高さの音が強いか(口の形と声質。shared/voice-shape.ts)。BANDS 個, 0〜1
  sound?: number[]; // 子音と音の切れ目 [息, 弾ける音, 閉じた響き, 拍]。SOUND_N 個, 0〜1(client/input/ear.ts)
  side?: 1 | -1; // 声が入ってくる側。1 = 左から, -1 = 右から。手元の画面とスクリーンで、同じ側にする
}

// 手の速度(右・上・手前が +)と、スマホの角度、角度の変わる速さ。strength 0 で角度もない = 振り終わった
export interface Shake {
  strength: number;
  x: number;
  y: number;
  z: number;
  roll?: number;
  pitch?: number;
  twist?: number;
  away?: number; // 手前の山(-1)か、奥の山(1)か。重力に対する、スマホの前後の角度
  rollSpeed?: number;
  pitchSpeed?: number;
  twistSpeed?: number;
  facing?: number[]; // スマホの本当の向き(四元数 x, y, z, w)。いつもの持ち方で 0, 0, 0, 1。roll などと違い、どれだけ回しても頭打ちにならない
}

// 描く点は起きた順に全部、声と振りはいちばん新しい値だけ
export interface Input {
  draw?: Draw[];
  voice?: Voice;
  shake?: Shake;
}

export interface Person {
  id: string;
  hue: number;
}

export interface PersonInput extends Person, Input {}

export interface Frame {
  people: PersonInput[];
  left: string[]; // いなくなった人
}

export interface PhoneToServer {
  input: (input: Input) => void;
  'join-display': () => void;
  echo: (reply: () => void) => void; // 往復の時間を測る
}

// はじめから WebSocket でつなぐ(ふつうは、遅い方法で始めてから切り替わる。弱い電波では、それに何秒もかかる)。だめなら、遅い方法を使う
export const DIRECT = { transports: ['websocket', 'polling'], tryAllTransports: true };

export interface ServerToClient {
  assigned: (me: { hue: number }) => void;
  full: () => void;
  frame: (frame: Frame) => void;
  'join-info': (info: { url: string; qr: string }) => void;
}

const between = (n: unknown, low: number, high: number): n is number => typeof n === 'number' && n >= low && n <= high;
const missing = (n: unknown) => n === undefined || n === null;
const isList = (list: unknown, length: number, low: number): list is number[] => Array.isArray(list) && list.length === length && list.every((n) => between(n, low, 1));

export const isHue = (n: unknown): n is number => between(n, 0, 1);
export const isId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{8,64}$/.test(id);

// 送られてきたものを確かめて、決まった項目だけを取り出す。正しくないものは undefined
function readDraw(d: any): Draw | undefined {
  if (d?.type === 'clear') return { type: 'clear' };
  if (!['start', 'move', 'end'].includes(d?.type) || !between(d.x, 0, 1) || !between(d.y, 0, 1)) return undefined;
  const out: Draw = { type: d.type, x: d.x, y: d.y };
  if (missing(d.ratio)) return out;
  if (!between(d.ratio, 0.1, 10)) return undefined;
  return { ...out, ratio: d.ratio };
}

function readVoice(v: any): Voice | undefined {
  if (!between(v?.volume, 0, 1)) return undefined;
  const out: Voice = { volume: v.volume };
  for (const key of ['pitch', 'clarity', 'brightness'] as const) {
    if (missing(v[key])) continue;
    if (!between(v[key], 0, 1)) return undefined;
    out[key] = v[key];
  }
  if (!missing(v.side)) {
    if (v.side !== 1 && v.side !== -1) return undefined;
    out.side = v.side;
  }
  if (!missing(v.bands)) {
    if (!isList(v.bands, BANDS, 0)) return undefined;
    out.bands = [...v.bands];
  }
  if (!missing(v.sound)) {
    if (!isList(v.sound, SOUND_N, 0)) return undefined;
    out.sound = [...v.sound];
  }
  if (missing(v.wave)) return out;
  if (!isList(v.wave, WAVE_N, -1)) return undefined;
  out.wave = [...v.wave];
  return out;
}

function readShake(s: any): Shake | undefined {
  if (!between(s?.strength, 0, 1) || ![s.x, s.y, s.z].every((n) => between(n, -1, 1))) return undefined;
  const out: Shake = { strength: s.strength, x: s.x, y: s.y, z: s.z };
  for (const key of ['roll', 'pitch', 'twist', 'away', 'rollSpeed', 'pitchSpeed', 'twistSpeed'] as const) {
    if (missing(s[key])) continue;
    if (!between(s[key], -1, 1)) return undefined;
    out[key] = s[key];
  }
  if (!missing(s.facing)) {
    if (!isList(s.facing, 4, -1)) return undefined;
    out.facing = [...s.facing];
  }
  return out;
}

export function readInput(data: any): Input {
  const input: Input = {};
  if (Array.isArray(data?.draw)) {
    const draw = data.draw.slice(0, MAX_POINTS).map(readDraw).filter((d: Draw | undefined) => d !== undefined);
    if (draw.length) input.draw = draw;
  }
  const voice = readVoice(data?.voice),
    shake = readShake(data?.shake);
  if (voice) input.voice = voice;
  if (shake) input.shake = shake;
  return input;
}

// まだ送っていない分に、新しい分を足す
export function addInput(to: Input, more: Input) {
  if (more.draw) to.draw = [...(to.draw ?? []), ...more.draw];
  if (more.voice) to.voice = more.voice;
  if (more.shake) to.shake = more.shake;
}

// 間隔をあけて送る。しばらく送っていなければすぐに、そうでなければ間隔が空きしだい、1 回だけ send を呼ぶ
export function paced(ms: number, send: () => void) {
  let last = -Infinity,
    timer: ReturnType<typeof setTimeout> | undefined;
  const fire = () => {
    timer = undefined;
    last = performance.now();
    send();
  };
  return {
    request() {
      if (timer !== undefined) return;
      const rest = ms - (performance.now() - last);
      if (rest <= 0) fire();
      else timer = setTimeout(fire, rest);
    },
    now() {
      clearTimeout(timer);
      fire();
    },
    stop() {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

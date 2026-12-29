// 話した音を、1 音ずつ聞き分ける。母音の形(bands)では分からない、子音と、音の切れ目を測る。どの音かは当てない: 測った値のまま、線と波の姿になる
//   breath : 息の音 (0..1。さ・し・は・ささやき)
//   burst  : 弾ける音 (0..1。か・た・ぱ)。静まった直後の、急な立ち上がり
//   hum    : 口を閉じた響き (0..1。ま・な・ん)
//   beat   : 新しい音が始まるたびに 1/8 進み、1 で 0 に戻る。途中の知らせが届かなくても、始まったことが分かる
// 子音は 10〜50 ms しかないので、短い区間(約 11 ms)の音の強さを、画面を描くたびに見る
import { bandsOf } from '../../shared/voice-shape.ts';

const LOW = [80, 700], MID = [700, 2800], HIGH = [2800, 12000]; // 声の響き / 口の開き / 息(Hz)
const BREATH = [0, 18]; // 高い音が、低い音よりこれだけ強ければ、息 (dB)[0, 1]。母音では -10 以下
const HUM = [15, 27]; // 低い音が、中ほどの音よりこれだけ強ければ、口を閉じた響き (dB)
const JUMP = [9, 24]; // 直前からこれだけ急に大きくなれば、弾ける音 (dB)
const NOISY = [-13, -2]; // ただし、母音の出だしではなく、息のまじった音のとき(高い音 - 低い音。dB)
const WINDOW_LOSS = 8.2; // 音の強さの測り方(ブラックマン窓)で、小さく出る分 (dB)。騒音の測り方とそろえる
const ABOVE = 8; // まわりの騒音より、これだけ大きい音だけを聞く (dB)
const WINDOW = 45; // 「直前」の長さ (ms)
const LEAD = 150; // 話し始める前の、この間 (ms) の息も、声の一部とみなす(「さ」の S。声の門は、音程のある音でしか開かないため)
const HOLD = 45; // それが残る長さ (ms)
const DIP = 5; // これだけ静まってから、また大きくなったら、新しい音 (dB)
const SHIFT = 0.17; // 口の形が、これだけ変わったら、新しい音(「あお」のように、切れ目のない音)
const REFRACTORY = 85; // 新しい音の、いちばん短い間隔 (ms)

const between = ([a, b]: number[], n: number) => Math.min(1, Math.max(0, (n - a) / (b - a)));
const round2 = (n: number) => Math.round(n * 100) / 100;

export function createEar() {
  let past: { at: number; level: number; breath: number; crack: number }[] = [];
  let breath = 0, burst = 0, most = 0, hum = 0, beats = 0, beatAt = -Infinity, before = 0, talking = false, lead = 0, opened = 0, top = 0, low = 0; // top と low = いまの音の、いちばん大きい所と、そのあと静まった所
  let quick: number[] | null = null, slow: number[] | null = null; // 口の形(すぐ追いかけるもの, 少し遅れるもの)
  const beat = (now: number) => { beats = (beats + 1) % 8; beatAt = now; top = -Infinity; low = Infinity; };
  return {
    // 画面を描くたびに呼ぶ。spectrumDb = 短い区間の音の強さ, noise = まわりの騒音 (dB), open = 声の門が開いているか
    step(now: number, spectrumDb: ArrayLike<number>, sampleRate: number, noise: number, open: boolean) {
      const hz = sampleRate / 2 / spectrumDb.length, passed = Math.min(100, now - before);
      const power = ([a, b]: number[]) => {
        let sum = 1e-12;
        for (let k = Math.round(a / hz); k < b / hz && k < spectrumDb.length; k++) sum += 10 ** (spectrumDb[k] / 10);
        return 10 * Math.log10(sum);
      };
      before = now;
      const l = power(LOW), m = power(MID), h = power(HIGH), level = 10 * Math.log10(10 ** (l / 10) + 10 ** (m / 10) + 10 ** (h / 10)), heard = between([0, 6], level + WINDOW_LOSS - noise - ABOVE);
      const airy = between(BREATH, h - l) * heard;
      past = past.filter((p) => now - p.at < LEAD);
      const quiet = Math.min(level, ...past.filter((p) => now - p.at < WINDOW).map((p) => p.level));
      const crack = between(JUMP, level - quiet) * between(NOISY, h - l) * heard * (1 - airy * 0.6);
      past.push({ at: now, level, breath: airy, crack });
      if (open && !talking) {
        const [loud = 0, next = 0] = past.map((p) => p.breath).sort((a, b) => b - a);
        lead = next > 0.08 ? loud : 0; // 2 回続いた息だけ。声の出だしの一瞬の雑音を、息と聞きまちがえない
        most = Math.max(most, ...past.map((p) => p.crack)); // 「か」の、弾けた瞬間も
        opened = now;
        beat(now);
      }
      talking = open;
      const k = 1 - Math.exp(-passed / 12);
      breath += (Math.max(airy, open ? lead * Math.max(0, 1 - (now - opened) / (HOLD * 2)) : 0) - breath) * k;
      hum += (between(HUM, l - m) * heard * (1 - airy) - hum) * k;
      burst = Math.max(crack, burst * Math.exp(-passed / 25));
      most = Math.max(most, burst);
      if (!open) { quick = slow = null; return; }
      const shape = bandsOf(spectrumDb, sampleRate);
      quick = quick ? quick.map((b, i) => b + (shape[i] - b) * (1 - Math.exp(-passed / 25))) : shape;
      slow = slow ? slow.map((b, i) => b + (shape[i] - b) * (1 - Math.exp(-passed / 110))) : shape;
      const q = quick, moved = Math.hypot(...slow.map((b, i) => b - q[i])) / Math.sqrt(shape.length);
      if (level > top && top - low <= DIP) top = low = level;
      low = Math.min(low, level);
      if (now - beatAt < REFRACTORY) return;
      if ((top - low > DIP && level - low > DIP && airy < 0.5) || (moved > SHIFT && airy < 0.3)) { beat(now); slow = quick; }
    },
    now: () => [breath, burst, hum, beats / 8].map(round2),
    // 送る分。弾ける音は短いので、前に送ってからの、いちばん強い所を伝える
    take() {
      const out = [breath, most, hum, beats / 8].map(round2);
      most = burst;
      return out;
    }
  };
}

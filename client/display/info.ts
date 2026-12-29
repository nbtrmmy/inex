import * as Tone from 'tone';
import type { Experience } from './experience.ts';

// ?info=1: 音の遅れを、このブラウザの中で測って、左上に出す(ブラウザや機材ごとの違いを調べる用)
//   鳴るまで     : 線の始まりが届いてから、音が出始めるまで。はじめの 1 本は準備で遅いので、いちばん新しい数回を見る
//   出力の遅れ   : そこからスピーカーに届くまで(ブラウザの申告)
//   山の高さ     : この 1 秒でいちばん大きかった所。0dB を超えると音が割れる(天井が -1dB なので、超えないはず)
export function showInfo(experience: Experience) {
  const panel = document.body.appendChild(document.createElement('pre'));
  panel.style.cssText = 'position:fixed;left:16px;top:16px;margin:0;padding:12px 16px;z-index:99;background:#000c;color:#fff;font:16px/1.6 ui-monospace,monospace;pointer-events:none';

  let probe: ReturnType<Experience['probeAudio']> = null; // 音が始まってから用意する
  const peak = (sides: Float32Array[] = []) => sides.reduce((most, side) => side.reduce((top, v) => Math.max(top, Math.abs(v)), most), 0);
  const loudness = () => peak(probe?.high()); // 低音はずっと鳴っているので、高い音だけで測る

  let started = 0; // 0 = 待っていない
  const onsets: number[] = [];
  const hear = experience.hearDraw;
  experience.hearDraw = (id, hue, d) => {
    if (d.type === 'start' && probe && loudness() < QUIET) started = performance.now(); // 前の音が残っているうちは測れない
    hear(id, hue, d);
  };

  let frames = 0,
    worst = 0,
    loudest = 0,
    played = 0,
    last = performance.now(),
    shown = last;
  const tick = (): void => {
    requestAnimationFrame(tick);
    const now = performance.now(),
      wrapped = Tone.getContext().rawContext as unknown as { _nativeContext?: AudioContext },
      raw = wrapped._nativeContext ?? (wrapped as AudioContext); // Tone.js は、ブラウザの本物を包んでいて、遅れの数字を見せない
    frames++;
    probe ??= experience.probeAudio();
    loudest = Math.max(loudest, peak(probe?.out()));
    worst = Math.max(worst, now - last);
    last = now;
    if (started && loudness() > QUIET) {
      onsets.unshift(Math.round(now - started));
      onsets.length = Math.min(onsets.length, 5);
      started = 0;
    }
    if (now - shown < 1000) return;
    const ms = (s?: number) => (s === undefined ? '不明' : `${Math.round(s * 1000)}ms`);
    panel.textContent = [
      `音        ${raw.state}  ${raw.sampleRate}Hz`,
      `鳴るまで  ${onsets.length ? onsets.map((n) => `${n}ms`).join('  ') : '(線を描くと出ます)'}`,
      `出力の遅れ ${ms(raw.outputLatency)}  (内部 ${ms(raw.baseLatency)}, 先読み ${ms(Tone.getContext().lookAhead)})`,
      `山の高さ  ${loudest ? (20 * Math.log10(loudest)).toFixed(1) : '-∞'}dB  短い音 ${(probe?.played() ?? 0) - played}個/秒`,
      `映像      ${Math.round((frames * 1000) / (now - shown))}コマ/秒  最長 ${Math.round(worst)}ms`,
    ].join('\n');
    played = probe?.played() ?? 0;
    frames = worst = loudest = 0;
    shown = now;
  };
  tick();
}
const QUIET = 0.002; // これより小さければ、鳴っていない

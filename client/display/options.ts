// /display?名前=値 で変えられるもの。試すとき・重いときに使う
const query = new URLSearchParams(globalThis.location?.search ?? '');
const number = (name: string, usual: number) => Number(query.get(name)) || usual;
const on = (name: string) => query.get(name) !== '0';

export const options = {
  // 描画解像度は常に 2 倍(スーパーサンプリング)。1 ピクセル以下の細かい粒を、縮小でなめらかに混ぜて「すりつぶした」細かさにする。重い機材は ?pr=1.5 や ?pr=1 で下げる
  pr: number('pr', 2),
  // 1 秒 60 回までにそろえる。120 回の画面では、重いときに間隔がばらついてカクついて見え、熱もたまるため
  fps: number('fps', 60),
  bloom: on('bloom'), // 光のにじみ
  reflect: on('reflect'), // 水面の映り込み
  reflectScale: number('rscale', 1), // 映り込みの解像度
  voice: on('voice'),
  shake: on('shake'),
  sound: on('sound'), // 音。重さを比べるとき用
  ambient: on('ambient'), // 環境音。?ambient=0 で、ない状態と聞き比べる
  engrave: on('engrave'), // 刻まれた線
  headGrains: number('headn', 26000), // 描く頭 1 つの粒の数
  keys: query.get('keys') === '1', // スペースキーを声に使う
  info: query.get('info') === '1', // 音の遅れとコマ数を、左上に出す
  demo: query.get('demo') === '1', // サーバーにつながず、この画面の中だけで試す(計測用)
};

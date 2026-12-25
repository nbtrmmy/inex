// maxClients: 同時に参加できるスマホの上限。ホストの Mac からの接続(共有画面・ローカル試験)は数えない。
export function attachRelay(io, { canDisplay = () => true, onDisplayJoin = () => {}, maxClients = Infinity } = {}) {
// Each connection gets its own hue. The golden-ratio step keeps neighbouring participants' colours far apart.
let joined = 0;
const nextHue = () => Math.round(((joined++ * 0.618034) % 1) * 1000) / 1000;
const limits = { shake: 100, voice: 20, draw: 12, 'draw-clear': 500 };
const valid01 = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
const WAVE_N = 32;
const validWave = w => Array.isArray(w) && w.length === WAVE_N && w.every(v => typeof v === 'number' && Number.isFinite(v) && v >= -1 && v <= 1);
// 声の特徴(高さ・はっきりさ・明るさ・波形)は省略できる。送るなら正しい範囲であること
const optional = (data, key, check) => data[key] === undefined || check(data[key]);
const valid = {
  shake: data => data && valid01(data.strength),
  voice: data => data && valid01(data.volume) && ['pitch', 'clarity', 'brightness'].every(key => optional(data, key, valid01)) && optional(data, 'wave', validWave),
  draw: data => data && ['start', 'move', 'end'].includes(data.type) && valid01(data.x) && valid01(data.y),
  'draw-clear': data => data == null || (typeof data === 'object' && Object.keys(data).length === 0)
};
// 検査した項目だけを転送する(余計な項目はスクリーンへ渡さない)
const pick = {
  shake: ({ strength }) => ({ strength }),
  voice: ({ volume, pitch, clarity, brightness, wave }) =>
    wave === undefined ? { volume } : { volume, pitch, clarity, brightness, wave: [...wave] },
  draw: ({ type, x, y }) => ({ type, x, y }),
  'draw-clear': () => ({})
};

const participants = new Set();
const stats = { events: 0, refused: 0 };

io.on('connection', socket => {
  const local = canDisplay(socket);
  if (!local && participants.size >= maxClients) {
    stats.refused++;
    socket.emit('full');
    socket.disconnect(true);
    console.log('満員のため接続を断りました:', socket.id);
    return;
  }
  if (!local) participants.add(socket.id);
  console.log('接続:', socket.id);
  const last = new Map();
  let speaking = false;
  let waiting = null; // 間引いた声のうち、いちばん新しいもの { payload, timer }
  const forget = () => { clearTimeout(waiting?.timer); waiting = null; };
  const hue = nextHue();
  socket.emit('assigned', { hue });

  socket.on('join-display', () => {
    // 共有画面になれるのはホストの Mac からの接続だけ(公開モードでは外部の端末を拒否する)。
    if (!canDisplay(socket)) return;
    socket.join('displays');
    onDisplayJoin(socket);
    console.log('表示画面参加:', socket.id);
  });

  function forward(eventName, payload) {
    last.set(eventName, Date.now());
    if (eventName === 'voice') { forget(); speaking = payload.volume > 0; }
    stats.events++;
    io.to('displays').emit(eventName, { ...pick[eventName](payload ?? {}), sourceId: socket.id, hue });
  }
  for (const eventName of Object.keys(valid)) {
    socket.on(eventName, payload => {
      if (!valid[eventName](payload)) return;
      const now = Date.now();
      // 声が止まった知らせは、間が短くても必ず届ける(続けて何度も来た分は、ほかと同じように間引く)
      const stopped = eventName === 'voice' && payload.volume === 0 && speaking;
      if (eventName === 'voice' && payload.volume === 0) { speaking = false; forget(); }
      const throttled = !stopped && (eventName !== 'draw' || payload.type === 'move');
      const rest = limits[eventName] - (now - (last.get(eventName) ?? -Infinity));
      if (throttled && rest > 0) {
        // 通信のゆれで、声がまとまって届くことがある。古い値で止まらないよう、最新の値だけを、間隔が空きしだい送る
        if (eventName === 'voice' && payload.volume > 0) {
          if (waiting) waiting.payload = payload;
          else waiting = { payload, timer: setTimeout(() => forward('voice', waiting.payload), rest) };
        }
        return;
      }
      forward(eventName, payload);
    });
  }

  socket.on('disconnect', () => {
    forget();
    participants.delete(socket.id);
    io.to('displays').emit('source-left', { sourceId: socket.id });
    console.log('切断:', socket.id);
  });
});

return { stats, participants };
}

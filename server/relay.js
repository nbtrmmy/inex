export function attachRelay(io) {
const limits = { shake: 100, voice: 100, draw: 12, 'draw-clear': 500 };
const valid01 = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
const valid = {
  shake: data => data && valid01(data.strength),
  voice: data => data && valid01(data.volume),
  draw: data => data && ['start', 'move', 'end'].includes(data.type) && valid01(data.x) && valid01(data.y),
  'draw-clear': data => data == null || (typeof data === 'object' && Object.keys(data).length === 0)
};

io.on('connection', socket => {
  console.log('接続:', socket.id);
  const last = new Map();

  socket.on('join-display', () => {
    // ローカル開発用。認証なしなので、本番環境では必ず認可を追加すること。
    socket.join('displays');
    console.log('表示画面参加:', socket.id);
  });

  for (const eventName of Object.keys(valid)) {
    socket.on(eventName, payload => {
      if (!valid[eventName](payload)) return;
      const now = Date.now();
      const throttled = eventName !== 'draw' || payload.type === 'move';
      if (throttled && now - (last.get(eventName) ?? -Infinity) < limits[eventName]) return;
      last.set(eventName, now);
      io.to('displays').emit(eventName, { ...payload, sourceId: socket.id });
    });
  }

  socket.on('disconnect', () => {
    io.to('displays').emit('source-left', { sourceId: socket.id });
    console.log('切断:', socket.id);
  });
});

}

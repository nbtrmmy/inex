import { addInput, INPUT_MS, paced, type Input } from '../../shared/protocol.ts';

// 起きたことをためて、1 通にまとめて送る。しばらく送っていなければすぐ送るので、動き出しは待たされない
export function createOutbox(send: (input: Input) => boolean) {
  let waiting: Input = {};
  const flush = () => {
    const input = waiting;
    waiting = {};
    if (Object.keys(input).length) send(input);
  };
  const pace = paced(INPUT_MS, flush);
  return {
    // now = 間隔を待たずに送る(声の出だし・描き始め)
    add(input: Input, now = false) {
      addInput(waiting, input);
      if (now) pace.now();
      else pace.request();
    },
  };
}

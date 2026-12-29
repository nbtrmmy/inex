# inex
An interactive experience for self-expression through drawing, speaking, and shaking.

本番(発表での体験)の準備リストと当日の手順は [docs/event-runbook.md](docs/event-runbook.md) にまとめています。

## 起動

```bash
npm install
npm start
```

1. Mac で `http://localhost:3000/display` を開く。
2. スマホで印刷した QR(固定 URL)を読み取り、画面をタップするだけで参加できます。
   スクリーンには QR を出しません。URL が変わる予備トンネルを使うときなど、緊急時は `SHOW_QR=1 npm start` でスクリーンにも表示できます。

`npm start` は、画面(`client/`)を `dist/` にまとめてからサーバーを立て、トンネルで正規の HTTPS URL を作ります。スマホは Mac と同じ Wi-Fi でなくてもよく(モバイル回線でも可)、証明書の警告も出ません。

- **Tailscale が起動していれば Tailscale Funnel** を使い、URL は `https://<Mac名>.<tailnet名>.ts.net/input` で**固定**です。
  初回だけ、Tailscale アプリでログインし、Funnel を許可してください(初回起動時にターミナルへ許可用リンクが出ます)。
- Tailscale が動いていなければ、予備として Cloudflare の一時トンネル(`cloudflared`)を使います。こちらは URL が起動のたびに変わり、動作保証もありません。
- `TUNNEL=tailscale` / `TUNNEL=cloudflare` で使う方を明示できます。
- URL を知っていればインターネットのどこからでも入力できます。共有画面(`/display`)は Mac からしか開けません。

同じ Wi-Fi 内だけで動かす旧方式は `npm run lan`(`certs/` に mkcert の証明書が必要。
[ローカルHTTPS開発環境の仕様書](local-https-development-spec.md) を参照)。
IPv6 のみのネットワークでは `HOST=:: npm run lan`。

共有画面はクリックして音を開始します。スマホは画面をタップし、
マイクと動きへのアクセスを許可します。その後はモードを選ばず、画面全体で描く・振る・声を出す操作を同時に使えます。
権限を許可しなかった機能や端末非対応の機能があっても、描く操作は使えます。

スマホはコントローラーです。表現（筆・にじみ・音）は共有画面にだけ出し、スマホには、測ったままの信号(指で読み取った点・声の波形・手の速度とスマホの角度)を、白黒の細い線で映すだけです。線は、スクリーンの表現と同じ所から出て、同じ向きに動きます(声は同じ側から横へ流れ、振りは輪になって広がる)。色はスクリーンで初めて付きます。文字は、Connecting や Full など、困ったときだけ出ます。
接続するとサーバーが端末ごとに色を割り当て、共有画面では描いている間の筆先がその色で光ります（離すと白く乾きます）。
描いた線は自然に消えるので、消すボタンはありません。音量は端末ごとに合算し、上限を設けています。

入力はリアルタイム配信で、ページ再読み込みや切断中の履歴の再送はしません。
切断中も手元の反応は出ますが、その間の入力は共有画面に送信されません。つながり直すと、同じ人・同じ色のまま続きから使えます。

## 作りを変えるとき

`npm run dev` は `npm start` と同じですが、`client/` を保存するたびに画面を作り直します(ブラウザは再読み込みします)。
Node.js 22.18 以上が必要です(TypeScript をそのまま動かします)。

| 場所 | 中身 |
|---|---|
| `client/input/` | スマホの画面。指・声・振りを読み取り、1 秒に約 30 回、1 通にまとめて送る(`outbox.ts`) |
| `client/display/` | スクリーン。`experience.ts` が全体をつなぐ。描く = `strokes.ts` `head.ts` / 粒 = `smoke.ts` `dust.ts`(GPU で動く。`grain-pool.ts`) / 声 = `voice-burst.ts` / 振る = `shake-field.ts` `shake-spray.ts` / 背景 = `fluid-field.ts` / 水面 = `floor.ts` / カメラと描画 = `stage.ts` / 音 = `sound.ts` |
| `shared/protocol.ts` | スマホ・サーバー・スクリーンの間でやり取りする形と、その検査 |
| `server/` | 配信(`index.ts`)、入力の中継(`relay.ts`)、公開リンク(`tunnel.ts`) |

スクリーンの設定は `/display?名前=値` で変えられます(一覧は `client/display/options.ts`)。重い機材では `?pr=1.5` や `?reflect=0`。
スマホがなくても、スクリーンの上でマウスを動かしながらスペースキーを押すと「振る」、`/display?keys=1` なら「声」を試せます。

## 確認

| コマンド | 確かめること |
|---|---|
| `npm run check` | 型 |
| `npm test` | 線の分離、自分の線だけの消去、入力の検査と配信、つなぎ直し、声と振りの読み取り |
| `node tools/phone.ts` | 本物のスマホ画面からスクリーンまで(Chrome を使う。サーバーは自分で立てる) |
| `node tools/shots.ts` | 決まった動きの見た目を撮る(サーバーを先に立てる) |
| `node tools/frame-time.ts` | 1 コマの重さ(サーバーを先に立てる) |
| `npm run load-test` | 擬似スマホによる負荷テスト(手順は [docs/event-runbook.md](docs/event-runbook.md)) |
| `npm run voice-demo` | 擬似スマホが歌う |

同時参加はスマホ 150 台まで(`MAX_CLIENTS` で変更可。超えた端末には「Full」と表示)。
実機では2台以上のスマホから同時に描き、共有画面で各自の筆先が別々の色で光ることを確認してください。

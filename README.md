# inex
An interactive experience for self-expression through drawing, speaking, and shaking.

本番(発表での体験)の準備リストと当日の手順は [docs/event-runbook.md](docs/event-runbook.md) にまとめています。

## 起動

```bash
npm install
npm run dev
```

1. Mac で `http://localhost:3000/display` を開く。
2. スマホで印刷した QR(固定 URL)を読み取り、「はじめる」をタップするだけで参加できます。
   スクリーンには QR を出しません。URL が変わる予備トンネルを使うときなど、緊急時は `SHOW_QR=1 npm run dev` でスクリーンにも表示できます。

`npm run dev` はトンネルで正規の HTTPS URL を作ります。スマホは Mac と同じ Wi-Fi でなくてもよく(モバイル回線でも可)、証明書の警告も出ません。

- **Tailscale が起動していれば Tailscale Funnel** を使い、URL は `https://<Mac名>.<tailnet名>.ts.net/input` で**固定**です。
  初回だけ、Tailscale アプリでログインし、Funnel を許可してください(初回起動時にターミナルへ許可用リンクが出ます)。
- Tailscale が動いていなければ、予備として Cloudflare の一時トンネル(`cloudflared`)を使います。こちらは URL が起動のたびに変わり、動作保証もありません。
- `TUNNEL=tailscale` / `TUNNEL=cloudflare` で使う方を明示できます。
- URL を知っていればインターネットのどこからでも入力できます。共有画面(`/display`)は Mac からしか開けません。

同じ Wi-Fi 内だけで動かす旧方式は `npm run lan`(`certs/` に mkcert の証明書が必要。
[ローカルHTTPS開発環境の仕様書](local-https-development-spec.md) を参照)。
IPv6 のみのネットワークでは `HOST=:: npm run lan`。

共有画面はクリックして音を開始します。スマホは「はじめる」をタップし、
マイクと動きへのアクセスを許可します。その後はモードを選ばず、画面全体で描く・振る・声を出す操作を同時に使えます。
権限を許可しなかった機能や端末非対応の機能があっても、描く操作は使えます。

スマホはコントローラーです。表現（筆・にじみ・音）は共有画面にだけ出し、スマホには触れた場所の波紋と自分の色だけを表示します。
接続するとサーバーが端末ごとに色を割り当て、共有画面では描いている間の筆先がその色で光ります（離すと白く乾きます）。
「描きなおす」は自分の線だけを共有画面から消します。音量は端末ごとに合算し、上限を設けています。

入力はリアルタイム配信で、ページ再読み込みや切断中の履歴の再送はしません。
切断中も手元の描画は使えますが、その間の入力は共有画面に送信されません。

## 確認

同時参加はスマホ 150 台まで(`MAX_CLIENTS` で変更可。超えた端末には「満員」と表示)。
`npm run voice-demo` で擬似スマホが歌い、声の表現(声が画面の外から流れ込ませる、粒の波)をスマホなしで確認できます。`/display?voice=0` で声の表現を消せます。
`npm run load-test` で擬似スマホによる負荷テストができます(手順は [docs/event-runbook.md](docs/event-runbook.md))。


`npm test` で複数端末の線の分離、自分の描画のみの消去、音量の合算、入力の配信処理を確認します。
実機では2台以上のスマホから同時に描き、共有画面で各自の筆先が別々の色で光ることを確認してください。

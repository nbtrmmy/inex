import express from 'express';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { attachRelay } from './relay.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const certPath = path.join(root, 'certs', 'dev-cert.pem');
const keyPath = path.join(root, 'certs', 'dev-key.pem');
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';

if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
  console.error('HTTPS証明書がありません。certs/dev-cert.pem と certs/dev-key.pem を配置してください。');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
app.use('/shared', express.static(path.join(root, 'client/shared')));
app.use('/vendor/three', express.static(path.join(root, 'node_modules/three/build')));
app.use('/vendor/tone', express.static(path.join(root, 'node_modules/tone/build')));
app.get('/', (_req, res) => res.redirect('/input'));
app.get('/input', (_req, res) => res.sendFile(path.join(root, 'client/input/index.html')));
app.get('/display', (_req, res) => res.sendFile(path.join(root, 'client/display/index.html')));

const httpsServer = https.createServer(
  {
    cert: fs.readFileSync(certPath),
    key: fs.readFileSync(keyPath),
  },
  app
);
const io = new Server(httpsServer, {
  maxHttpBufferSize: 10_000,
  cors: { origin: false },
});

attachRelay(io);

httpsServer.listen(port, host, () => {
  console.log(`HTTPSサーバー起動: https://localhost:${port}/input`);
  console.log(`表示画面: https://localhost:${port}/display`);
  console.log('iPhoneからは https://<MacのWi-Fi内IP>:3000/input にアクセス');
});

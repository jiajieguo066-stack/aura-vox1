import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Hub, LocalAnalyzer } from '@aura/core';
import { loadConfig } from './config.ts';
import { seedSample } from './sample.ts';
import { createBridgeServer, type BridgeServer } from './server.ts';
import { SqliteStore } from './sqlite-store.ts';

const config = await loadConfig(process.env);
const store = new SqliteStore(config.dataDir);
let server: BridgeServer | undefined;
const hub = new Hub({
  store,
  agent: config.agent,
  analyzer: config.analyzer,
  fallbackAnalyzer: new LocalAnalyzer(),
  transcriber: config.transcriber,
  toDevice: (bytes) => server?.toDevice(bytes),
});
hub.recover();
if (process.argv.includes('--demo')) await seedSample(hub, store);

server = createBridgeServer({
  hub, store, token: config.token, devOrigins: config.devOrigins,
  webRoot: fileURLToPath(new URL('../../web/dist', import.meta.url)),
});
const ticker = setInterval(() => hub.tick(), 20);

server.listen(config.port, config.host, () => {
  const { port } = server!.address() as AddressInfo;
  const lan = config.host === '0.0.0.0'
    ? Object.values(networkInterfaces()).flat().filter((n) => n?.family === 'IPv4' && !n.internal).map((n) => n!.address)
    : [];
  console.log(`AURA bridge  执行端=${config.agent.name}  识别=${config.transcriber?.name ?? '未配置'}  分析=${config.analyzer.name}`);
  for (const host of ['127.0.0.1', ...lan]) {
    console.log(`  记忆 App   http://${host}:${port}/#token=${config.token}`);
    console.log(`  桌面 HUD   http://${host}:${port}/hud.html#token=${config.token}`);
    console.log(`  虚拟耳机   http://${host}:${port}/headset.html#token=${config.token}`);
  }
});

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    clearInterval(ticker);
    // Never leave an agent running without its stop key.
    if (hub.session.active) hub.session.kill('桥接服务退出');
    hub.disconnected();
    void server!.stop().then(() => {
      store.close();
      process.exit(0);
    });
  });
}

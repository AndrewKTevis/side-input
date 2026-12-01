import { startServer } from '../src/server.mjs';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT, PRODUCT_NAME, dataDirFromEnv } from '../src/config.mjs';
const app = await startServer({
  port: Number(process.env.PORT || DEFAULT_PORT),
  host: '0.0.0.0',
  dataDir: dataDirFromEnv() || fileURLToPath(new URL('../.preview-data', import.meta.url)),
});
console.log(`${PRODUCT_NAME} preview: ${app.url}`);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await app.close(); process.exit(0); });

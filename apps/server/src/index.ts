import 'dotenv/config';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT ?? 4000);
const HOST = process.env.HOST ?? '0.0.0.0';

async function main() {
  const app = await createApp({
    logger: true,
  });

  await app.graphService.ensureDefaultGraph();
  await app.fastify.listen({ port: PORT, host: HOST });

  console.log(
    `Connections server listening on http://${HOST}:${PORT} (db driver: ${app.dbHandle.driver})`,
  );

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});

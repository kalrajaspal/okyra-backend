import { createApp } from './app.js';
import { env } from './config/env.js';
import { connectDb, disconnectDb } from './db/connect.js';
import { migrateLegacyAddresses } from './db/migrateAddresses.js';
import { seed } from './db/seed.js';
import { logger } from './logger.js';

await connectDb();
await seed();
await migrateLegacyAddresses();

const server = createApp().listen(env.PORT, () => {
  logger.info(`okyra-backend listening on http://localhost:${env.PORT}`);
});

function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down`);
  server.close(() => void disconnectDb().finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

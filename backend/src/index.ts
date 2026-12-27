import './lib/env';
import { createApp } from './app';
import { closeDataStore, initDataStore } from './lib/datastore';
import { getDbEngine } from './lib/db-config';

const port = Number(process.env.PORT || 4000);
const host = process.env.HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1');

async function start() {
  const engine = getDbEngine();
  console.log(
    `[Shri Balaji Billing] Active database engine: ${engine === 'mongodb' ? 'MongoDB' : 'SQLite'}`
  );

  const store = await initDataStore();
  if (String(process.env.AUTO_SEED ?? '').trim().toLowerCase() === 'true') {
    await store.ensureSeeded();
  }
  const userCount = await store.countUsers();
  console.log(
    `[Billing ERP] Database ready | Engine: ${engine === 'mongodb' ? 'MongoDB' : 'SQLite'} | Users: ${userCount} | Mode: ${userCount === 0 ? 'FIRST-TIME SETUP (/setup)' : 'LOGIN (/login)'}`
  );
  await store.runStartupChecks();

  let server: ReturnType<ReturnType<typeof createApp>['listen']> | null = null;
  let shuttingDown = false;

  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Shri Balaji Billing] Received ${signal}, shutting down gracefully...`);

    const forceTimer = setTimeout(() => {
      console.error('[Shri Balaji Billing] Forced exit after shutdown timeout');
      closeDataStore().finally(() => process.exit(1));
    }, 5000);
    forceTimer.unref();

    const finishShutdown = async () => {
      try {
        await store.runShutdownBackup();
      } catch (err) {
        console.error('[Backup] Shutdown backup failed:', err);
      } finally {
        await closeDataStore();
        clearTimeout(forceTimer);
        process.exit(0);
      }
    };

    if (server) {
      server.close(() => {
        void finishShutdown();
      });
      server.closeAllConnections?.();
    } else {
      void finishShutdown();
    }
  };

  const app = createApp({
    onInternalShutdown: () => gracefulShutdown('INTERNAL_SHUTDOWN'),
  });

  server = app.listen(port, host, () => {
    console.log(
      `[Shri Balaji Billing] Backend API running on http://${host}:${port} (${engine === 'mongodb' ? 'MongoDB' : 'SQLite'})`
    );
  });

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

start().catch(async (err) => {
  console.error('[Startup Error]', err);
  await closeDataStore();
  process.exit(1);
});

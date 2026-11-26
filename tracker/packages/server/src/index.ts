import { createTrackerServer, type ServerMode } from './server.ts';

const mode = (process.env.TRACKER_SERVER_MODE as ServerMode | undefined) ?? 'public_e2ee';
const port = Number(process.env.PORT ?? 8787);
const dbPath = process.env.TRACKER_DB_PATH ?? 'tracker.sqlite';

const instance = createTrackerServer({ port, mode, dbPath });
console.log(`Tracker server listening on ${instance.url} (mode=${mode}, db=${dbPath})`);

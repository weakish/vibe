import { createTrackerServer, type ServerMode } from './server.ts';

const mode = (process.env.TRACKER_SERVER_MODE as ServerMode | undefined) ?? 'public_e2ee';
const port = Number(process.env.PORT ?? 8787);
const dbPath = process.env.TRACKER_DB_PATH ?? 'tracker.sqlite';
const youtubeApiKey = process.env.YOUTUBE_API_KEY;

const instance = createTrackerServer({ port, mode, dbPath, youtubeApiKey });
console.log(
  `Tracker server listening on ${instance.url} (mode=${mode}, db=${dbPath}, youtubeApiProxy=${Boolean(youtubeApiKey?.trim())})`,
);

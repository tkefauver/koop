#!/usr/bin/env node
import { createRelay, DEFAULT_PORT } from './index.js';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
if (args.includes('--help') || args.includes('-h')) {
  console.log(`koop-relay [--port ${DEFAULT_PORT}] [--host 0.0.0.0] [--static <dir>] [--name <name>] [--no-mdns]`);
  process.exit(0);
}

const relay = await createRelay({
  port: opt('port') ? Number(opt('port')) : undefined,
  host: opt('host'),
  staticDir: opt('static'),
  name: opt('name'),
  mdns: !args.includes('--no-mdns'),
  log: (m) => console.log(`[koop-relay] ${m}`),
});

const stop = async () => { await relay.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

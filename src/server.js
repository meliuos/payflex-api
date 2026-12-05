'use strict';

const { createApp, seedDemoData } = require('./app');
const { logger } = require('./logger');

const port = Number(process.env.PORT) || 3000;

if (process.env.SEED_DEMO_DATA !== 'false') {
  logger.info('seed.demo_accounts', { accounts: seedDemoData() });
}

const server = createApp().listen(port, () => logger.info('server.started', { port }));

process.on('SIGTERM', () => server.close(() => process.exit(0)));

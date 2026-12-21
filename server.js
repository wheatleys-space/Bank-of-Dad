'use strict';
const path = require('node:path');
const { createApp } = require('./src/app');

const port = Number(process.env.PORT) || 3000;
const dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const app = createApp({ dbFile: path.join(dataDir, 'bank-of-dad.db'), dataDir, scheduler: true });

const server = app.listen(port, process.env.HOST || '0.0.0.0', () => {
  console.log(`Bank of Dad is open for business on http://localhost:${port}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close();
    app.locals.close().finally(() => process.exit(0));
  });
}

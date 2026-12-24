import { app } from 'electron';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { socketFor } from './paths.js';

export const root = fileURLToPath(new URL('../', import.meta.url));

export const work = resolve(
  process.env.LT_STUDIO_HOME ||
    (app.isPackaged ? join(app.getPath('appData'), 'LT Studio') : join(root, '.studio')),
);
export const socketPath = socketFor(work);
export const config = JSON.stringify(
  {
    mcpServers: {
      'lt-studio': app.isPackaged
        ? {
            command: process.execPath,
            args: [join(process.resourcesPath, 'lt-studio-mcp.cjs')],
            env: { ELECTRON_RUN_AS_NODE: '1', LT_STUDIO_HOME: work },
          }
        : {
            command: 'node',
            args: [join(root, 'dist', 'mcp.js')],
            ...(process.env.LT_STUDIO_HOME ? { env: { LT_STUDIO_HOME: work } } : {}),
          },
    },
  },
  null,
  2,
);

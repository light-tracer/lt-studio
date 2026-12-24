import { join } from 'node:path';
import { createHash } from 'node:crypto';
export const socketFor = (work: string) =>
  process.platform === 'win32'
    ? '\\\\.\\pipe\\lt-studio-' + createHash('sha256').update(work).digest('hex').slice(0, 20)
    : join(work, 'studio.sock');

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { initial } from '../dist/document.js';

export const source = readFileSync('tests/editor.html', 'utf8');

// A single-colour, full-size PNG exercises image decoding and zoom without stored media.
function chunk(type, data) {
  const block = Buffer.concat([Buffer.from(type), data]);
  const result = Buffer.alloc(block.length + 8);
  result.writeUInt32BE(data.length);
  block.copy(result, 4);
  result.writeUInt32BE(crc32(block), block.length + 4);
  return result;
}

export function prepareEditor(dir, html = source) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1600);
  header.writeUInt32BE(800, 4);
  header[8] = 8;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(1601 * 800))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  mkdirSync(join(dir, 'uploads'));
  const path = join(dir, 'uploads', 'test.png');
  writeFileSync(path, png);
  writeFileSync(join(dir, 'history.json'), JSON.stringify(initial(html)));
  return path;
}

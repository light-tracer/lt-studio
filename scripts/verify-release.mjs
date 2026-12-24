import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { load } from 'js-yaml';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const manifest = load(readFileSync('release/latest.yml', 'utf8'));
const resources = 'release/win-unpacked/resources';
const feed = load(readFileSync(join(resources, 'app-update.yml'), 'utf8'));
assert.equal(feed.provider, 'github');
assert.equal(feed.owner + '/' + feed.repo, process.env.RELEASE_REPOSITORY);
assert.equal(manifest.version, version);
const installer = 'LT-Studio-' + version + '-win-x64.exe';
assert.deepEqual(manifest.files.map((file) => file.url), [installer]);
for (const file of manifest.files) {
  const path = join('release', file.url);
  assert.equal(statSync(path).size, file.size);
  assert.ok(statSync(path + '.blockmap').size);
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  assert.equal(hash.digest('base64'), file.sha512, path);
}
console.log('Verified feed and release assets for', version);

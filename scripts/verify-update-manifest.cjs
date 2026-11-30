const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
test('发布清单来自实际 EXE，版本必须与标签一致', async () => {
  const { generateManifest } = require('./generate-update-manifest.cjs');
  const dir = path.resolve('.trellis/.runtime/manifest-' + crypto.randomUUID());
  await fs.mkdir(dir, { recursive: true });
  try {
    const pkg = path.join(dir, 'package.json');
    await fs.writeFile(pkg, JSON.stringify({ version: '0.14.0' }));
    await assert.rejects(generateManifest({ packagePath: pkg, directory: dir, tag: 'v0.14.0' }));
    const bytes = Buffer.from('MZ manifest fixture');
    await fs.writeFile(path.join(dir, 'picture_ocr-0.14.0.exe'), bytes);
    await assert.rejects(generateManifest({ packagePath: pkg, directory: dir, tag: 'v0.13.1' }));
    const manifest = await generateManifest({ packagePath: pkg, directory: dir, tag: 'v0.14.0' });
    assert.equal(manifest.size, bytes.length);
    assert.equal(manifest.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
    assert.equal(manifest.version, '0.14.0');
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, 'picture-ocr-update.json'), 'utf8')), manifest);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

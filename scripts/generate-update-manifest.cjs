const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { compareVersions, MAX_EXE_SIZE, MANIFEST_NAME, verifyFile } = require('../electron/updater.cjs');
async function generateManifest({ packagePath = 'package.json', directory = 'desktop-dist', tag }) {
  const { version } = JSON.parse(await fsp.readFile(packagePath, 'utf8'));
  compareVersions(version, version);
  if (typeof tag !== 'string' || tag !== `v${version}`) throw new Error('发布标签必须与 package.json 版本一致。');
  const file = `picture_ocr-${version}.exe`;
  const target = path.join(directory, file);
  const stat = await fsp.stat(target);
  if (!stat.isFile() || stat.size < 2 || stat.size > MAX_EXE_SIZE) throw new Error('构建 EXE 无效。');
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(target)) hash.update(chunk);
  const manifest = { schemaVersion: 1, version, platform: 'win32', arch: 'x64', file, size: stat.size, sha256: hash.digest('hex') };
  await verifyFile(target, manifest);
  await fsp.writeFile(path.join(directory, MANIFEST_NAME), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}
if (require.main === module) generateManifest({ tag: process.argv[2] }).then(value => console.log(JSON.stringify(value))).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { generateManifest };

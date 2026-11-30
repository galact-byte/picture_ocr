const { createHash } = require('node:crypto');
const { createReadStream, readFileSync, statSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');

async function generateWebManifest(root, tag) {
  const { version } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) || tag !== `v${version}`) throw new Error('Web 更新清单版本必须与发行标签及 package.json 一致。');
  const file = `picture-ocr-${tag}.zip`;
  const path = resolve(root, file);
  const size = statSync(path).size;
  if (size <= 0 || size > 512 * 1024 * 1024) throw new Error('Web ZIP 大小不在更新协议允许的范围。');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const manifest = { schemaVersion: 1, version, file, size, sha256: hash.digest('hex') };
  writeFileSync(resolve(root, 'picture-ocr-web-update.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}
module.exports = { generateWebManifest };
if (require.main === module) generateWebManifest(process.cwd(), process.argv[2]).then(manifest => console.log(`已生成 Web 更新清单：${manifest.file}，${manifest.size} 字节。`)).catch(error => { console.error(error.message); process.exitCode = 1; });

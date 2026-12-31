'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json')));
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.name, 'TubeTune');
assert.equal(manifest.version, JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version);
assert.deepEqual(manifest.permissions, ['storage']);
// TubeTune must never run on any other site.
manifest.content_scripts.forEach(s => assert.deepEqual(s.matches, ['https://www.youtube.com/*']));
const refs = [manifest.options_ui.page, manifest.background.service_worker,
  ...Object.values(manifest.icons), ...manifest.content_scripts.flatMap(s => [...(s.js || []), ...(s.css || [])])];
refs.forEach(p => assert(fs.existsSync(path.join(root, p)), 'Missing: ' + p));
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).filter(e => !['.git','node_modules'].includes(e.name))
    .flatMap(e => e.isDirectory() ? walk(path.join(dir,e.name)) : [path.join(dir,e.name)]);
}
for (const file of walk(root)) {
  if (file.endsWith('.js')) {
    const isModule = /^(import|export) /m.test(fs.readFileSync(file, 'utf8'));
    const result = spawnSync(process.execPath, isModule ? ['--input-type=module', '--check'] : ['--check', file],
      { encoding: 'utf8', input: isModule ? fs.readFileSync(file) : undefined });
    assert.equal(result.status, 0, result.stderr);
  }
  if (file.endsWith('.html')) {
    const html = fs.readFileSync(file, 'utf8');
    for (const match of html.matchAll(/(?:src|href)=["']([^"'#]+)["']/g)) {
      const ref = match[1];
      if (/^(https?:|data:)/.test(ref)) continue;
      assert(fs.existsSync(path.resolve(path.dirname(file), ref)), 'Missing HTML resource: ' + ref);
    }
    assert(!/<script[^>]+src=["']https?:/i.test(html), 'Remote script');
    // Every id the dashboard scripts look up must be in the page.
    for (const name of ['analytics.js', 'insights.js', 'settings.js', 'shared/ui.js']) {
      for (const [, id] of fs.readFileSync(path.join(root, name), 'utf8').matchAll(/\$\('([\w-]+)'\)/g)) {
        assert(html.includes(`id="${id}"`), `${name} uses #${id}, which is not in ${path.basename(file)}`);
      }
    }
  }
}
for (const size of [16,32,48,128]) {
  const png = fs.readFileSync(path.join(root,'icons', 'icon'+size+'.png'));
  assert.equal(png.readUInt32BE(16), size);
  assert.equal(png.readUInt32BE(20), size);
}
console.log('TubeTune manifest, syntax, page resources, and icons validated.');

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'src');
const output = path.join(root, 'build');
const read = (name) => fs.readFileSync(name, 'utf8').replace(/\r\n/g, '\n');
const entries = JSON.parse(read(path.join(source, 'bundle.json')));
const used = new Set();

// Each group becomes a section of a classic script or stylesheet. Order inside
// a group is significant. A single pass keeps source text out of the template parser.
const html = read(path.join(source, 'index.html')).replace(/__([A-Z]+)__/g, (_, key) => {
  assert(!used.has(key), 'Repeated slot: ' + key);
  used.add(key);
  if (key === 'PDFREADER') return fs.readFileSync(path.join(output, 'pdf-reader.js'), 'utf8');
  assert(Array.isArray(entries[key]) && entries[key].length, 'Unknown slot: ' + key);
  return entries[key].map((file) => read(path.join(source, file))).join('\n');
});
for (const key of Object.keys(entries).concat('PDFREADER')) {
  assert(used.has(key), 'Unused slot: ' + key);
}

const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
assert.equal(scripts.length, 6, 'Unexpected script boundary');
for (const [index, match] of scripts.entries()) {
  new vm.Script(match[1], { filename: 'script-' + index + '.js' });
}
const shell = html.replace(/<script>[\s\S]*?<\/script>/gi, '');
const ids = [...shell.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
assert.equal(ids.length, new Set(ids).size, 'Duplicate static element id');
const notices = read(path.join(output, 'THIRD-PARTY-NOTICES.txt'));
assert.equal(
  notices === read(path.join(root, 'THIRD-PARTY-NOTICES.txt')),
  true,
  'Review the generated third-party notices before changing the checked-in copy.'
);
fs.writeFileSync(path.join(output, 'index.html'), html);
console.log('Embedded page SHA-256', createHash('sha256').update(html).digest('hex'));

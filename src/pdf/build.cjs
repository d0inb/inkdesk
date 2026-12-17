/* Generate the embedded PDF reader and its redistribution notices. */
'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  zlib = require('node:zlib'),
  assert = require('node:assert/strict');
const dir = path.dirname(path.dirname(require.resolve('pdfjs-dist')));
const read = (rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const own = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8').replace(/\r?\n/g, '\r\n');
const output = path.resolve(__dirname, '../../build');
fs.mkdirSync(output, { recursive: true });
const out = (rel, data) => fs.writeFileSync(path.join(output, rel), data);
const version = JSON.parse(read('package.json')).version;
assert.equal(
  version,
  '5.6.205',
  'Review upstream PDF.js code, licences and CSP patches before changing the version.'
);
const gzip = (bytes) => zlib.gzipSync(bytes, { level: 9 }).toString('base64');
function patchOnce(src, pattern, replacement) {
  const changed = src.replace(pattern, () => replacement);
  assert.notEqual(changed, src, 'Upstream code changed: ' + pattern);
  return changed;
}
function buildPdfModule(isWorker) {
  let src = read('legacy/build/' + (isWorker ? 'pdf.worker' : 'pdf') + '.min.mjs');
  src = patchOnce(
    src,
    /function isEvalSupported\(\)\{try\{new Function\(""\);return!0\}catch\{return!1\}\}\(\)/,
    'false'
  );
  src = patchOnce(src, /Function\('return require\("'\+[a-z]\+'"\)'\)\(\)/, 'undefined');
  src = patchOnce(src, 'Function("return this")()', 'globalThis');
  if (isWorker) {
    src = patchOnce(
      src,
      /if\(e\.isEvalSupported&&FeatureTest\.isEvalSupported\)\{const e=\(new PostScriptCompiler\)\.compile\([a-z],[a-z],[a-z]\);if\(e\)return new Function\("src","srcOffset","dest","destOffset",e\)\}/,
      ''
    );
    let jp = read('wasm/openjpeg_nowasm_fallback.js');
    jp = patchOnce(jp, 'export default OpenJPEG;', 'return OpenJPEG;');
    src = patchOnce(
      src,
      /const t=.{0,60}openjpeg_nowasm_fallback\.js.\;let n=null;try\{n=\(await import\([\s\S]{1,100}?t\)\)\.default\(\)/,
      'let n=null;try{n=inkLocalOpenJPEG()'
    );
    src = 'const inkLocalOpenJPEG=(()=>{\n' + jp + '\n})();\n' + src;
    assert.doesNotMatch(src, /\bimport\s*\(/);
    // Chromium's opaque file origin can reject blob module workers. PDF.js registers its own port.
    src = patchOnce(src, 'export{WorkerMessageHandler};', '').replaceAll(
      'import.meta.url',
      'self.location.href'
    );
    src = '"use strict";\n' + src;
  }
  // Deny all unbundled transport paths even when the host page has a relaxed CSP.
  src =
    '/* Modified for the offline InkPdf reader. See the enclosed notices. */\n' +
    "const fetch=()=>Promise.reject(new Error('Offline PDF reader')),XMLHttpRequest=class{constructor(){throw new Error('Offline PDF reader')}};\n" +
    src;
  assert.doesNotMatch(src, /\b(?:Function|eval)\s*\(/);
  assert.doesNotMatch(src, /sourceMappingURL\s*=/);
  return src;
}
const core = buildPdfModule(false),
  worker = buildPdfModule(true);
const packed = { core: gzip(core), worker: gzip(worker) };
for (const [folder, key, pattern] of [
  ['cmaps', 'cMapUrl', /\.bcmap$/],
  ['standard_fonts', 'standardFontDataUrl', /\.(pfb|ttf)$/],
]) {
  for (const name of fs
    .readdirSync(path.join(dir, folder))
    .filter((f) => pattern.test(f))
    .sort()) {
    packed[key + '/' + name] = gzip(fs.readFileSync(path.join(dir, folder, name)));
  }
}
const coreLicense =
  'core-js 3.48.0 (bundled in PDF.js legacy)\nCopyright (c) 2013–2025 Denis Pushkarev (zloirock.ru), 2025–2026 CoreJS Company (core-js.io). All rights reserved.\n\n' +
  'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:\n\n' +
  'The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.\n\n' +
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.\n';
const notices = [
  'InkPdf — offline reader / PDF.js ' +
    version +
    ' (Mozilla Foundation)\n' +
    'Copyright 2024 Mozilla Foundation. https://mozilla.github.io/pdf.js/\n' +
    'Modified locally for offline operation. This build disables dynamic compilation, network transports and remote font loading, bundles the JavaScript OpenJPEG fallback in a classic local worker, and reads CMaps and standard fonts from embedded byte arrays. Both modules are gzip-compressed for local loading. No external services are required.',
  ...[
    ['PDF.js', 'LICENSE'],
    ['Adobe CMaps', 'cmaps/LICENSE'],
    ['Foxit standard fonts', 'standard_fonts/LICENSE_FOXIT'],
    ['Liberation standard fonts', 'standard_fonts/LICENSE_LIBERATION'],
    ['PDF.js OpenJPEG wrapper', 'wasm/LICENSE_PDFJS_OPENJPEG'],
    ['OpenJPEG', 'wasm/LICENSE_OPENJPEG'],
  ].map(([title, rel]) => title + '\n' + read(rel).trim()),
  coreLicense,
].join('\n\n------------------------------------------------------------\n\n');
out('THIRD-PARTY-NOTICES.txt', notices + '\n');
const factory = own('reader.js').replace('module.exports = ', '').trim().replace(/;$/, '');
let result = own('loader.in.js')
  .trim()
  .replace('/*READER*/', () => factory)
  .replace('/*ASSETS*/', () => JSON.stringify(packed));
result = '/*\n' + notices.replace(/\*\//g, '* /') + '\n*/\n' + result + '\n';
assert.doesNotMatch(result, /<\/script|\b(?:Function|eval)\s*\(/i);
out('pdf-reader.js', result);
console.log(
  'Bundled PDF.js',
  version,
  '|',
  Object.keys(packed).length,
  'payloads |',
  Buffer.byteLength(result),
  'bytes'
);

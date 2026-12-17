'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Paper = require('../src/layout/paper');
const PageInk = require('../src/layout/page-ink');
const PenModel = require('../src/layout/model');
const InkTrace = require('../src/lib/trace');
const PenCapture = require('../src/lib/capture');
const Archive = require('../src/lib/archive');
const SheetBands = require('../src/editor/bands');
const makePdfReader = require('../src/pdf/reader');
require('../src/a1/engine');

// A geometric plus sign exercises the complete path pipeline without a real handwriting sample.
const plus = [0, 1].map((axis) =>
  [-1, 1].map((sign) => {
    const point = [0, 0];
    point[axis] = sign * 250;
    return point;
  })
);
const book = { '+': [{ id: '+', p: plus }] };
const source = (file) => fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');

test('the editor starts with an empty library and no manuscript or document assets', () => {
  const html = source('index.html');
  const names = [
    'InkHeadlines',
    'baseBook',
    'manuscript',
    'bundledSheets',
    'photoReferences',
    'glyphPhotos',
    'officialGeometry',
    'officialPdfData',
  ];
  const expected = [{}, {}, [], [], {}, {}, { pages: [] }, ''];
  for (const [i, name] of names.entries()) {
    const match = html.match(new RegExp('const\\s+' + name + '\\s*=\\s*([^;]+);'));
    assert.ok(match, name);
    assert.deepEqual(JSON.parse(match[1]), expected[i], name);
  }
  assert.match(source('editor/worksheets.js'), /const updatedSheets\s*=\s*\[\s*\]/);
  const initialState = vm.runInNewContext(
    'const bundledSheets = [];\n' +
      source('editor/app.js').split('let needsRecovery')[0] +
      '\nJSON.stringify([state.text,state.custom,state.jobs]);',
    { Paper, InkVariation: require('../src/layout/variation'), structuredClone }
  );
  assert.deepEqual(JSON.parse(initialState), ['', {}, []]);
});

test('import normalizes coordinates, removes duplicates and rejects invalid strokes', () => {
  const ctx = vm.createContext({ catalog: {}, PenModel, InkTrace });
  const decode = vm.runInContext(source('editor/library.js') + '\ndecodeOwnLibrary;', ctx);
  const strokes = plus.map((line) => line.map((xy) => xy.map((v) => v + 500)));
  const parsed = decode({ glyphs: { '+': { strokes } } }, 1000);
  assert.equal(parsed.result.length, 1);
  assert.equal(JSON.stringify(parsed.result[0].p), JSON.stringify(plus));
  ctx.catalog = book;
  assert.equal(decode({ inkDeskLibrary: 1, custom: book }).duplicate, 1);
  assert.throws(
    () =>
      decode({
        glyphs: {
          '+': [
            [
              [0, 0],
              [0, NaN],
            ],
          ],
        },
      }),
    /坐标/
  );
  assert.throws(
    () =>
      decode({
        glyphs: {
          '+': [
            [
              [1, 1],
              [1, 1],
            ],
          ],
        },
      }),
    /坐标/
  );
});

test('missing glyphs are counted without treating spaces or line breaks as glyphs', () => {
  assert.deepEqual(Paper.missing('+\n? +\t?', book), [{ c: '?', n: 2 }]);
  assert.equal(Paper.layout('', {}).empty, true);
});

test('fixed settings reproduce the same A4 paths and SVG', () => {
  const render = () => {
    const result = Paper.layout('+ +\n+', book, { head: false, seed: 1 });
    const pg = result.pages[0];
    assert.equal(pg.fit, true);
    assert.equal(pg.penRuns, 6);
    assert.deepEqual(result.missing, []);
    return Paper.svg(pg, result.cfg);
  };
  const svg = render();
  assert.equal(svg, render());
  assert.match(svg, /width="210mm" height="297mm"/);
  assert.equal(globalThis.InkA1Engine.parse(svg).length, 6);
  assert.throws(() => globalThis.InkA1Engine.parse(svg + '<g/>'), /未知图元/);
});

test('a fixed document keeps the supplied page number and omits selected lines', () => {
  const page = {
    number: 3,
    w: 210,
    h: 297,
    rules: [],
    images: [],
    lines: [{ s: '+', x: 20, y: 35, w: 6, size: 6, adv: [6] }],
  };
  const result = PageInk.layout([page], book, { pageFit: 'fit' });
  assert.equal(result.pages[0].number, page.number);
  assert.equal(result.pages[0].penRuns, 2);
  const omit = PageInk.layout([page], book, { pageFit: 'fit' }, { omitted: { [page.number]: [0] } });
  assert.equal(omit.pages[0].penRuns, 0);
});

test('split SVG preserves every stroke and rejects mismatched offsets', () => {
  const result = Paper.layout(Array(14).fill('+').join('\n'), book, { head: false });
  const pg = result.pages[0];
  const bands = SheetBands.gapParts(pg, result.cfg);
  assert.equal(bands.length, 2);
  assert.equal(bands[1].top, bands[0].cut);
  const strokes = bands.flatMap((b) => globalThis.InkA1Engine.parse(b.svg, b.top));
  assert.equal(strokes.length, pg.penRuns);
  assert.throws(() => globalThis.InkA1Engine.parse(bands[1].svg, 0), /对位/);
  const incomplete = Paper.layout('+?', book, { head: false });
  assert.throws(() => SheetBands.gapParts(incomplete.pages[0], incomplete.cfg), /缺字/);
});

test('worksheet calibration maps corners and escapes user-supplied labels', () => {
  const marks = PenCapture.plan.marks;
  const map = PenCapture.project(marks);
  for (const point of marks) assert.deepEqual(map(...point), point);
  const sheet = PenCapture.sheet(['<', '&'], '"');
  assert.match(sheet, /&lt;/);
  assert.match(sheet, /&amp;/);
  assert.match(sheet, /&quot;/);
});

test('ZIP output contains a single UTF-8 entry and a valid directory footer', async () => {
  const blob = await new Archive().file('+.svg', '+').generateAsync();
  const bytes = Buffer.from(await blob.arrayBuffer());
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  assert.equal(bytes.readUInt16LE(6) & 0x800, 0x800);
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50);
  assert.equal(bytes.readUInt16LE(bytes.length - 12), 1);
});

test('invalid PDF input fails before creating a parser or worker', async () => {
  let started = false;
  const reader = makePdfReader(() => {
    started = true;
  });
  await assert.rejects(reader.read(new Uint8Array(32)), /PDF 标识/);
  assert.equal(started, false);
});

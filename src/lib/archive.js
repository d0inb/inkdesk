/* Self-contained UTF-8 ZIP writer. */
class DeskArchive {
  constructor() {
    this.files = [];
  }
  file(name, text) {
    this.files.push([name, text]);
    return this;
  }
  async generateAsync() {
    const encode = new TextEncoder(),
      table = Array.from({ length: 256 }, (_, n) => {
        for (let j = 0; j < 8; j++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
        return n >>> 0;
      });
    const out = [],
      toc = [];
    let offset = 0,
      namesize = 0;
    const date = new Date(),
      tm = (date.getHours() << 11) + (date.getMinutes() << 5) + Math.floor(date.getSeconds() / 2),
      dy = ((date.getFullYear() - 1980) << 9) + ((date.getMonth() + 1) << 5) + date.getDate();
    function mk(n) {
      let a = new Uint8Array(n),
        v = new DataView(a.buffer);
      return { a, u: (p, n) => v.setUint16(p, n, true), d: (p, n) => v.setUint32(p, n, true) };
    }
    for (let [path, s] of this.files) {
      let raw = encode.encode(s),
        name = encode.encode(path),
        crc = -1;
      for (let b of raw) crc = (crc >>> 8) ^ table[(crc ^ b) & 255];
      crc = ~crc >>> 0;
      let def = raw,
        m = 0;
      try {
        let packed = await new Response(
          new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))
        ).arrayBuffer();
        if (packed.byteLength < raw.length) {
          def = new Uint8Array(packed);
          m = 8;
        }
      } catch (e) {}
      let h = mk(30);
      h.d(0, 0x04034b50);
      h.u(4, 20);
      h.u(6, 0x0800);
      h.u(8, m);
      h.u(10, tm);
      h.u(12, dy);
      h.d(14, crc);
      h.d(18, def.length);
      h.d(22, raw.length);
      h.u(26, name.length);
      let t = mk(46);
      t.d(0, 0x02014b50);
      t.u(4, 20);
      t.a.set(h.a.slice(4), 6);
      t.d(42, offset);
      out.push(h.a, name, def);
      toc.push(t.a, name);
      offset += h.a.length + name.length + def.length;
      namesize += 46 + name.length;
    }
    let e = mk(22);
    e.d(0, 0x06054b50);
    e.u(8, this.files.length);
    e.u(10, this.files.length);
    e.d(12, namesize);
    e.d(16, offset);
    return new Blob([...out, ...toc, e.a], { type: 'application/zip' });
  }
}
if (typeof module !== 'undefined' && module.exports) module.exports = DeskArchive;

// Builds the ornament file. No page code in here, so it can also be tested on its own.
const Maker = (() => {
  const enc = new TextEncoder();
  const table = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  const crc32 = (bytes, start = 0) => { let c = ~start; for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 255] ^ (c >>> 8); return ~c >>> 0; };
  const xml = s => s.replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');

  const inside = (x, y, ring) => {
    let hit = false;
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      const [ax, ay, bx, by] = [ring[i], ring[i + 1], ring[j], ring[j + 1]];
      if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) hit = !hit;
    }
    return hit;
  };

  // Places a word on the ornament, shrinking it only if it would not fit. Millimetres.
  function layout(text, slot, glyphs) {
    const letters = [], missing = []; let x = 0, box = [1e9, 1e9, -1e9, -1e9];
    for (const ch of text) {
      const g = glyphs[ch];
      if (!g) { missing.push(ch); continue; }
      for (let i = 0; i < g[1].length; i += 2) {
        box = [Math.min(box[0], g[1][i] + x), Math.min(box[1], g[1][i + 1]), Math.max(box[2], g[1][i] + x), Math.max(box[3], g[1][i + 1])];
      }
      if (g[1].length) letters.push({ g, x });
      x += g[0] + slot.track;
    }
    if (!letters.length) return { letters: [], missing, scale: 1, fits: true };
    const a = slot.rot * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), mx = (box[0] + box[2]) / 2, my = (box[1] + box[3]) / 2;
    const place = k => letters.map(({ g, x }) => {
      const p = [];
      for (let i = 0; i < g[1].length; i += 2) { const u = (g[1][i] + x - mx) * k, v = (g[1][i + 1] - my) * k; p.push(slot.c[0] + u * cos - v * sin, slot.c[1] + u * sin + v * cos); }
      return { p, tri: g[2], edge: g[3] };
    });
    let scale = 1, out, fits = false;
    for (; scale > 0.3; scale -= 0.02) {
      out = place(slot.k * scale);
      if (out.every(l => { for (let i = 0; i < l.p.length; i += 2) if (!inside(l.p[i], l.p[i + 1], slot.region)) return false; return true; })) { fits = true; break; }
    }
    return { letters: out, missing, scale, fits };
  }

  // Turns flat letters into closed solids.
  function solid(letters, [z0, z1]) {
    const v = [], f = [];
    for (const l of letters) {
      const n = l.p.length / 2, o = v.length;
      for (const z of [z0, z1]) for (let i = 0; i < n; i++) v.push([l.p[2 * i], l.p[2 * i + 1], z]);
      for (let i = 0; i < l.tri.length; i += 3) { const [a, b, c] = l.tri.slice(i, i + 3); f.push([o + n + a, o + n + b, o + n + c], [o + c, o + b, o + a]); }
      for (let i = 0; i < l.edge.length; i += 2) { const a = l.edge[i], b = l.edge[i + 1]; f.push([o + a, o + b, o + n + b], [o + a, o + n + b, o + n + a]); }
    }
    return { v, f };
  }

  function zip(entries) {
    const out = [], dir = []; let at = 0;
    const head = (sig, e, extra) => {
      const name = enc.encode(e.name), long = extra ? 46 : 30, d = new DataView(new ArrayBuffer(long)); let p = 0;
      const u16 = n => { d.setUint16(p, n, true); p += 2; }, u32 = n => { d.setUint32(p, n, true); p += 4; };
      u32(sig); if (extra) u16(20); u16(20); u16(0x800); u16(e.method); u16(0); u16(0x5a21); u32(e.crc); u32(e.packed); u32(e.size); u16(name.length); u16(0);
      if (extra) { u16(0); u16(0); u16(0); u32(0); u32(e.at); }
      return [new Uint8Array(d.buffer), name];
    };
    for (const e of entries) { e.at = at; const h = head(0x04034b50, e); for (const c of [...h, ...e.chunks]) { out.push(c); at += c.length; } }
    const start = at;
    for (const e of entries) for (const c of head(0x02014b50, e, true)) { dir.push(c); at += c.length; }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true); end.setUint32(12, at - start, true); end.setUint32(16, start, true);
    return [...out, ...dir, new Uint8Array(end.buffer)];
  }
  const plain = (name, data) => { const b = typeof data === 'string' ? enc.encode(data) : data; return { name, method: 0, crc: crc32(b), packed: b.length, size: b.length, chunks: [b] }; };

  // words: {woman, man, year}; base: the compressed blank ornament; pictures: {path: bytes}
  function build(words, parts, base, pictures = {}) {
    const names = { woman: 'Name - woman', man: 'Name - man', year: 'Year' }; let tail = '', comp = '', conf = '', id = parts.first, faces = parts.baseFaces;
    for (const key of ['woman', 'man', 'year']) {
      const { letters } = layout(words[key], parts.slots[key], parts.glyphs);
      if (!letters.length) continue;
      const { v, f } = solid(letters, parts.slots[key].z), lo = [0, 1, 2].map(i => Math.min(...v.map(p => p[i]))), hi = [0, 1, 2].map(i => Math.max(...v.map(p => p[i]))), c = lo.map((q, i) => +((q + hi[i]) / 2).toFixed(4));
      const hex = n => n.toString(16).padStart(4, '0');
      tail += `  <object id="${id}" p:UUID="${hex(id)}0000-81cb-4c03-9d28-80fed5dfa1dc" type="model">\n   <mesh>\n    <vertices>\n` + v.map(p => `<vertex x="${(p[0] - c[0]).toFixed(5)}" y="${(p[1] - c[1]).toFixed(5)}" z="${(p[2] - c[2]).toFixed(5)}"/>\n`).join('') + '    </vertices>\n    <triangles>\n' + f.map(t => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>\n`).join('') + '    </triangles>\n   </mesh>\n  </object>\n';
      comp += `    <component p:path="/3D/Objects/object_1.model" objectid="${id}" p:UUID="${hex(id - 1)}0000-b206-40ff-9872-83e8017abed1" transform="1 0 0 0 1 0 0 0 1 ${c.join(' ')}"/>\n`;
      conf += `    <part id="${id}" subtype="normal_part">\n      <metadata key="name" value="${names[key]}: ${xml(words[key])}"/>\n      <metadata key="matrix" value="1 0 0 ${c[0]} 0 1 0 ${c[1]} 0 0 1 ${c[2]} 0 0 0 1"/>\n      <metadata key="wall_loops" value="1"/>\n      <metadata key="top_surface_pattern" value="concentric"/>\n      <metadata key="ironing_type" value="top"/>\n      <metadata key="extruder" value="7"/>\n      <mesh_stat face_count="${f.length}" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>\n    </part>\n`;
      faces += f.length; id++;
    }
    const last = enc.encode(tail + ' </resources>\n <build/>\n</model>\n'), chunks = [base.bytes];
    for (let i = 0; i < last.length; i += 65535) { const b = last.subarray(i, i + 65535), n = b.length; chunks.push(new Uint8Array([i + 65535 >= last.length ? 1 : 0, n & 255, n >> 8, ~n & 255, (~n >> 8) & 255]), b); }
    const model = { name: '3D/Objects/object_1.model', method: 8, crc: crc32(last, base.crc), size: base.size + last.length, packed: chunks.reduce((s, c) => s + c.length, 0), chunks };
    const who = [words.man, words.woman].filter(Boolean).join(' and '), title = [who, words.year && 'See you in ' + words.year].filter(Boolean).join(' - ');
    const fill = { COMP: comp, PART: conf, FACES: String(faces), TITLE: xml(title), PLATE: xml(who || 'Ornament') };
    const files = Object.entries(parts.files).map(([n, t]) => plain(n, t.replace(/@@([A-Z]+)@@/g, (_, k) => fill[k])));
    return zip([files[0], ...Object.entries(pictures).map(([n, b]) => plain(n, b)), ...files.slice(1, 4), model, ...files.slice(4)]);
  }
  return { layout, build };
})();
if (typeof module !== 'undefined') module.exports = Maker;

/* A QR code maker (byte mode, medium error correction, versions 1–10: up to 213 bytes), written for Hustl so no outside code is
   needed. Follows the QR standard (ISO/IEC 18004); the steps mirror Project Nayuki's public description. HustlQR.draw(text, canvas). */
(() => {
  'use strict';
  const ECC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];      // error correction codewords per block, medium level
  const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];             // blocks, medium level
  const rawModules = v => { let r = (16 * v + 128) * v + 64; if (v >= 2) { const n = Math.floor(v / 7) + 2; r -= (25 * n - 10) * n - 55; if (v >= 7) r -= 36; } return r; };
  const dataCodewords = v => Math.floor(rawModules(v) / 8) - ECC[v] * BLOCKS[v];
  const alignPos = v => {
    if (v === 1) return [];
    const n = Math.floor(v / 7) + 2, size = v * 4 + 17, step = Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2, out = [6];
    for (let p = size - 7; out.length < n; p -= step) out.splice(1, 0, p);
    return out;
  };
  // Reed–Solomon in GF(2^8) with the polynomial 0x11D
  const mul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; } return z & 255; };
  function divisor(deg) {
    const r = new Array(deg).fill(0); r[deg - 1] = 1; let root = 1;
    for (let i = 0; i < deg; i++) { for (let j = 0; j < deg; j++) { r[j] = mul(r[j], root); if (j + 1 < deg) r[j] ^= r[j + 1]; } root = mul(root, 2); }
    return r;
  }
  function remainder(data, div) {
    const r = new Array(div.length).fill(0);
    for (const b of data) { const f = b ^ r.shift(); r.push(0); div.forEach((c, i) => { r[i] ^= mul(c, f); }); }
    return r;
  }

  function make(text, forceMask = null) {   // (forceMask: for checking against another maker)
    const bytes = [...new TextEncoder().encode(text)];
    let v = 1;
    while (v <= 10 && 4 + 8 + bytes.length * 8 > dataCodewords(v) * 8 - (v >= 10 ? 8 : 0)) v++;
    if (v > 10) throw new Error('too long for a QR code here');
    // the bits: byte mode, length, data, terminator, padding
    const bits = [], put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    put(4, 4); put(bytes.length, v < 10 ? 8 : 16); bytes.forEach(b => put(b, 8));
    const cap = dataCodewords(v) * 8;
    put(0, Math.min(4, cap - bits.length)); put(0, (8 - bits.length % 8) % 8);
    for (let pad = 0xEC; bits.length < cap; pad ^= 0xEC ^ 0x11) put(pad, 8);
    const data = []; for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
    // blocks with error correction, interleaved
    const nb = BLOCKS[v], ec = ECC[v], total = Math.floor(rawModules(v) / 8), short = nb - total % nb, shortLen = Math.floor(total / nb), div = divisor(ec), blocks = [];
    for (let i = 0, k = 0; i < nb; i++) {
      const dat = data.slice(k, k + shortLen - ec + (i < short ? 0 : 1)); k += dat.length;
      const blk = [...dat, ...remainder(dat, div)];
      if (i < short) blk.splice(dat.length, 0, null);
      blocks.push(blk);
    }
    const words = [];
    for (let i = 0; i < blocks[0].length; i++) blocks.forEach((b, j) => { if (i !== shortLen - ec || j >= short) words.push(b[i]); });
    // the grid
    const size = v * 4 + 17, grid = [...Array(size)].map(() => new Array(size).fill(false)), fixed = [...Array(size)].map(() => new Array(size).fill(false));
    const set = (x, y, on) => { grid[y][x] = on; fixed[y][x] = true; };
    for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    const finder = (cx, cy) => { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const x = cx + dx, y = cy + dy, d = Math.max(Math.abs(dx), Math.abs(dy)); if (x >= 0 && x < size && y >= 0 && y < size) set(x, y, d !== 2 && d !== 4); } };
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
    const al = alignPos(v);
    al.forEach((ax, i) => al.forEach((ay, j) => { if ((i === 0 && j === 0) || (i === 0 && j === al.length - 1) || (i === al.length - 1 && j === 0)) return; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }));
    const format = mask => {
      const d = mask; let r = d; for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
      const b = ((d << 10) | r) ^ 0x5412, bit = i => ((b >>> i) & 1) === 1;
      for (let i = 0; i <= 5; i++) set(8, i, bit(i));
      set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
      for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
      for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
      for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
      set(8, size - 8, true);
    };
    format(0);   // reserves those places
    if (v >= 7) {
      let r = v; for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1F25);
      const b = (v << 12) | r;
      for (let i = 0; i < 18; i++) { const on = ((b >>> i) & 1) === 1, a = size - 11 + i % 3, c = Math.floor(i / 3); set(a, c, on); set(c, a, on); }
    }
    // the codewords, in the zigzag
    let i = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
        const x = right - j, up = ((right + 1) & 2) === 0, y = up ? size - 1 - vert : vert;
        if (!fixed[y][x] && i < words.length * 8) { grid[y][x] = ((words[i >>> 3] >>> (7 - (i & 7))) & 1) === 1; i++; }
      }
    }
    // the mask that gives the fewest confusing patterns
    const MASKS = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
      (x, y) => (x * y) % 2 + (x * y) % 3 === 0, (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0];
    const apply = m => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && MASKS[m](x, y)) grid[y][x] = !grid[y][x]; };
    const penalty = () => {
      let p = 0, dark = 0;
      const line = get => { let run = 1, s = 0; for (let k = 1; k < size; k++) { if (get(k) === get(k - 1)) { run++; if (run === 5) s += 3; else if (run > 5) s++; } else run = 1; } return s; };
      for (let k = 0; k < size; k++) { p += line(j => grid[k][j]) + line(j => grid[j][k]); }
      for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) { const c = grid[y][x]; if (c === grid[y][x + 1] && c === grid[y + 1][x] && c === grid[y + 1][x + 1]) p += 3; }
      const pat = [true, false, true, true, true, false, true, false, false, false, false], rev = pat.slice().reverse();
      const has = (get, k) => [pat, rev].some(q => q.every((b, n) => get(k + n) === b));
      for (let y = 0; y < size; y++) for (let x = 0; x + 11 <= size; x++) { if (has(n => grid[y][n], x)) p += 40; if (has(n => grid[n][y], x)) p += 40; }
      grid.forEach(r => r.forEach(c => { if (c) dark++; }));
      p += Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
      return p;
    };
    let best = 0, low = Infinity;
    for (let m = 0; m < 8; m++) { apply(m); format(m); const p = penalty(); if (p < low) { low = p; best = m; } apply(m); }
    if (forceMask !== null) best = forceMask;
    apply(best); format(best);
    return grid;
  }
  // Draws it with a quiet border, in black on white (scanners need the contrast, whatever the theme).
  function draw(text, canvas, px = 8) {
    const grid = make(text), size = grid.length, q = 4, n = (size + q * 2) * px, x = canvas.getContext('2d');
    canvas.width = canvas.height = n;
    x.fillStyle = '#fff'; x.fillRect(0, 0, n, n); x.fillStyle = '#000';
    grid.forEach((row, y) => row.forEach((on, c) => { if (on) x.fillRect((c + q) * px, (y + q) * px, px, px); }));
    return size;
  }
  window.HustlQR = { make, draw };
})();

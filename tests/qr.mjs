// The QR maker (qr.js) against codes made by the Python "qrcode" library for the same text, error level and mask
// (tests/qr-reference.json): every module must match.   Run: node tests/qr.mjs
import fs from 'node:fs';
import vm from 'node:vm';
const ctx = { window: {}, TextEncoder };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('../qr.js', import.meta.url), 'utf8'), ctx);
const ref = JSON.parse(fs.readFileSync(new URL('./qr-reference.json', import.meta.url), 'utf8'));
let failures = 0;
const ok = (c, m) => { console.log(`${c ? '  ✓' : '  ✗'} ${m}`); if (!c) failures++; };
console.log('\n▶ QR codes');
for (const [text, masks] of Object.entries(ref)) {
  const same = masks.every((want, m) => ctx.window.HustlQR.make(text, m).map(r => r.map(c => (c ? 1 : 0)).join('')).join() === want.join());
  ok(same, `${new TextEncoder().encode(text).length} bytes (version ${(masks[0].length - 17) / 4}): identical for all 8 masks`);
}
let threw = false; try { ctx.window.HustlQR.make('z'.repeat(300)); } catch { threw = true; }
ok(threw, 'too long: refused, not a broken code');
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);

import test from 'node:test';
import assert from 'node:assert/strict';
import { accentShades } from '../src/lib.js';

const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const lum = c => { const [r, g, b] = c.map(v => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const tint = (base, over, k) => rgb(base).map((c, i) => c + (rgb(over)[i] - c) * k);

test('whatever colour a business picks, text on it, beside it and on its tint stays readable', () => {
  for (const hex of ['#ea580c', '#1864ab', '#ffd60a', '#ffffff', '#000000', '#22c55e', '#e11d48', '#a78bfa', '#7f7f7f']) {
    const a = accentShades(hex);
    assert.ok(contrast(rgb(a.fill), rgb(a.ink)) >= 4.5, `${hex}: button text`);
    assert.ok(contrast(rgb(a.fgLight), tint('#f6f6f7', a.fill, 0.11)) >= 4.5, `${hex}: light tint`);
    assert.ok(contrast(rgb(a.fgDark), tint('#15151a', a.fill, 0.2)) >= 4.5, `${hex}: dark tint`);
  }
});

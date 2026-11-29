/**
 * Checks that every colour pair the interface actually uses is readable (WCAG contrast) in both displays, reading the real values from
 * client/src/index.css, so a palette edit that hurts readability fails here instead of reaching customers. Run: npm run check:contrast
 */
import fs from 'node:fs';
import path from 'node:path';

const css = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'client', 'src', 'index.css'), 'utf8');
// The rule itself, not the comment above it that also names it.
const split = css.search(/html\[data-display='classic'\]\s*\{/);
if (split < 0) throw new Error("index.css has no html[data-display='classic'] { ... } block");

/** Reads `--ink-800: 13 26 45;` style variables from a piece of the stylesheet. */
function palette(text) {
  const out = { ink: {}, brand: {}, gold: {} };
  for (const m of text.matchAll(/--(ink|brand|gold)-(\d+):\s*(\d+)\s+(\d+)\s+(\d+);/g)) out[m[1]][m[2]] = [Number(m[3]), Number(m[4]), Number(m[5])];
  return out;
}
const themes = { executive: palette(css.slice(0, split)), classic: palette(css.slice(split)) };

const channel = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const WHITE = [255, 255, 255];

// [what it is, foreground, background]. A pair is [scale, step]; 'W' is white. All need 4.5:1, the minimum for normal-size text.
const PAIRS = [
  ['text on white', ['ink', 800], 'W'], ['text on the page', ['ink', 800], ['ink', 50]], ['body text on white', ['ink', 700], 'W'],
  ['secondary text on white', ['ink', 500], 'W'], ['secondary text on the page', ['ink', 500], ['ink', 50]],
  ['muted text on white', ['ink', 400], 'W'], ['muted text on the page', ['ink', 400], ['ink', 50]],
  ['primary button', 'W', ['brand', 700]], ['primary button, hovered', 'W', ['brand', 800]], ['link on white', ['brand', 700], 'W'], ['icon on its tint', ['brand', 700], ['brand', 50]],
  ['gold button', ['ink', 800], ['gold', 400]], ['notice heading', ['gold', 600], ['gold', 50]], ['badge', ['gold', 600], ['gold', 100]], ['notice body', ['ink', 700], ['gold', 50]],
  ['mode banner', ['gold', 300], ['ink', 900]], ['staff menu items', ['ink', 300], ['ink', 800]], ['staff menu on hover', 'W', ['ink', 800]],
  ['hero subtext', ['brand', 200], ['brand', 900]], ['hero labels', ['brand', 300], ['brand', 900]], ['hero highlight', ['gold', 300], ['brand', 900]],
];

let failures = 0;
for (const [name, pal] of Object.entries(themes)) {
  const colour = (x) => (x === 'W' ? WHITE : pal[x[0]][x[1]]);
  const missing = ['ink', 'brand', 'gold'].filter((f) => !Object.keys(pal[f]).length);
  if (missing.length) throw new Error(`${name}: no ${missing.join(', ')} values found in index.css`);
  for (const [label, fg, bg] of PAIRS) {
    const fgc = colour(fg), bgc = colour(bg);
    if (!fgc || !bgc) { console.log(`FAIL  ${name}: ${label} uses a step that is not defined`); failures++; continue; }
    const r = ratio(fgc, bgc);
    if (r < 4.5) { console.log(`FAIL  ${name}: ${label} is ${r.toFixed(2)}:1 (needs 4.5:1)`); failures++; }
  }
}
if (failures) { console.log(`\n${failures} colour pair(s) are hard to read.`); process.exit(1); }
console.log(`[contrast] all ${PAIRS.length} colour pairs are readable in both displays (4.5:1 or better)`);

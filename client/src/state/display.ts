import { useSyncExternalStore } from 'react';

/** The two looks of the interface. Executive is the default; a person's choice is remembered on their own device. */
export type Display = 'classic' | 'executive';
export const DISPLAYS: Array<{ id: Display; label: string; blurb: string }> = [
  { id: 'classic', label: 'Classic', blurb: 'Warm paper, Oxford navy and brass, thin rules' },
  { id: 'executive', label: 'Executive', blurb: 'Deep navy and gold, refined and high-contrast' },
];

const KEY = 'tatmaq.display';
/** What a visitor sees until they choose: the deployment's VITE_DEFAULT_DISPLAY (set at build time), else Executive. */
const configured = document.querySelector('meta[name="default-display"]')?.getAttribute('content');
const DEFAULT: Display = configured === 'classic' || configured === 'executive' ? configured : 'executive';
/** Colour of the phone's browser bar for each display. */
const BAR: Record<Display, string> = { executive: '#0C213F', classic: '#1F3A66' };

const listeners = new Set<() => void>();
const isDisplay = (v: unknown): v is Display => v === 'classic' || v === 'executive';

function read(): Display {
  try {
    const v = localStorage.getItem(KEY);
    return isDisplay(v) ? v : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

let current = read();

function apply(d: Display) {
  document.documentElement.dataset.display = d;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR[d]);
}
apply(current);

export function setDisplay(d: Display) {
  current = d;
  try { localStorage.setItem(KEY, d); } catch { /* private mode: the choice lasts for this visit only */ }
  apply(d);
  listeners.forEach((l) => l());
}

// Another tab changed it.
window.addEventListener('storage', (e) => {
  if (e.key !== KEY) return;
  current = read();
  apply(current);
  listeners.forEach((l) => l());
});

export function useDisplay(): Display {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => current, () => DEFAULT);
}

/** Reads the active display's colours from the stylesheet, for charts, whose colours are attributes and cannot use CSS variables. */
export function useThemeColors() {
  useDisplay(); // re-read when the display changes
  const css = getComputedStyle(document.documentElement);
  const rgb = (name: string) => `rgb(${css.getPropertyValue(`--${name}`).trim().split(/\s+/).join(' ')})`;
  return { brand: rgb('brand-600'), brandLight: rgb('brand-300'), navy: rgb('ink-700'), gold: rgb('gold-400'), grid: rgb('ink-100'), cursor: rgb('ink-50') };
}

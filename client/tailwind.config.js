import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

/** One colour scale whose values live in CSS variables (see index.css), so the Classic and Executive displays can swap them. */
const scale = (name, steps) => Object.fromEntries(steps.map((s) => [s, `rgb(var(--${name}-${s}) / <alpha-value>)`]));

/** @type {import('tailwindcss').Config} */
export default {
  content: [here('./index.html'), here('./src/**/*.{ts,tsx}')],
  theme: {
    extend: {
      fontFamily: { sans: ['var(--font-sans)'], display: ['var(--font-display)'] },
      colors: {
        ink: { DEFAULT: 'rgb(var(--ink-800) / <alpha-value>)', ...scale('ink', [900, 800, 700, 600, 500, 400, 300, 200, 100, 50]) },
        brand: scale('brand', [50, 100, 200, 300, 400, 500, 600, 700, 800, 900]),
        gold: scale('gold', [50, 100, 200, 300, 400, 500, 600]),
      },
      borderRadius: { sm: 'var(--r-sm)', DEFAULT: 'var(--r-md)', md: 'var(--r-md)', lg: 'var(--r-lg)', xl: 'var(--r-xl)', '2xl': 'var(--r-2xl)', '3xl': 'var(--r-3xl)' },
      boxShadow: { card: 'var(--shadow-card)', pop: 'var(--shadow-pop)' },
      keyframes: { fade: { from: { opacity: 0, transform: 'translateY(6px)' }, to: { opacity: 1, transform: 'none' } } },
      animation: { fade: 'fade .25s ease-out both' },
    },
  },
  plugins: [],
};

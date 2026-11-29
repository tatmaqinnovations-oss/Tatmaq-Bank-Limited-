import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

/** @type {import('tailwindcss').Config} */
export default {
  content: [here('./index.html'), here('./src/**/*.{ts,tsx}')],
  theme: {
    extend: {
      fontFamily: { sans: ['"Inter Variable"', 'Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'] },
      colors: {
        ink: { DEFAULT: '#0E1B2C', 900: '#0A1320', 800: '#0E1B2C', 700: '#16273D', 600: '#233750', 500: '#3B4F6B', 400: '#64748B', 300: '#94A3B8', 200: '#CBD5E1', 100: '#E2E8F0', 50: '#F1F5F9' },
        brand: { 50: '#EEFBF8', 100: '#D3F5EE', 200: '#A9EADF', 300: '#72D9CA', 400: '#3FC1B1', 500: '#1FA595', 600: '#138479', 700: '#0F6A62', 800: '#0E544F', 900: '#0C4541' },
        gold: { 50: '#FFF9EB', 100: '#FEEFC8', 200: '#FCDD92', 300: '#F8C657', 400: '#F5B83D', 500: '#E59A14', 600: '#C77A0C' },
      },
      boxShadow: { card: '0 1px 2px rgba(14,27,44,.04), 0 8px 24px -12px rgba(14,27,44,.12)', pop: '0 12px 40px -12px rgba(14,27,44,.35)' },
      keyframes: { fade: { from: { opacity: 0, transform: 'translateY(6px)' }, to: { opacity: 1, transform: 'none' } } },
      animation: { fade: 'fade .25s ease-out both' },
    },
  },
  plugins: [],
};

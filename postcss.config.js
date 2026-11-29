import { fileURLToPath } from 'node:url';

// Vite runs from the repository root, so Tailwind must be told where its config lives.
export default {
  plugins: { tailwindcss: { config: fileURLToPath(new URL('./tailwind.config.js', import.meta.url)) }, autoprefixer: {} },
};

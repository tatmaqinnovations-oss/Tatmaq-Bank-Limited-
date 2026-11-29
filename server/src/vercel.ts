import { createApp } from './app';

/** The serverless entry point. scripts/build-api.mjs bundles this file, and everything it imports, into api/index.mjs. vercel.json rewrites every /api/... request to it. */
export default createApp();

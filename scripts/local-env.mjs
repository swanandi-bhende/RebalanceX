#!/usr/bin/env node
/**
 * Retired. This script used to overwrite the root `.env`, including the Base Sepolia keeper keys,
 * with public Anvil development keys. It now refuses to run so that cannot happen again.
 *
 * Start the application with `npm run web`, `npm run api`, `npm run indexer` and `npm run keepers`.
 * Those commands overlay the existing Base Sepolia deployment without writing `.env`.
 */
console.error(
  "scripts/local-env.mjs is retired. It would replace keeper keys and point the app at Anvil. Use npm run web, api, indexer and keepers instead.",
);
process.exit(1);

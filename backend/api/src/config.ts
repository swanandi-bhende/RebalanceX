import {loadChainConfig} from "@rebalancex/shared";

/** The API and indexer share one configuration loader, so they always agree on the deployment. */
export const config = loadChainConfig({pollEnv: "API_POLL_MS"});

export const stateFile = config.stateFile;
export const healthFile = `${config.stateFile.replace(/[^/]+$/, "")}indexer-health.json`;

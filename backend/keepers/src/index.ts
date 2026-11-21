import {KeeperAgent} from "./agent.js";
import {AGENT_NAMES, loadAgentConfig, type AgentName} from "./config.js";
import {alphaStrategy} from "./strategies/alpha.js";
import {betaStrategy} from "./strategies/beta.js";
import {gammaStrategy} from "./strategies/gamma.js";
import type {Strategy} from "./strategy.js";

const STRATEGIES: Record<AgentName, Strategy> = {
  alpha: alphaStrategy,
  beta: betaStrategy,
  gamma: gammaStrategy,
};

function selectedAgents(): AgentName[] {
  const argument = process.argv[2];
  if (!argument || argument === "all") return [...AGENT_NAMES];
  if (!AGENT_NAMES.includes(argument as AgentName)) {
    throw new Error(`unknown agent "${argument}" — expected one of ${AGENT_NAMES.join(", ")} or "all"`);
  }
  return [argument as AgentName];
}

async function main(): Promise<void> {
  const requested = selectedAgents();
  const agents: KeeperAgent[] = [];

  for (const name of requested) {
    try {
      agents.push(new KeeperAgent(loadAgentConfig(name), STRATEGIES[name]));
    } catch (error) {
      console.warn(`[keepers] ${name} not started: ${(error as Error).message}`);
    }
  }

  if (agents.length === 0) {
    console.error("[keepers] no agent could start — check the KEEPER_* keys and contract addresses in .env");
    process.exitCode = 1;
    return;
  }

  console.log(`[keepers] running ${agents.map((agent) => agent.name).join(", ")}`);
  for (const agent of agents) void agent.start();

  const shutdown = () => {
    for (const agent of agents) agent.stop();
    setTimeout(() => process.exit(0), 250);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  console.error("[keepers] fatal:", error);
  process.exitCode = 1;
});

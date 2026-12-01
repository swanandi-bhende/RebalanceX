import {KeeperAgent} from "./agent.js";
import {
  AGENT_NAMES,
  PORTFOLIO_AGENT_NAMES,
  loadAgentConfig,
  loadPortfolioAgentConfig,
  type AgentName,
  type PortfolioAgentName,
} from "./config.js";
import {PortfolioKeeperAgent} from "./portfolio/agent.js";
import {createPortfolioKeeper} from "./portfolio/sdk.js";
import {alphaStrategy} from "./strategies/alpha.js";
import {betaStrategy} from "./strategies/beta.js";
import {gammaStrategy} from "./strategies/gamma.js";
import type {Strategy} from "./strategy.js";

const STRATEGIES: Record<AgentName, Strategy> = {
  alpha: alphaStrategy,
  beta: betaStrategy,
  gamma: gammaStrategy,
};

interface Selection {
  v1: AgentName[];
  portfolio: PortfolioAgentName[];
}

/**
 * CLI surface:
 *   all                 → the three V1 agents plus the three portfolio agents (portfolio rules optional)
 *   v1                  → the three V1 agents only
 *   alpha|beta|gamma    → one V1 agent
 *   portfolio           → the three portfolio agents
 *   portfolio-alpha|portfolio-beta|portfolio-gamma → one portfolio agent
 */
function selectedAgents(): Selection {
  const argument = process.argv[2];
  if (!argument || argument === "all") {
    return {v1: [...AGENT_NAMES], portfolio: [...PORTFOLIO_AGENT_NAMES]};
  }
  if (argument === "v1") {
    return {v1: [...AGENT_NAMES], portfolio: []};
  }
  if (AGENT_NAMES.includes(argument as AgentName)) {
    return {v1: [argument as AgentName], portfolio: []};
  }
  if (argument === "portfolio") {
    return {v1: [], portfolio: [...PORTFOLIO_AGENT_NAMES]};
  }
  if (PORTFOLIO_AGENT_NAMES.includes(argument as PortfolioAgentName)) {
    return {v1: [], portfolio: [argument as PortfolioAgentName]};
  }
  throw new Error(
    `unknown agent "${argument}" — expected one of ${[...AGENT_NAMES, ...PORTFOLIO_AGENT_NAMES].join(", ")}, portfolio or all`,
  );
}

async function main(): Promise<void> {
  const requested = selectedAgents();
  const agents: KeeperAgent[] = [];
  const portfolioAgents: PortfolioKeeperAgent[] = [];

  for (const name of requested.v1) {
    try {
      agents.push(new KeeperAgent(loadAgentConfig(name), STRATEGIES[name]));
    } catch (error) {
      console.warn(`[keepers] ${name} not started: ${(error as Error).message}`);
    }
  }

  for (const name of requested.portfolio) {
    try {
      const config = loadPortfolioAgentConfig(name);
      const keeper = createPortfolioKeeper({
        rpcUrl: config.rpcUrl,
        chainId: config.chainId,
        privateKey: config.privateKey,
        addresses: config.addresses,
        startBlock: config.startBlock,
        reward: config.reward,
        agentName: name,
      });
      portfolioAgents.push(new PortfolioKeeperAgent(keeper, config.pollMs));
    } catch (error) {
      console.warn(`[keepers] ${name} not started: ${(error as Error).message}`);
    }
  }

  if (agents.length === 0 && portfolioAgents.length === 0) {
    console.error("[keepers] no agent could start — check the KEEPER_* keys and contract addresses in .env");
    process.exitCode = 1;
    return;
  }

  const running = [...agents.map((agent) => agent.name), ...portfolioAgents.map((agent) => agent.name)];
  console.log(`[keepers] running ${running.join(", ")}`);
  for (const agent of agents) void agent.start();
  for (const agent of portfolioAgents) void agent.start();

  const shutdown = () => {
    for (const agent of agents) agent.stop();
    for (const agent of portfolioAgents) agent.stop();
    setTimeout(() => process.exit(0), 250);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  console.error("[keepers] fatal:", error);
  process.exitCode = 1;
});

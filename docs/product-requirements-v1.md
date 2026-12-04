<!-- Historical requirements: the product decisions this file records, not a description of what is deployed today. Current behavior and limits are in architecture.md and product-capability-matrix.md. -->

PRODUCT REQUIREMENTS DOCUMENT
RebalanceX
A Permissionless Marketplace for Active Liquidity Management on Uniswap v4
Version 1.1  |  Hookathon-Ready Specification  |  UHI11 Hookathon MVP  |  Updated 19 November 2026
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Primary protocol
	Uniswap v4
	Contracts
	Solidity / Foundry
	Frontend
	Next.js / React / TypeScript
	Wallet integration
	wagmi / viem
	Keeper agents
	Node.js / TypeScript
	Position management
	Uniswap v4 PositionManager
	________________


Contents
1. Executive Summary
	18. Error Handling and User Messages
	2. Product Background and Existing System
	19. Functional Requirements
	3. Problem Statement
	20. Non-Functional Requirements
	4. Product Vision and Goals
	21. Testing Strategy
	5. Target Users and Personas
	22. Acceptance Criteria
	6. Product Scope and Priorities
	23. Demo Requirements
	7. Core Product Concepts
	24. Deployment and Environment Requirements
	8. Main Product Workflows
	25. Analytics and Monitoring
	9. Product Rules and Business Logic
	26. Product Limitations and Explicit Decisions
	10. Technical Architecture
	27. Risks and Mitigation Plan
	11. Uniswap v4 Integration Requirements
	28. Development Roadmap
	12. Smart Contract Requirements
	29. Repository Structure Proposal
	13. Keeper Agent Requirements
	30. Success Metrics
	14. Frontend Requirements
	31. Future Roadmap
	15. Backend and Indexer Requirements
	32. Final Product Definition
	16. Data Model Summary
	33. Important Technical References
	17. Security and Threat Model
	

	34. Hookathon Context and UHI11 Positioning
	

	35. Hookathon Binary Qualifications and Submission Gates
	

	36. Weighted Judging Rubric and Evidence Plan
	

	37. Mandatory Demo and Video Specification
	

	38. README, Partner Integration, and Code Provenance
	

	39. Final Submission Package and Event Operations
	

	40. Hookathon Go/No-Go Release Checklist
	

	41. Updated Final Product Definition
	

	________________


Document purpose and implementation note
This PRD uses the attached RWAComply V2 PRD as its structural reference: executive summary, problem statement, product goals, personas, scope, concepts, workflows, contract requirements, frontend/backend requirements, security, testing, acceptance criteria, demo, deployment, roadmap, and technical references. The domain-specific requirements below are newly defined for RebalanceX.
This is an implementation-oriented product specification and Hookathon submission plan, not a security audit or a guarantee of production safety. It incorporates the Hookathon eligibility gates and weighted judging rubric supplied by the team. Before implementation, confirm deployed Uniswap v4 addresses on the selected network and test the exact PositionManager action sequence against pinned versions of v4-core and v4-periphery.
Critical architecture rule: a Uniswap v4 hook is called by the PoolManager during pool lifecycle operations. It does not wake itself up, monitor markets continuously, or independently initiate a rebalance. External keeper agents detect conditions and submit transactions. RebalanceX contracts validate the mandate and proposal, and a vault/strategy contract calls Uniswap v4's PositionManager to perform the position changes.
Critical Hookathon rule: RebalanceX must ship a valid, functioning Uniswap v4 hook as a core part of the project. A polished keeper marketplace or frontend without a valid hook does not satisfy the binary qualification. The release will include both Foundry test coverage and an interactive frontend, although the supplied rules allow either one.
1. Executive Summary
1.1 What is RebalanceX?
RebalanceX is a permissionless marketplace for active liquidity management on Uniswap v4. Liquidity providers (LPs) define risk mandates for their concentrated liquidity positions. Independent keepers monitor pool conditions, submit proposals for new liquidity ranges, and compete to have their strategies selected. RebalanceX evaluates proposals against the LP's rules, authorizes a compliant rebalance, pays the selected keeper after successful execution, and records keeper performance onchain.
Rather than requiring an LP to trust one automated bot or manually reposition liquidity, RebalanceX creates an open market for liquidity-management decisions.
1.2 The problem
Concentrated liquidity is capital efficient because LPs choose a bounded price range in which their liquidity is active. That efficiency creates an ongoing management task: as the market price moves, a position can approach or leave its selected range. An LP may need to remove liquidity, collect the position's accrued fees, choose a new range, and add liquidity again.
This creates several problems:
* Active management requires monitoring and timely transaction execution.
* Many LPs do not want to run their own bots or maintain infrastructure.
* An LP using one automation provider has limited choice over strategy and execution quality.
* Centralized managers can become operational dependencies and may not provide transparent, comparable performance records.
* A manager needs bounded authority. An LP should not have to grant an agent unrestricted control over funds just to reposition a range.
1.3 The solution
RebalanceX separates the process into four roles:
1. LP: creates or deposits a supported v4 position into a RebalanceX vault and defines a management mandate.
2. Keeper: independently monitors the pool, identifies when a rebalance condition is met, and submits a proposed tick range and execution terms.
3. RebalanceX Coordinator: validates each proposal, calculates a deterministic score, selects the best eligible proposal, and records the outcome.
4. Position Vault and Hook: execute the selected range migration through Uniswap v4's PositionManager while the hook enforces approved liquidity-management conditions.
The protocol rewards successful keepers and maintains an onchain record of completed and missed commitments.
1.4 Product promise
LPs define the rules. Keepers compete to manage the range. RebalanceX enforces the mandate and records the result.
1.5 What RebalanceX is not
RebalanceX is not:
* A new AMM or replacement for Uniswap v4.
* A swap aggregator or a UniswapX order-flow auction.
* A guarantee of yield, fee income, or impermanent-loss protection.
* An autonomous AI investment adviser.
* A system that predicts future prices with certainty.
* A hook that independently starts keeper transactions.
* A production-ready vault with audited custody guarantees in its hackathon MVP.
* A universal manager for every Uniswap v4 pool, token, or position type.
1.6 Target outcome
The MVP must demonstrate one complete, verifiable lifecycle:
1. An LP connects a wallet and creates a RebalanceX mandate.
2. The LP deposits tokens and creates a position in a supported Uniswap v4 pool through a RebalanceX vault.
3. The LP configures range width, price-deviation, slippage, keeper reward, cooldown, and execution limits.
4. A keeper monitor detects that the configured rebalance trigger has been reached.
5. Three independent demo keeper agents submit different candidate ranges and reward requests.
6. The coordinator rejects any proposal outside the LP's limits and scores valid proposals deterministically.
7. The selected keeper executes the approved rebalance through the vault and PositionManager.
8. The hook validates the liquidity modification against the active mandate and execution context.
9. The old position is replaced by a new range, the new position state is recorded, and the keeper receives its reward.
10. The dashboard displays the old and new ranges, the selected proposal, the score breakdown, transaction hash, and updated keeper reputation.
The central demo must show an actual Uniswap v4 position change, not only simulated UI state.
2. Product Background and Existing System
2.1 Uniswap v4 context
Uniswap v4 uses a singleton PoolManager and allows a pool to attach a hook that can execute custom logic at selected lifecycle points. Liquidity modification callbacks include beforeAddLiquidity, afterAddLiquidity, beforeRemoveLiquidity, and afterRemoveLiquidity. Hooks are optional and their permissions are encoded in the hook address. A hook is associated with a pool when the pool is initialized; it cannot simply be added to an already initialized pool later.
Uniswap v4 positions are managed through the PositionManager's command-based interface. Integrators encode actions such as minting, increasing, decreasing, and resolving token deltas, then call modifyLiquidities().
2.2 RebalanceX relationship to Uniswap v4
RebalanceX uses three distinct v4 integration points:
Uniswap component
	RebalanceX use
	PoolManager
	Authoritative execution layer for the pool and its liquidity state.
	RebalanceXHook
	Validates supported additions/removals against an authorized mandate and active execution context.
	PositionManager
	Performs actual liquidity position mint/decrease/modify actions.
	StateView
	Lets keepers, frontend, and analytics read pool state without making an onchain transaction.
	StateLibrary
	Used by onchain contracts when a transaction-time pool-state read is required.
	

2.3 Important implementation decision: controlled vault positions
For the first release, a RebalanceX PositionVault is created per LP mandate. The vault holds the PositionManager NFT and is the position owner. The LP explicitly deposits the supported token amounts into the vault, and the vault mints the v4 position to itself. Only the vault's guarded execution path can modify that position. The LP remains the economic owner recorded in the vault and can exit through the vault's withdrawal process.
This approach is deliberately narrower than allowing arbitrary existing PositionManager NFTs and arbitrary operator approvals. It gives the MVP a well-defined authority boundary and avoids a keeper directly handling LP funds. It is still a custody-bearing smart-contract design: the LP must understand that the vault contract controls the position NFT while the mandate is active. The exit path, owner permissions, and asset destinations are security-critical and require tests.
Support for existing externally-held v4 position NFTs, shared vaults, and delegated non-custodial position management is outside the first release.
3. Problem Statement
3.1 Primary problem
LPs who use concentrated liquidity must continuously decide when and how to reposition their liquidity. Rebalancing requires a combination of monitoring, strategy selection, and onchain execution. Many LPs do not want to perform these tasks themselves, but relying on a single manager limits competition and makes it difficult to compare strategy performance.
3.2 Problems RebalanceX addresses
Problem 1 — Monitoring burden LPs must watch prices and position boundaries. Solution: Keeper agents monitor pool events and current pool state, then identify mandates whose triggers have been met.
Problem 2 — Single-manager dependency An LP may rely on one bot or service. Solution: Multiple independent keepers can submit proposals for the same mandate.
Problem 3 — Unbounded manager authority A manager may need permission to modify a position, but an LP should not give it unrestricted authority over funds. Solution: Keepers submit proposals; a protocol-controlled vault executes only a selected, mandate-compliant plan. Keepers do not receive LP principal.
Problem 4 — Opaque strategy selection An LP may not know why one manager's proposal was chosen. Solution: The coordinator exposes proposal terms, eligibility checks, score components, and the selection result.
Problem 5 — Weak accountability A manager's record may be difficult to verify. Solution: Successful executions, rewards, expired commitments, and reputation changes are recorded onchain.
Problem 6 — Hook used for the wrong job A hook alone cannot monitor the market or initiate transactions. Solution: RebalanceX uses offchain keepers for monitoring and transaction initiation, PositionManager for position operations, and the hook for lifecycle enforcement.
3.3 What is not solved in the MVP?
The MVP does not guarantee:
* Positive LP returns or higher fee income.
* Lower impermanent loss.
* Manipulation-resistant price discovery across all market conditions.
* A perfect estimate of future volatility or future price direction.
* Cross-chain position management.
* Management of arbitrary external v4 positions.
* Management of multiple positions as one portfolio.
* Automated management for every hook type or every token standard.
* Complete decentralization of keeper monitoring infrastructure.
* Production-grade economic security of the selected stake token.
4. Product Vision and Goals
4.1 Vision
Make active liquidity management an open, competitive, and rule-bound service that any eligible keeper can provide to Uniswap v4 LPs.
4.2 Primary goals
1. Allow an LP to create a position and define a clear management mandate.
2. Allow permissionless keepers to register and submit competing proposals.
3. Evaluate proposals using transparent, deterministic, onchain rules.
4. Ensure that only a selected and mandate-compliant proposal can modify a managed position.
5. Execute a real range migration through the Uniswap v4 PositionManager.
6. Use a Uniswap v4 hook to enforce the supported liquidity-modification path.
7. Reward the selected keeper after successful execution.
8. Record keeper performance and objectively verifiable non-performance.
9. Give LPs visibility into current position state, proposals, history, and manager reputation.
4.3 Secondary goals
* Provide a simple keeper SDK or documented proposal interface.
* Display fee accrual and position activity where data is available.
* Support multiple keeper strategy profiles in the demo.
* Prepare the architecture for future automation providers such as event-driven networks.
* Make the protocol modular enough to support additional pool configurations later.
4.4 Non-goals for the first release
The MVP will not attempt to build:
* Cross-pool portfolio optimisation.
* Cross-chain liquidity management.
* A generic strategy marketplace with arbitrary executable code.
* Leveraged or borrowed liquidity strategies.
* Tokenised vault shares or ERC-4626 accounting.
* Automated swap routing for every possible token pair.
* Predictive ML models or unverified AI recommendations.
* A production oracle network.
* A full keeper DAO or governance token.
* A universal staking/reputation identity system across chains.
5. Target Users and Personas
5.1 Persona A — Liquidity Provider (LP)
Example: Alice provides liquidity to an ETH/USDC v4 pool.
Needs:
* Create a position without manually managing every range change.
* Define an acceptable range width and risk boundary.
* Set slippage and maximum keeper reward limits.
* Compare proposals from multiple keepers.
* Know which keeper was selected and why.
* Retain an emergency exit path.
* View position history, keeper performance, and transaction hashes.
Expected experience: Alice creates a mandate, deposits assets into a vault, and allows eligible keepers to propose a new range within her limits. The protocol performs only the actions permitted by the mandate.
5.2 Persona B — Keeper / Liquidity Manager
Example: A bot operator running a strategy that prefers wider ranges during volatile periods.
Needs:
* Register and stake collateral.
* Discover mandates open for proposals.
* Read pool and position state.
* Submit a proposed tick range and execution terms.
* See proposal eligibility and scoring feedback.
* Execute selected proposals reliably.
* Build a verifiable reputation and earn rewards.
Expected experience: The keeper runs an independent monitoring process, submits a proposal onchain, and is paid only after a valid execution completes.
5.3 Persona C — Protocol Administrator / Maintainer
Needs:
* Configure supported PoolManager and PositionManager addresses.
* Set or rotate protocol-level configuration.
* Pause new mandates or execution in an emergency.
* Monitor failed execution, keeper expiry, and hook rejections.
* Maintain deployment addresses and version compatibility.
Expected experience: The administrator can pause new activity and upgrade operational settings without being able to redirect LP assets arbitrarily.
5.4 Persona D — Integrator / Developer
Needs:
* Understand how a pool is configured with the hook.
* Create a supported vault or connect a keeper agent.
* Submit proposals without relying on RebalanceX's hosted frontend.
* Read public mandate, proposal, and keeper data.
Expected experience: An external developer can operate a keeper or build a frontend using the documented contracts and events.
6. Product Scope and Priorities
Priority definitions: P0 is essential for the showcase; P1 is useful but can follow the core demo; P2 is optional or future scope.
Feature
	Priority
	Wallet connection
	P0
	One supported Uniswap v4 pool with RebalanceX hook
	P0
	LP mandate creation
	P0
	PositionVault deployment and token deposit
	P0
	Mint a real PositionManager position to the vault
	P0
	Mandate constraints: min/max width, center deviation, slippage, max reward, cooldown
	P0
	Keeper registration and minimum stake
	P0
	Keeper discovery of open mandates
	P0
	Three independent demo keeper agents
	P0
	Onchain proposal submission
	P0
	Onchain proposal validation and deterministic scoring
	P0
	Proposal selection/finalization
	P0
	Position migration through PositionManager.modifyLiquidities()
	P0
	Hook validation of authorized add/remove liquidity
	P0
	Successful execution event and keeper reward
	P0
	Onchain keeper execution record/reputation
	P0
	LP dashboard with before/after range
	P0
	Emergency LP exit
	P0
	Missed-execution penalty after objectively verifiable expiry
	P1; implement only after P0 execution works
	Real-time event indexer and keeper leaderboard
	P1
	Keeper SDK / public API
	P1
	Multiple pools
	P1
	Strategy templates (conservative/balanced/efficient)
	P1
	Reactive/event-driven automation
	P2
	Commit-reveal proposal submission
	P2
	TWAP/oracle-aware strategy evaluation
	P2
	Cross-pool portfolio optimisation
	P2
	Existing externally-held position NFT support
	P2
	Valid RebalanceXHook deployed to a mined address with matching permission bits
	P0
	Public GitHub repository on the correct final branch
	P0
	Foundry unit/integration tests for the actual hook and PoolManager path
	P0
	Interactive frontend for LP mandate creation and keeper competition
	P0
	README with exact partner integration code locations or “No partner integrations”
	P0
	Code provenance and attribution record
	P0
	Human-narrated demo video, maximum five minutes, no AI voice
	P0
	Hookathon Project ID and submission checklist
	P0
	

Scope rule: a working position lifecycle and actual onchain rebalance take precedence over advanced keeper economics, analytics, multiple pools, or external automation integrations.
7. Core Product Concepts
7.1 Position
A Uniswap v4 concentrated liquidity position represented by a PositionManager NFT. For the MVP, the NFT is minted to and held by a dedicated RebalanceX PositionVault.
7.2 PositionVault
A smart contract created for one LP mandate. It holds the PositionManager NFT and the LP assets associated with the position. It exposes only controlled functions for initial position creation, approved rebalancing, emergency exit, and withdrawal to the LP.
7.3 Management mandate
An LP-defined policy that determines what keepers are allowed to propose and what the vault is allowed to execute. The mandate is stored onchain and includes:
* LP owner address.
* Vault address and position token ID.
* Pool ID / PoolKey reference.
* Target range width in ticks.
* Minimum and maximum permitted range width.
* Maximum center deviation from the reference tick.
* Whether the new range must contain the current tick.
* Rebalance trigger buffer near the existing range boundary.
* Maximum allowed tick movement between proposal and execution.
* Maximum slippage / minimum amounts out for the decrease operation.
* Maximum token amounts required for the new position.
* Maximum keeper reward.
* Rebalance cooldown and proposal window.
* Mandate status and version.
7.4 Keeper
An independent operator that monitors positions, evaluates market conditions, and submits proposals. A keeper is identified by its wallet address and is required to stake a minimum amount of the configured bond token.
7.5 Rebalance trigger
A condition that makes it reasonable to solicit new range proposals. The MVP trigger is deterministic: the current tick moves within a configured buffer of a position boundary or moves outside the current range. The keeper agent can detect this offchain, but the coordinator rechecks the relevant current-state conditions before opening/finalizing/executing a round.
7.6 Rebalance round
A time-bounded proposal period for one mandate. A round contains a reference tick, proposal deadline, proposal list, selected proposal, and execution deadline.
7.7 Proposal
A keeper's suggested new range and execution terms. It includes:
* Mandate ID and round ID.
* Keeper address.
* Proposed tickLower and tickUpper.
* Reference tick observed by the keeper.
* Maximum acceptable tick drift at execution.
* Requested reward.
* Proposal expiry.
* Optional short strategy metadata hash or URI.
Only numeric, enforceable values are authoritative. Free-form keeper descriptions are informational and must not affect execution permissions.
7.8 Proposal score
A deterministic integer score calculated from mandate-defined objectives. Lower scores are better. A proposal that violates a hard constraint is rejected before scoring.
7.9 Rebalance execution
A transaction initiated by the selected keeper through the coordinator. The coordinator validates the selected proposal and asks the PositionVault to decrease the old position and mint the new range through the PositionManager. The selected keeper cannot choose arbitrary token recipients.
7.10 Keeper reputation
An onchain record of proposals, successful executions, execution expiries, rewards earned, and any objectively verified penalties. Reputation is based on measurable contract events, not self-reported APR or profit claims.
8. Main Product Workflows
8.1 Workflow A — LP creates a managed position
Actor: LP Preconditions: Wallet connected; supported pool and hook are deployed; supported test tokens are available.
1. LP opens RebalanceX and connects a wallet.
2. LP selects a supported v4 pool.
3. LP selects Create managed position.
4. LP enters the token amounts to deposit.
5. LP configures the mandate: target width, min/max width, maximum center offset, trigger buffer, max tick drift, slippage, maximum keeper reward, cooldown, and expiry.
6. Frontend previews the mandate and explains that the vault will hold the position NFT during management.
7. LP approves the vault/factory flow to use the required token amounts.
8. LP confirms the transaction.
9. A PositionVault is deployed or initialized for the LP.
10. The vault calls the PositionManager to mint a position using an encoded action sequence.
11. The PositionManager NFT is minted to the vault.
12. The mandate registry stores the vault, pool, token ID, owner, constraints, and active status.
13. The UI displays the initial range, current tick, deposited amounts, and mandate status.
Expected result: The LP has one active managed v4 position with explicit constraints and an exit path.
Failure cases: Unsupported pool; wrong hook; invalid tick spacing; zero or insufficient token amounts; token approval failure; invalid mandate; expired mandate; PositionManager call failure; vault deployment failure.
8.2 Workflow B — Keeper registers
Actor: Keeper
1. Keeper connects a wallet to the keeper dashboard or calls the contract directly.
2. Keeper approves the configured bond token.
3. Keeper calls registerKeeper() and deposits at least the minimum stake.
4. KeeperRegistry records the keeper as active.
5. Frontend displays stake, registration status, and performance counters.
Expected result: Keeper can discover and submit proposals for eligible mandates.
8.3 Workflow C — Keeper monitoring detects a trigger
Actor: Keeper agent
1. Keeper agent loads active mandates from the contract or indexer.
2. It reads pool state and tick information from Uniswap v4 StateView.
3. It reads each mandate's current range and trigger settings.
4. It detects a tick movement into the configured trigger buffer or outside the existing range.
5. It submits or prompts the opening of a rebalance round.
6. The coordinator rechecks the trigger using the current pool state before accepting the round.
7. The round enters OPEN status with a reference tick and proposal deadline.
Expected result: Eligible keepers can submit proposals for that mandate.
Important: the keeper process performs monitoring. The hook does not run on a timer and does not initiate this workflow.
8.4 Workflow D — Multiple keepers submit competing proposals
Actor: Registered keepers
1. Keeper A reads the mandate and current pool state.
2. Keeper A computes a candidate range based on its strategy profile.
3. Keeper A submits tickLower, tickUpper, reference tick, requested reward, and expiry.
4. Keeper B and Keeper C repeat independently.
5. The coordinator validates each proposal against hard mandate constraints.
6. Valid proposals are stored onchain and visible on the LP dashboard.
7. Invalid proposals are rejected with a specific error.
Expected result: The round has multiple verifiable candidate strategies.
8.5 Workflow E — Protocol scores and selects a proposal
Actor: Anyone can call the finalization function after the proposal window closes.
1. The proposal window closes.
2. The coordinator reads all eligible proposals for the round.
3. It rechecks the mandate version and reference tick validity.
4. It evaluates each proposal using the mandate's deterministic scoring function.
5. The lowest-score eligible proposal is selected.
6. Tie-breakers are applied in a documented order: lower requested reward, then earlier submission.
7. The selected keeper's execution bond is locked (if bond locking is enabled in this release).
8. Non-selected keeper proposal records remain visible; their reserved amounts are released if any were reserved.
9. The round enters SELECTED status and emits a ProposalSelected event.
Expected result: The LP can see which proposal won and why, including score components.
8.6 Workflow F — Selected keeper executes the rebalance
Actor: Selected keeper
1. Selected keeper calls executeProposal(roundId) before the execution deadline.
2. Coordinator confirms that the round is selected, keeper matches, and proposal is not expired.
3. Coordinator confirms the mandate version has not changed.
4. Coordinator checks that the current tick has not moved beyond the proposal's permitted drift.
5. Coordinator confirms the proposed range remains inside the LP's mandate.
6. Coordinator sets an execution context for the vault and hook.
7. PositionVault calls PositionManager.modifyLiquidities() with the required decrease, collect/resolve, and new mint actions.
8. During the liquidity changes, RebalanceXHook receives the configured liquidity callbacks and verifies the caller is the expected PositionManager and the supplied vault/execution context is authorized.
9. PositionManager performs the liquidity changes and settles token deltas using the correct PositionManager actions.
10. PositionVault records the new token ID and range, and clears the active execution context.
11. Coordinator marks the round EXECUTED.
12. Keeper reward is transferred from the LP's reward escrow to the selected keeper.
13. Keeper performance counters are updated.
14. Events are emitted with old and new ranges, token IDs, keeper, reward, and transaction context.
Expected result: The old position is replaced by a new range in a real v4 pool, the LP's principal remains within the vault, and the keeper receives the configured reward.
Atomicity requirement: The old-position decrease and new-position creation should be batched in one PositionManager modifyLiquidities() call where the action sequence and token-delta resolution permit it. The team must prove this with integration tests. If the exact migration cannot be made atomic for the pinned periphery version, the fallback must be an explicit two-stage state machine that keeps assets in the vault, blocks overlapping execution, and exposes the temporary out-of-range/unpositioned status to the LP. Do not silently leave funds in an untracked state.
8.7 Workflow G — LP pauses or exits
Actor: LP
1. LP opens the mandate dashboard.
2. LP chooses Pause management or Exit position.
3. Pause prevents new rounds and new proposals; it does not transfer funds.
4. Exit cancels an open round and prevents new executions.
5. The vault removes the current liquidity and collects the position's claimable assets/fees through PositionManager.
6. The vault transfers the resulting assets to the LP's configured recipient.
7. The position NFT is burned or otherwise closed according to the supported PositionManager action flow.
8. The mandate enters CLOSED status.
Expected result: LP can stop management and withdraw without requiring a keeper's permission.
8.8 Workflow H — Selected keeper misses the execution deadline
Actor: Anyone can call expiry after the execution deadline.
1. The selected keeper has not executed by the deadline.
2. Anyone calls expireSelectedProposal(roundId).
3. The coordinator verifies deadline expiry and that the round is still selected but not executed.
4. The protocol marks the proposal EXPIRED.
5. Keeper reputation is updated negatively.
6. If P1 slashing is enabled, the predefined portion of the selected keeper's locked bond is slashed according to the mandate and protocol rules.
7. The LP can open a new round after the cooldown or cancel the mandate.
Slashing rule: No slash should occur solely because a transaction reverted due to slippage, pool movement, RPC failure, or a protocol-side error. The MVP's penalty must be based on an objectively verifiable missed commitment after an explicit execution window. A production design needs stronger fault attribution and dispute handling.
9. Product Rules and Business Logic
9.1 Range validity
Every proposal must satisfy:
* tickLower < tickUpper.
* Both boundaries align to the pool's tickSpacing.
* Range width is within the mandate's minimum and maximum width.
* Proposed midpoint is within the mandate's maximum center deviation from the round reference tick.
* If configured, the current tick must be inside the proposed range.
* The proposal must refer to the correct pool and active mandate version.
* Requested reward must not exceed the LP's maximum reward.
* Proposal must not be expired.
9.2 Trigger logic
For MVP, the trigger is deterministic and range-based. A rebalance round may be opened when:
* Current tick is within triggerBufferTicks of the lower or upper boundary; or
* Current tick is outside the current range.
The specific boundary condition is fixed in the mandate. The initial build should avoid complex predictive signals. Keepers may use additional private/offchain data to decide when to propose, but only onchain-verifiable proposal fields govern selection and execution.
9.3 Proposal evaluation
A proposal first passes hard constraints. Only then is it scored.
The recommended MVP score is a weighted integer penalty where lower is better:
score = widthPenalty * widthWeight + centerPenalty * centerWeight + rewardPenalty * rewardWeight
Where:
* widthPenalty measures the absolute difference between proposed width and LP target width, normalized to a fixed scale.
* centerPenalty measures the absolute difference between proposed midpoint and the round reference tick, normalized by the allowed center deviation.
* rewardPenalty measures the requested keeper reward as a fraction of the mandate's maximum reward.
* widthWeight, centerWeight, and rewardWeight are fixed or LP-selected mandate parameters whose sum and maximum values are bounded.
The implementation must use safe integer arithmetic and document all scaling constants. UI displays the score breakdown. Do not use unverified APR predictions or keeper-supplied yield claims in the score.
9.4 Selection tie-breakers
If two proposals have the same score:
1. Select the proposal with the lower requested reward.
2. If still tied, select the earlier proposal.
3. If the timestamp is equal, use a deterministic address ordering.
9.5 Position lifecycle
* The MVP manages one position NFT per PositionVault.
* The vault is the owner of the NFT during the active mandate.
* Keepers do not directly own or receive the position NFT.
* The vault can call PositionManager only through guarded methods.
* The vault's token recipient during rebalance must be the vault, not the keeper.
* Keeper compensation is paid separately from an LP-funded reward escrow.
* LP exit must remain possible without keeper approval.
9.6 Execution protection
A proposal must bind to a referenceTick, maxTickDrift, mandate version, pool ID, vault, and execution deadline. The coordinator rechecks current state before calling the vault. PositionManager decrease actions must apply LP-configured minimum amounts out; mint actions must respect maximum token amounts. All command deadlines must be short-lived and explicitly set.
9.7 Fees and rewards
The MVP does not promise that fees earned exceed gas, rebalancing costs, or keeper rewards. Fee collection may be displayed when available, but no profitability claim is made. Keeper reward is a fixed or proposal-selected amount capped by the LP mandate and paid only after successful execution.
9.8 Staking and slashing
* A keeper must stake at least minStake to submit proposals.
* Only the selected keeper's bond is locked for the execution window.
* The bond can be released after successful execution.
* P1: a predefined amount may be slashed if the selected keeper fails to execute before expiry.
* Slashed amounts and recipients must be deterministic and visible.
* A simple demo reputation score must not be presented as a comprehensive trust or profitability rating.
9.9 Emergency pause
An authorized emergency role may pause creation of new vaults or new rebalance execution. Pausing must not allow the administrator to withdraw LP assets. The LP exit function should remain available under a separately tested emergency path wherever technically safe.
10. Technical Architecture
10.1 Architecture layers
Layer 1 — Frontend
* Wallet connection.
* LP mandate creation and management.
* Position and range dashboard.
* Keeper registration and proposal dashboard.
* Proposal comparison, score breakdown, execution status, and transaction history.
Layer 2 — Uniswap v4
* PoolManager and pool state.
* PositionManager command interface.
* RebalanceXHook callbacks on liquidity changes.
* StateView for offchain monitoring and frontend reads.
Layer 3 — Onchain RebalanceX contracts
* PositionVaultFactory and PositionVault.
* Mandate registry.
* Keeper registry and stake accounting.
* Rebalance coordinator and proposal scoring.
* Reward escrow / payout logic.
Layer 4 — Keeper agents
* Poll StateView or listen to pool/mandate events.
* Detect trigger conditions.
* Generate candidate ranges.
* Submit onchain proposals.
* Execute selected proposals.
Layer 5 — Indexer / backend
* Read onchain events.
* Index mandates, proposals, keeper records, and position updates.
* Provide fast API reads to frontend and keeper agents.
* Never become the authority for proposal eligibility, balances, or execution permissions.
10.2 High-level data flow
1. LP connects wallet and creates a mandate.
2. LP funds a PositionVault and the vault mints a PositionManager NFT.
3. Keeper agents read mandate state and pool state from chain.
4. A trigger condition is detected.
5. A rebalance round opens onchain.
6. Keepers submit proposals onchain.
7. Coordinator validates and scores proposals.
8. Coordinator selects the winning proposal.
9. Selected keeper calls the execution entrypoint.
10. PositionVault performs the PositionManager action sequence.
11. Hook validates authorized liquidity modifications.
12. Coordinator records execution, pays keeper, and updates reputation.
13. Frontend refreshes state from chain and displays the result.
10.3 Source-of-truth rules
Information
	Authoritative source
	Current pool price/tick
	Uniswap v4 PoolManager state; read through StateView offchain or StateLibrary onchain
	Current position NFT and liquidity
	PositionManager and PositionVault state
	Mandate constraints
	Onchain mandate registry
	Keeper registration/stake
	Onchain KeeperRegistry
	Proposals and selection
	Onchain RebalanceCoordinator
	Execution/reward/reputation
	Onchain contracts and emitted events
	Search lists / display cache
	Backend indexer; may be stale and must be reconciled with chain
	Human-readable strategy explanation
	Offchain metadata; never authoritative for execution
	

11. Uniswap v4 Integration Requirements
11.1 Pool creation and hook attachment
The MVP must create a pool whose PoolKey includes the RebalanceXHook address. Hook address permissions are fixed by the low-order address bits and must match getHookPermissions(). Use the official HookMiner deployment pattern. The project cannot retrofit the hook into an already initialized pool; a supported pool must be created with the hook address from the beginning.
11.2 Hook responsibilities
The RebalanceXHook is a guardrail, not the keeper scheduler. For MVP it should implement only the lifecycle callbacks needed to validate liquidity changes:
* beforeAddLiquidity: validate that the mint/increase is an approved initial setup or part of an authorized rebalance execution.
* beforeRemoveLiquidity: validate that the decrease is an authorized rebalance or an LP exit.
* Optional afterAddLiquidity / afterRemoveLiquidity: emit observations only if the additional callback provides a real benefit and the permission/address complexity is justified.
The hook must provide real, non-decorative functionality. Its primary role is to enforce that liquidity is added or removed only through a registered RebalanceX vault and a currently authorized, mandate-compliant operation. This enforcement is what makes RebalanceX a hook project rather than a generic keeper dashboard.
The hook must validate:
1. The callback comes from the configured PoolManager.
2. The pool is a registered RebalanceX pool.
3. The lifecycle caller is the expected PositionManager path.
4. Hook data references a registered vault and mandate.
5. The vault exposes an active, valid execution context for the mandate and execution ID.
6. The tick range complies with the mandate's hard constraints.
7. The action is either an approved initial mint, selected rebalance, or LP-authorized exit.
Because PositionManager invokes the PoolManager, the callback's sender should not be assumed to be the keeper's EOA. The keeper identity is verified by the coordinator before the vault call. The hook should authenticate the PositionManager/vault execution context, not trust an arbitrary keeper address supplied in hook data.
* A PositionManager operation with missing, stale, forged, or mismatched RebalanceX execution context is rejected.
* A selected proposal can execute only once and only for its registered vault and mandate.
* A valid LP emergency exit remains possible under the documented exit path.
11.3 PositionManager responsibilities
All real position changes must use the official v4 PositionManager command interface and supported actions. The implementation should use:
* MINT_POSITION for initial/new range positions.
* DECREASE_LIQUIDITY to remove liquidity from the existing range.
* The appropriate delta-resolution actions such as SETTLE_PAIR, TAKE_PAIR, or CLOSE_CURRENCY depending on the net deltas.
* modifyLiquidities() with an explicit deadline.
The actual action ordering must be proven against the exact installed v4-periphery version. Prefer a single batched call for migration if token deltas can be safely resolved in that call. Do not manually reproduce PoolManager accounting in the vault.
11.4 StateView and StateLibrary
* Keeper monitoring and frontend reads should use StateView for offchain reads such as current tick, sqrt price, pool liquidity, and relevant position information.
* Onchain transaction-time validation should use the supported v4 state-reading libraries or authoritative PositionManager state.
* A frontend quote or cached tick is never sufficient authorization for execution. The coordinator must recheck the current state in the transaction.
11.5 Hook permissions
Minimum proposed permissions for the MVP:
Permission
	Enabled?
	Reason
	beforeAddLiquidity
	Yes
	Validate initial and replacement range additions.
	beforeRemoveLiquidity
	Yes
	Validate range removal for rebalance or LP exit.
	afterAddLiquidity
	No by default
	Do not add callback complexity unless required for a specific event/measurement.
	afterRemoveLiquidity
	No by default
	Same; execution state is recorded by the coordinator/vault.
	beforeSwap / afterSwap
	No
	RebalanceX is not modifying swap execution in MVP.
	Initialize / donate callbacks
	No
	Not required for core behavior.
	

If development reveals a genuine need for a post-callback observation, permissions can be expanded before pool creation and the HookMiner flags must be updated. Hook permissions cannot be changed for an already initialized pool.
11.6 Uniswap-specific testing
Tests must cover:
* Pool initialization with the RebalanceXHook address.
* Correct hook permission flags and mined address.
* Liquidity add/remove callbacks being called through PositionManager.
* A direct/unauthorized liquidity modification being rejected where the hook's security model requires it.
* Authorized initial mint.
* Authorized decrease and replacement mint.
* Invalid tick range rejected.
* PositionManager command sequence and delta resolution.
* Failed execution leaving position state and reward balances unchanged.
* LP exit still works when no keeper is available.
12. Smart Contract Requirements
The following are logical modules. They may be split or combined based on the repo and gas constraints, but contract responsibilities must remain explicit.
12.1 PositionVaultFactory
Purpose: Create a dedicated PositionVault for each LP mandate.
Required functions:
* createVault(...)
* getVault(owner, mandateId)
* isRegisteredVault(vault)
* setImplementation(...) only if the chosen deployment pattern supports it safely.
Requirements:
* Factory must be the only source of registered vaults.
* Vault creation emits VaultCreated.
* A vault must bind to one LP owner and one supported pool/mandate.
* An LP must not be able to claim another user's vault.
12.2 PositionVault
Purpose: Hold the PositionManager NFT and the assets needed for a single LP's managed position.
State:
* owner (LP address).
* poolId / PoolKey reference.
* positionManager address.
* positionTokenId.
* currentTickLower, currentTickUpper.
* mandateId.
* activeExecutionId / execution flag.
* status (initializing, active, paused, exiting, closed).
Required functions:
* initializePosition(...)
* executeRebalance(...) (coordinator-only)
* setExecutionContext(...) / clear context (coordinator-only or tightly coupled)
* pauseManagement() (owner)
* exitPosition(...) (owner)
* withdrawTokens(...) (owner, only after authorized exit state)
* Read methods for token ID, ticks, owner, status, and active execution.
Security rules:
* Only the coordinator can call the rebalance entrypoint.
* Only the owner can create, pause, or exit the mandate, subject to state checks.
* Only the vault can call PositionManager for its managed token ID.
* Tokens received from a rebalance remain in the vault and are not sent to a keeper.
* Keeper payment is handled separately by reward escrow.
* No arbitrary external call or arbitrary target address is accepted.
* Exit must not require keeper cooperation.
12.3 MandateRegistry
Purpose: Store LP constraints and mandate lifecycle.
Proposed mandate fields:
Field
	Type
	Purpose
	mandateId
	bytes32
	Unique mandate identifier
	owner
	address
	LP owner
	vault
	address
	Registered PositionVault
	poolId
	bytes32
	Supported Uniswap v4 pool
	targetWidth
	uint24 or uint32
	Target range width in ticks
	minWidth / maxWidth
	uint24 or uint32
	Hard width bounds
	maxCenterDeviation
	uint24 or uint32
	Maximum midpoint deviation from reference tick
	triggerBufferTicks
	uint24 or uint32
	Trigger threshold near current range boundary
	maxTickDrift
	uint24 or uint32
	Maximum tick movement between proposal and execution
	maxSlippageBps
	uint16
	Slippage protection bound
	maxKeeperReward
	uint256
	Maximum reward per successful execution
	cooldownSeconds
	uint32
	Minimum time between successful rebalances
	mandateVersion
	uint32
	Invalidates stale proposals after LP changes
	status
	enum/bool
	Active, paused, closed
	

Required functions:
* createMandate(...)
* updateMandate(...)
* pauseMandate(...)
* resumeMandate(...)
* closeMandate(...)
* getMandate(...)
* isRangeAllowed(...)
Rules:
* Only the LP owner can update mandate parameters.
* Any material update increments mandateVersion.
* A selected proposal from an older version cannot execute.
* The mandate cannot be updated during an active PositionVault execution.
* Closed mandates cannot reopen with stale proposal records.
12.4 KeeperRegistry
Purpose: Register keeper identities, stake, status, and objective performance counters.
State:
* Keeper address.
* Staked amount.
* Locked bond amount.
* Active/jailed status.
* Successful executions.
* Expired commitments.
* Total rewards earned.
* Last activity timestamp.
Required functions:
* registerKeeper(amount)
* addStake(amount)
* requestUnstake(amount)
* withdrawUnstaked() after cooldown
* lockBond(keeper, amount)
* releaseBond(keeper, amount)
* slashBond(keeper, amount, reason) (P1)
* recordExecution(keeper, reward)
* recordExpiry(keeper)
Rules:
* Keeper must meet minStake before submitting.
* Stake cannot be withdrawn while locked.
* Slashing can occur only under documented, contract-verifiable conditions.
* Reputation counters are event-backed and cannot be edited by keepers.
12.5 RebalanceCoordinator
Purpose: Manage proposal rounds, validation, scoring, selection, execution and outcome accounting.
Required functions:
* openRound(mandateId, referenceTick)
* submitProposal(roundId, proposalData)
* finalizeRound(roundId)
* executeProposal(roundId)
* expireSelectedProposal(roundId) (P1)
* cancelRound(roundId) under owner/admin emergency rules
* getRound(roundId)
* getProposal(roundId, proposalId)
* getScoreBreakdown(roundId, proposalId)
Proposal fields:
* proposalId.
* roundId.
* keeper.
* tickLower / tickUpper.
* referenceTick.
* maxTickDrift.
* requestedReward.
* deadline.
* score.
* status.
Round states: NONE → OPEN → SELECTED → EXECUTED
Alternative terminal states: CANCELLED, EXPIRED, FAILED.
Rules:
* Only active, sufficiently staked keepers may submit.
* Each proposal is bound to a mandate version and pool.
* Only valid proposals can be scored.
* Proposal count is bounded per round to prevent unbounded loops/gas griefing.
* Finalization is deterministic and permissionless after deadline.
* Only the selected keeper can execute the selected proposal.
* Coordinator validates price drift and mandate state before calling the vault.
* Successful execution and payment happen in one transaction if possible; otherwise reward payout must be guarded against duplicate claims.
12.6 RebalanceXHook
Purpose: Enforce approved liquidity modification rules at the v4 pool lifecycle layer.
Required logic:
* Verify PoolManager caller.
* Verify registered pool and supported PositionManager path.
* Decode limited hook data containing mandate, vault, execution ID, and operation context.
* Verify vault is registered with the factory.
* Ask the vault/registry whether the operation is authorized.
* Validate range constraints for an add.
* Validate authorization context for a remove.
* Revert on unsupported or unauthorized liquidity modifications.
The hook must not:
* Store keeper private keys.
* Perform offchain monitoring.
* call a keeper network.
* Predict the next price.
* Transfer the LP's principal to keepers.
12.7 Reward escrow / payout
For the MVP, the LP funds a reward escrow when creating the mandate or before opening a round. A selected keeper chooses a reward request within the LP's maximum. After successful execution, the coordinator transfers the approved amount to the keeper. Failed or expired proposals do not receive rewards. Remaining escrow is refundable to the LP after mandate closure.
12.8 Required events
Recommended events:
event VaultCreated(bytes32 indexed mandateId, address indexed owner, address vault);
event MandateCreated(bytes32 indexed mandateId, address indexed owner, address vault, bytes32 poolId);
event MandateUpdated(bytes32 indexed mandateId, uint32 version);
event MandatePaused(bytes32 indexed mandateId);
event MandateClosed(bytes32 indexed mandateId);
event KeeperRegistered(address indexed keeper, uint256 stake);
event KeeperStakeChanged(address indexed keeper, uint256 newStake);
event RebalanceRoundOpened(bytes32 indexed mandateId, uint256 indexed roundId, int24 referenceTick);
event ProposalSubmitted(uint256 indexed roundId, uint256 indexed proposalId, address indexed keeper);
event ProposalRejected(uint256 indexed roundId, uint256 indexed proposalId, bytes32 reasonCode);
event ProposalSelected(uint256 indexed roundId, uint256 indexed proposalId, address indexed keeper, uint256 score);
event RebalanceExecuted(bytes32 indexed mandateId, uint256 indexed roundId, address indexed keeper, uint256 oldTokenId, uint256 newTokenId, int24 newLower, int24 newUpper);
event KeeperRewardPaid(address indexed keeper, bytes32 indexed mandateId, uint256 amount);
event KeeperCommitmentExpired(address indexed keeper, uint256 indexed roundId, uint256 slashedAmount);
event PositionExited(bytes32 indexed mandateId, address indexed owner, uint256 tokenId);
Event parameters must be sufficient for the indexer to reconstruct the UI, but should not duplicate sensitive data.
12.9 Recommended custom errors
error Unauthorized();
error UnsupportedPool();
error UnsupportedPositionManager();
error InvalidMandate();
error MandateInactive();
error MandateVersionMismatch();
error VaultNotRegistered();
error PositionNotInitialized();
error InvalidTickRange();
error TickSpacingMismatch();
error RangeOutsideMandate();
error RebalanceNotNeeded();
error CooldownActive();
error KeeperNotRegistered();
error InsufficientKeeperStake();
error ProposalWindowClosed();
error TooManyProposals();
error ProposalInvalid();
error ProposalNotSelected();
error ProposalExpired();
error TickDriftExceeded();
error ExecutionWindowClosed();
error InvalidExecutionContext();
error SlippageLimitExceeded();
error RewardLimitExceeded();
error RewardEscrowInsufficient();
error PositionManagerCallFailed();
error EmergencyPaused();
The frontend should translate these errors into actionable messages without exposing internal secrets.
13. Keeper Agent Requirements
13.1 Keeper agent responsibilities
Each keeper agent is an independent process that:
1. Loads active mandates from chain or the RebalanceX indexer.
2. Reads current v4 pool state using StateView.
3. Reads current vault position and mandate constraints.
4. Detects trigger conditions.
5. Calculates a candidate range using its own strategy.
6. Computes the reward it is willing to accept.
7. Submits a proposal to the coordinator.
8. Watches proposal selection.
9. Executes if selected and still valid.
10. Records its transaction hash and outcome.
13.2 Demo keeper strategies
The MVP should run three separate demo agents with distinct deterministic strategies:
Agent
	Strategy behavior
	Expected trade-off
	Keeper Alpha — Tight Range
	Proposes a narrower range near the reference tick, while respecting min width.
	More concentrated capital; higher need for frequent rebalances.
	Keeper Beta — Balanced
	Proposes a target-width range centered near the reference tick.
	Balanced range fit and center alignment.
	Keeper Gamma — Wide Range
	Proposes a wider range within the mandate's max width, typically with a different reward request.
	More tolerance to movement; less concentrated capital.
	

These are demonstration agents, not proof that three independent production operators have joined the protocol. The contracts remain permissionless so an external keeper can register and submit a proposal.
13.3 Keeper proposal API (logical)
The frontend/SDK may expose helpers, but the onchain contract is authoritative.
Method
	Logical endpoint
	Purpose
	GET
	/api/keepers/mandates
	Discover active mandates
	GET
	/api/keepers/mandates/:id/state
	Read pool, position and mandate state
	GET
	/api/keepers/rounds/:id
	Read active round
	POST
	/api/keepers/proposals/preview
	Simulate and display proposal score before submission
	POST
	/api/keepers/proposals/submit
	Submit proposal transaction or return calldata
	GET
	/api/keepers/:address/reputation
	Read indexed keeper metrics
	

API routes are optional conveniences. A keeper must be able to interact directly with the public contracts.
13.4 Monitoring architecture
For MVP, use a simple TypeScript worker that polls StateView on a configured interval and/or listens for pool/mandate events. It can be run locally as three processes with separate wallets and strategy configurations. A managed automation network is optional and must not be required to complete the demo.
13.5 Keeper reliability
* Agents must not submit proposals after a round deadline.
* Agents must re-read current tick immediately before execution.
* Agents must not assume a proposal will be selected.
* Agents must tolerate RPC failures and transaction replacement.
* Agents must not receive access to LP token private keys or unrestricted vault permissions.
14. Frontend Requirements
14.1 Main pages
1. Landing page.
2. LP dashboard.
3. Create mandate / managed position page.
4. Mandate details page.
5. Proposal comparison page.
6. Keeper dashboard.
7. Keeper registration/stake page.
8. Keeper reputation page.
9. Transaction / execution history.
10. Protocol information and architecture page.
14.2 Landing page
Must display:
* Product name and one-sentence promise.
* How the LP / keeper / protocol roles work.
* Supported network and v4 pool.
* Current protocol activity (if indexed).
* Connect wallet action.
Suggested message: "Your liquidity mandate. A market of keepers. Onchain execution."
14.3 LP dashboard
Must display:
* Connected LP wallet.
* Active vault and mandate ID.
* Pool token pair and fee/tick-spacing details.
* Position NFT token ID.
* Current tick and current price.
* Current lower/upper tick and whether the position is in range.
* Deposited amounts and estimated current position balances, where calculable.
* Accrued fee information when supported by the chosen state-reading method.
* Mandate settings and version.
* Trigger state and cooldown.
* Open round, submitted proposals, winning proposal, score details.
* Last rebalance transaction and history.
* Pause, update mandate, and exit controls.
14.4 Create mandate flow
The form must ask for:
* Pool selection.
* Token amounts.
* Target range width.
* Minimum and maximum width.
* Maximum center deviation.
* Trigger buffer.
* Maximum tick drift.
* Slippage / minimum amount protection.
* Maximum keeper reward.
* Reward escrow amount.
* Cooldown and mandate expiry.
The UI must validate tick alignment and explain custody: the vault holds the PositionManager NFT and the LP can exit using the vault's withdrawal function.
14.5 Proposal comparison page
Display for each proposal:
* Keeper address/name alias.
* Proposed lower/upper ticks.
* Width and midpoint.
* Distance from current/reference tick.
* Requested reward.
* Eligibility status.
* Calculated score.
* Score component breakdown.
* Keeper historical execution / expiry counters.
The selected proposal must be visually distinct, but UI must not describe a lower score as a guarantee of better future performance.
14.6 Keeper dashboard
Must display:
* Keeper wallet and registration status.
* Staked amount and locked amount.
* Available mandates and rounds.
* Proposal submission form.
* Proposal history and statuses.
* Successful executions, expiries, rewards earned.
* Current reputation metrics.
14.7 Transaction states
Every transaction should show:
* Awaiting signature.
* Submitted / pending.
* Confirmed.
* Reverted / failed.
The UI must not show an execution as complete until the transaction is confirmed and chain state reflects the new token ID/range.
14.8 Responsive design
The core LP and keeper journeys should work on desktop and mobile browsers. Advanced proposal comparison can prioritize desktop if necessary, but the LP must still be able to pause or exit from mobile.
15. Backend and Indexer Requirements
15.1 Backend role
The backend is an indexer and keeper-agent convenience layer. It is not the authority for mandate constraints, proposal selection, position ownership, reward payment, or reputation.
15.2 Responsibilities
* Listen for RebalanceX contract events.
* Index vaults, mandates, rounds, proposals, keeper records, and executions.
* Provide read APIs for the frontend.
* Provide a keeper monitoring worker.
* Track transaction status and confirmations.
* Reconcile indexed records against onchain state.
* Store optional human-readable keeper metadata without granting it authority.
15.3 Suggested endpoints
Method
	Endpoint
	Purpose
	GET
	/api/pools
	List supported v4 pools
	GET
	/api/mandates
	List mandates
	GET
	/api/mandates/:id
	Mandate details and position state
	GET
	/api/mandates/:id/rounds
	Round history
	GET
	/api/rounds/:id/proposals
	Proposal list and indexed score data
	GET
	/api/keepers
	Keeper leaderboard
	GET
	/api/keepers/:address
	Keeper profile and history
	GET
	/api/executions/:id
	Execution details and transaction hash
	GET
	/api/health
	Backend/indexer health
	

15.4 Storage
A lightweight PostgreSQL or SQLite database may store indexed events and cache current display state. It must be rebuildable from chain events and must never be used to authorize execution. For a small demo, a direct RPC + in-memory/event-index approach may be sufficient.
15.5 Security
* No keeper or LP private keys stored by the backend.
* No LP token approvals requested by a server.
* Validate API inputs and rate-limit public routes.
* Keep RPC credentials server-side where required.
* Treat strategy metadata and keeper descriptions as untrusted strings.
* Do not trust cached tick/price values for execution.
* Log contract errors and tx hashes without exposing secrets.
16. Data Model Summary
16.1 Onchain data
Data
	Location
	Public?
	LP owner
	MandateRegistry / PositionVault
	Yes
	Vault address
	Factory / registry
	Yes
	PositionManager token ID
	PositionVault
	Yes
	Pool ID / PoolKey reference
	MandateRegistry
	Yes
	Mandate parameters
	MandateRegistry
	Yes
	Keeper address and stake
	KeeperRegistry
	Yes
	Rebalance rounds
	Coordinator
	Yes
	Proposals and scores
	Coordinator
	Yes
	Selected proposal and execution status
	Coordinator
	Yes
	Old/new range and token IDs
	Vault / events
	Yes
	Keeper reward and reputation counters
	Registry / reward accounting
	Yes
	Bond lock and slash state
	KeeperRegistry
	Yes
	User private keys
	Never stored
	No
	

16.2 Offchain data
Data
	Purpose
	Indexed contract events
	Fast dashboard queries
	Keeper process configuration
	Agent-specific strategy settings
	Human-readable keeper name/avatar
	Display only
	Strategy explanation
	Informational only
	RPC/indexer status
	Operations monitoring
	

16.3 Data integrity
The indexer must support replay/rebuild from emitted events. The frontend should display block number and transaction hash for important actions. Where cached state conflicts with contract reads, the onchain state wins.
17. Security and Threat Model
17.1 Unauthorized keeper attempts to modify a position
Attack: A keeper directly calls PositionManager or supplies arbitrary hook data to remove/mint liquidity. Protection: The vault holds the NFT, only exposes a coordinator-only rebalance function, and constructs its own PositionManager action data. Hook validates the registered vault and active execution context. Keepers cannot call PositionManager as owner of the NFT.
17.2 Malicious or invalid range proposal
Attack: Keeper submits ticks outside LP risk constraints or invalid tick spacing. Protection: Coordinator enforces hard bounds on submission and execution; hook validates range again at the liquidity callback.
17.3 Stale proposal / price movement
Attack: Keeper submits a valid range, but market moves materially before execution. Protection: Proposal binds to a reference tick and maximum tick drift. Coordinator rechecks current tick before vault execution. PositionManager min/max amount checks protect token amounts.
17.4 Replayed or duplicated execution
Attack: The selected proposal is executed more than once. Protection: Round state transitions are one-way; selected proposal ID and execution nonce are consumed; execution context is cleared after use; reward transfer is guarded against duplicate payout.
17.5 Keeper copies another proposal
Attack: A keeper copies a public proposal and submits the same range. Protection: Not a critical MVP safety issue; deterministic scoring may include reward and time tie-breakers. Commit-reveal or private submissions may be explored later.
17.6 Reward theft or payout manipulation
Attack: A keeper attempts to set itself as token recipient or claim multiple rewards. Protection: Reward is capped by mandate, paid only to the recorded selected keeper, and released only after successful execution. PositionVault never uses the keeper as recipient for LP principal.
17.7 PositionVault custody risk
Attack: Vault bug or privileged function redirects LP funds. Protection: Minimal immutable/limited vault logic, no arbitrary external calls, owner-only exit, coordinator-only rebalance, explicit recipient restrictions, reentrancy protection, and Foundry tests for every token flow. The MVP remains unaudited and should use test assets only.
17.8 Hook bypass / incompatible route
Attack: A caller attempts liquidity operations outside the supported PositionManager/vault route. Protection: Pool hook checks callback caller, registered vault context, and operation context. Pool is created with the hook; unsupported liquidity routes are rejected where the hook permissions and integration permit.
17.9 Hook address / deployment mismatch
Attack or failure: Hook code and low-bit permission flags do not match, so callbacks fail or do not run. Protection: Use HookMiner with the same exact permission flags returned by getHookPermissions(), assert the deployed address, and test callback invocation through PoolManager before testnet deployment.
17.10 Oracle / spot-price manipulation
Attack: A short-lived price movement influences keeper strategy or round triggering. Protection in MVP: Use deterministic bounds, reference tick binding, a maximum tick drift at execution, and min/max token amount protection. Do not claim that spot-tick based trigger logic is manipulation-proof. Production mitigation: Add a documented TWAP/oracle policy and evaluate manipulation resistance before managing significant value.
17.11 Keeper bond slashing false positives
Attack / failure: A keeper is penalized for a failed transaction caused by market movement or protocol errors. Protection: Slash only after a verifiable missed execution deadline where the selected keeper did not complete execution. Do not slash merely because a transaction reverted. Add cancel/refund paths where the execution preconditions become invalid.
17.12 Admin compromise
Attack: Admin pauses or changes supported protocol configuration maliciously. Protection: Minimize admin powers, separate pause from asset withdrawal, use a multisig for production, emit all config changes, and preserve LP exit capability.
17.13 Reentrancy and accounting inconsistency
Review all contracts for:
* Reentrancy through token transfers and PositionManager calls.
* Unexpected NFT transfer callbacks.
* Duplicate execution context.
* Incorrect token delta settlement.
* Partial migration and untracked assets.
* Reward payout before confirmed execution.
* Fee accounting assumptions.
* Incorrect handling of token decimals and non-standard ERC20 behavior.
18. Error Handling and User Messages
Situation
	User-facing message
	Wallet not connected
	Connect your wallet to continue.
	Unsupported pool
	This pool is not supported by RebalanceX.
	Hook not configured
	This pool was not created with the RebalanceX hook.
	Token approval missing
	Approve the vault to use the selected deposit amount.
	Invalid tick spacing
	The selected range does not align with this pool's tick spacing.
	Mandate outside allowed bounds
	These settings exceed the risk limits for this mandate.
	Keeper not registered
	Register and stake as a keeper before submitting a proposal.
	Insufficient stake
	Your available stake is below the required minimum.
	Proposal window closed
	This round is no longer accepting proposals.
	Invalid proposal
	The proposal violates one or more LP mandate constraints.
	Proposal not selected
	Only the selected keeper can execute this proposal.
	Tick drift exceeded
	The pool moved beyond the proposal's permitted price drift.
	Cooldown active
	This position cannot be rebalanced again until the cooldown ends.
	Reward escrow insufficient
	The LP reward escrow does not cover this proposal's requested reward.
	Slippage protection failed
	The position changed beyond the configured minimum/maximum token amounts.
	PositionManager execution failed
	The Uniswap v4 position update failed. No successful rebalance was recorded.
	Keeper execution expired
	The selected keeper did not execute before the deadline.
	Backend/indexer unavailable
	Cached data may be delayed. Contract state remains authoritative.
	Transaction reverted
	The transaction failed. The dashboard will refresh from onchain state.
	Vault exit unavailable
	The exit transaction could not complete. Contact the project maintainers with the transaction hash.
	

Error messages must not claim the position was rebalanced until the transaction succeeds and the new position token ID/range can be read from chain.
19. Functional Requirements
19.1 LP and mandate requirements
* FR-LP-01: LP can connect an EVM wallet supported by the selected network.
* FR-LP-02: LP can create a PositionVault for one supported pool.
* FR-LP-03: LP can configure the required mandate constraints.
* FR-LP-04: The mandate is stored onchain.
* FR-LP-05: The vault mints and holds a PositionManager NFT.
* FR-LP-06: LP can read its current range and token ID.
* FR-LP-07: LP can pause management.
* FR-LP-08: LP can exit and withdraw without keeper approval.
* FR-LP-09: Mandate changes increment the version and invalidate stale proposals.
19.2 Keeper requirements
* FR-K-01: A keeper can register and stake.
* FR-K-02: Only active keepers with sufficient stake can submit proposals.
* FR-K-03: Keeper can discover active mandates/rounds.
* FR-K-04: Keeper can submit a proposal with a valid range and reward request.
* FR-K-05: The contract rejects proposals outside hard LP constraints.
* FR-K-06: Keeper can read proposal status and score.
* FR-K-07: Selected keeper can execute only its selected proposal.
* FR-K-08: Keeper receives reward only after successful execution.
* FR-K-09: Keeper reputation changes only through defined onchain outcomes.
19.3 Round and scoring requirements
* FR-R-01: A round opens only for an active mandate and valid trigger/cooldown state.
* FR-R-02: Each round has a fixed proposal deadline.
* FR-R-03: Proposal count is bounded.
* FR-R-04: All valid proposals are scored using the same deterministic formula.
* FR-R-05: Finalization is deterministic and permissionless after proposal deadline.
* FR-R-06: Selected proposal is bound to mandate version, vault, pool and reference tick.
* FR-R-07: An expired or stale proposal cannot execute.
19.4 Uniswap v4 requirements
* FR-U-01: MVP creates or uses a v4 pool initialized with the RebalanceXHook address.
* FR-U-02: Hook deployment address flags match getHookPermissions().
* FR-U-03: Position creation is performed through PositionManager.
* FR-U-04: Position decrease and new range mint use PositionManager actions.
* FR-U-05: Hook validates authorized add/remove liquidity callbacks.
* FR-U-06: PositionVault remains owner of the managed position NFT until exit.
* FR-U-07: PositionManager action sequence respects token-delta settlement and deadlines.
* FR-U-08: Failed execution does not permanently change mandate, keeper reward, or position accounting.
19.5 Frontend requirements
* FR-UI-01: LP can create and view a mandate.
* FR-UI-02: LP can view position range and current tick.
* FR-UI-03: Keeper can register and submit proposals.
* FR-UI-04: LP can compare proposal ranges, rewards and scores.
* FR-UI-05: UI displays selected proposal and reason for selection.
* FR-UI-06: UI displays before/after range and transaction hash.
* FR-UI-07: UI displays keeper execution/reputation records.
* FR-UI-08: LP can pause and exit from the dashboard.
* FR-UI-09: UI reads critical state from chain, not solely from backend cache.
19.6 Backend requirements
* FR-BE-01: Backend indexes mandate and keeper events.
* FR-BE-02: Backend indexes rounds, proposals and executions.
* FR-BE-03: Backend provides read APIs for dashboard and agents.
* FR-BE-04: Keeper worker reads StateView and detects trigger conditions.
* FR-BE-05: Indexer can rebuild from onchain events.
* FR-BE-06: API does not authorize or sign keeper proposals on behalf of users by default.
20. Non-Functional Requirements
20.1 Security
* All permissions that can modify LP positions are enforced onchain.
* The keeper never receives LP principal or arbitrary vault call authority.
* All proposals and executions are bound to a mandate version.
* All keeper rewards are bounded by LP-funded escrow.
* LP exit is not controlled by a keeper.
* The code must be treated as unaudited until a professional audit is completed.
20.2 Reliability
* A failed rebalance must not pay the keeper.
* Failed PositionManager action sequences must revert completely or enter an explicit recoverable state.
* Indexer failure must not prevent direct contract interactions.
* Keeper downtime must not trap LP funds; the LP can pause/exit.
* Repeated transaction submissions must not cause duplicate rewards or position changes.
20.3 Performance
* Proposal validation should use bounded storage reads and no unbounded loops.
* Maximum proposals per round must be capped.
* Pool-state reads for monitoring should be offchain through StateView.
* Onchain calls should only perform essential validation and execution.
* No external HTTP/API calls occur during the hook callback.
20.4 Usability
* LP understands the mandate settings and custody model before deposit.
* Score components are visible and explained.
* Every transaction has a clear status.
* LP can identify current range, proposed range, and selected range.
* Rejected proposals include an understandable reason code.
20.5 Maintainability
* Contract modules have single, documented responsibilities.
* Uniswap dependencies are pinned to explicit versions/commits.
* All deployment addresses are recorded by chain.
* ABI and event definitions are documented.
* Foundry tests are reproducible from README instructions.
* Backend cache can be rebuilt from chain events.
20.6 Compatibility
The MVP targets:
* One EVM network with verified Uniswap v4 PoolManager and PositionManager deployments, or a local Anvil deployment.
* One supported ERC20/ERC20 pool configuration initially.
* One hook implementation deployed at a valid permission address.
* EOA wallets first.
* Modern desktop and mobile browsers.
The exact testnet must be selected only after verifying official Uniswap v4 deployment addresses, RPC reliability, explorer support, faucet/token availability, and the required PositionManager infrastructure.
21. Testing Strategy
Testing must cover contract units, Uniswap v4 integration, keeper selection, and the complete LP journey.
21.1 Factory and vault tests
* Only factory creates registered vaults.
* One owner cannot claim another owner's vault.
* Valid initial token deposit.
* Invalid token address rejected.
* PositionManager NFT minted to vault.
* Vault records correct token ID and tick range.
* Non-owner cannot pause or exit.
* Non-coordinator cannot rebalance.
* Keeper cannot receive LP tokens from vault execution.
* Owner can exit when no rebalance round is open.
* Emergency exit behavior is tested.
21.2 Mandate tests
* Valid mandate creation.
* Invalid target/min/max width.
* Invalid tick spacing.
* Maximum reward cannot be zero or exceed configured limits.
* Only LP can update mandate.
* Mandate update increments version.
* Old proposals cannot execute after version change.
* Paused mandate cannot open a round.
* Cooldown prevents frequent rebalances.
* Closed mandate cannot be reactivated through stale calls.
21.3 Keeper registry tests
* Valid keeper registration.
* Insufficient stake rejected.
* Inactive keeper cannot submit.
* Stake cannot be withdrawn while locked.
* Successful execution releases bond.
* Expiry updates reputation.
* Slash cannot exceed locked bond.
* Slashing is impossible before deadline.
* Unauthorized address cannot edit keeper counters.
21.4 Proposal and scoring tests
* Valid proposal accepted.
* Wrong pool/mandate rejected.
* Wrong mandate version rejected.
* Misaligned ticks rejected.
* Range below minimum width rejected.
* Range above maximum width rejected.
* Center offset exceeded rejected.
* Current tick containment rule enforced when enabled.
* Reward above max rejected.
* Expired proposal rejected.
* Proposal cap enforced.
* Score is deterministic across callers.
* Lowest valid score wins.
* Tie-breaker by reward works.
* Tie-breaker by submission order works.
* Finalization before proposal deadline rejected.
* Finalization after deadline succeeds.
21.5 RebalanceXHook tests
Test
	Expected result
	Hook called from wrong PoolManager
	Revert
	Unsupported pool
	Revert
	Unexpected caller path
	Revert
	Unregistered vault in hook data
	Revert
	No active execution context
	Revert
	Invalid mandate version
	Revert
	Unauthorized remove liquidity
	Revert
	Authorized selected rebalance remove
	Success
	Unauthorized add liquidity
	Revert
	Authorized replacement range add
	Success
	Range outside mandate
	Revert
	LP-authorized exit
	Success
	Hook permission flags mismatch
	Deployment/test failure
	

21.6 PositionManager integration tests
* Create pool with RebalanceXHook.
* Mint initial position through PositionManager.
* Read position token ID and owner.
* Decrease full liquidity using PositionManager.
* Resolve token deltas correctly.
* Mint replacement range in same pool.
* Record new token ID and boundaries.
* Confirm the vault owns the new position NFT.
* Confirm keeper does not own the NFT or LP principal.
* Confirm min-out / max-in checks work.
* Force a failure after a decrease action and verify full transaction revert where batching is intended.
* Verify no residual unaccounted token balances remain.
* Verify exit/withdrawal returns assets to the LP.
21.7 Keeper agent tests
* Reads current state from StateView.
* Detects range-boundary trigger.
* Does not open duplicate rounds during cooldown.
* Produces tick-aligned range.
* Produces proposal within mandate.
* Handles proposal not selected.
* Rechecks state before execution.
* Handles RPC timeout and pending transaction.
21.8 Frontend / end-to-end tests
Scenario 1: LP creates a vault and a position. Expected: vault is created, NFT is owned by vault, mandate is active.
Scenario 2: Three keepers submit proposals. Expected: all valid proposals appear in the LP dashboard with score components.
Scenario 3: Invalid keeper proposal. Expected: transaction is rejected and no proposal becomes eligible.
Scenario 4: Coordinator selects a winner. Expected: selected keeper and deterministic score are recorded.
Scenario 5: Selected keeper executes. Expected: old position is replaced by a new range; keeper receives reward once; reputation increments.
Scenario 6: Market moves beyond permitted drift. Expected: execution is rejected; position and reward balances remain unchanged.
Scenario 7: LP exits. Expected: position is closed and assets are returned to LP.
Scenario 8: Keeper misses deadline (P1). Expected: expiry status and reputation penalty are recorded; slash only occurs under defined conditions.
22. Acceptance Criteria
The MVP is functionally complete only when all P0 criteria are met.
22.1 LP acceptance
* LP can connect a wallet.
* LP can create a RebalanceX mandate.
* LP can fund a vault and create a real v4 position.
* PositionManager NFT is held by the vault.
* Mandate fields are readable onchain.
* LP can view current range and mandate state.
* LP can pause and exit without a keeper.
22.2 Keeper acceptance
* At least three independent demo keeper processes/wallets can register.
* Each keeper submits a different valid proposal.
* At least one invalid proposal is rejected.
* Proposal data is visible onchain and in the UI.
* Keeper eligibility and stake are enforced.
22.3 Selection acceptance
* Proposal scoring is deterministic.
* The same inputs produce the same score.
* The coordinator selects the expected lowest-score eligible proposal.
* Score breakdown is readable in the frontend.
* Tie-breaker behavior is covered by tests.
22.4 Uniswap acceptance
* Pool was initialized with the RebalanceXHook.
* Hook permissions and address flags match.
* Position is minted through PositionManager.
* A full range migration is executed through PositionManager.
* Hook callbacks validate the supported add/remove path.
* New PositionManager token ID and range are reflected in contract state.
* A transaction hash proves the rebalance.
* Failed execution does not pay the keeper or leave inconsistent position state.
22.5 Economic/accountability acceptance
* LP reward escrow is funded.
* Keeper is paid only after successful execution.
* Keeper reward does not exceed LP mandate maximum.
* Successful execution updates onchain keeper counters.
* P1 expiry/slash path, if implemented, is demonstrably bounded and objectively verifiable.
22.6 Frontend acceptance
* LP can create, view, pause and exit a mandate.
* Keeper can stake and submit a proposal.
* LP can compare competing proposals.
* UI shows the chosen proposal and score breakdown.
* UI shows old and new ranges after the transaction confirms.
* Transaction hash and keeper reputation change are displayed.
23. Demo Requirements
The demo must prove the protocol, not only the dashboard.
23.1 Demo setup
Create:
* One v4 pool with RebalanceXHook.
* One LP wallet.
* One PositionVault and one active mandate.
* One PositionManager NFT initially held by the vault.
* Three keeper wallets with stake.
* One LP reward escrow.
* One local/testnet chain and explorer link if deployed publicly.
Example mandate values (illustrative, not production recommendations):
* Target width: 1,000 ticks.
* Minimum width: 600 ticks.
* Maximum width: 1,600 ticks.
* Maximum center offset: 300 ticks.
* Trigger buffer: 100 ticks.
* Maximum tick drift at execution: 50 ticks.
* Maximum keeper reward: 5 test USDC.
* Proposal window: 60 seconds.
* Execution window: 120 seconds.
Actual values must be compatible with pool tick spacing and the selected token pair.
23.2 Demo sequence
Part 1 — LP setup
1. Open RebalanceX.
2. Connect the LP wallet.
3. Select the supported hooked v4 pool.
4. Enter token amounts.
5. Configure the mandate.
6. Confirm the vault/position creation transaction.
7. Show the PositionManager token ID and current range.
Part 2 — Keeper competition
8. Open the keeper dashboard.
9. Show three registered keepers and their stake.
10. Trigger or simulate the price movement that enters the mandate's rebalance buffer.
11. Show the rebalance round opening.
12. Run Keeper Alpha, Beta, and Gamma.
13. Show three distinct proposal ranges and reward requests.
14. Show one rejected proposal if it violates a hard constraint.
Part 3 — Proposal selection
15. Close the proposal window.
16. Call finalizeRound().
17. Show the deterministic score for each eligible proposal.
18. Show the selected keeper and tie-break explanation if applicable.
Part 4 — Real Uniswap v4 rebalance
19. Selected keeper calls executeProposal().
20. Show PositionManager transaction status.
21. Show RebalanceXHook callback/authorization trace where available.
22. Show old token ID and tick range.
23. Show new token ID and tick range.
24. Show LP principal remains inside the vault.
25. Show keeper reward transfer.
26. Show updated keeper execution count/reputation.
Part 5 — LP control and technical proof
27. Show the mandate's updated cooldown and status.
28. Show LP pause/exit control.
29. Show coordinator, vault, hook, and PositionManager addresses.
30. Show transaction hashes and Foundry integration tests.
23.3 Demo success conditions
Judges should be able to verify:
* LP mandate constraints are onchain.
* Multiple keeper wallets propose independently.
* Protocol selection is deterministic and transparent.
* Selected keeper cannot choose arbitrary recipient addresses.
* PositionManager performs the position migration.
* RebalanceXHook is called and validates the supported liquidity operations.
* Keeper receives reward only after successful execution.
* LP can exit without keeper permission.
23.4 Demo fallback
If the public testnet is unreliable, use a local Anvil fork with the official v4 template and deployed v4 core/periphery contracts. The fallback may demonstrate transactions locally, but must be clearly labelled local rather than presented as public testnet activity. Do not substitute a frontend-only animation for an actual PositionManager call.
24. Deployment and Environment Requirements
24.1 Local development
Use:
* Foundry stable.
* Anvil.
* Uniswap Foundation v4-template as the starting point for hook development/tests.
* Pinned v4-core and v4-periphery dependencies.
* Mock ERC20 tokens for local pools/rewards/bonds.
* Local frontend and keeper agents.
24.2 Network selection
Before choosing a public testnet, verify:
* Uniswap v4 PoolManager deployment.
* Compatible v4 PositionManager deployment.
* Hook deployment support and address mining.
* Explorer support for contract verification.
* RPC reliability and rate limits.
* Available test tokens/faucets.
* Chain support in the selected wallet libraries.
Do not choose a chain solely because a token faucet is available.
24.3 Deployment order
1. Pin the versions of v4-core and v4-periphery.
2. Create local v4 test environment and run template tests.
3. Implement MandateRegistry and KeeperRegistry.
4. Implement PositionVault and Factory.
5. Implement RebalanceCoordinator and reward escrow.
6. Implement RebalanceXHook and exact required permission flags.
7. Mine a valid CREATE2 hook address using HookMiner.
8. Deploy/ configure required Uniswap v4 PoolManager and PositionManager infrastructure.
9. Deploy RebalanceX contracts.
10. Configure supported PositionManager and pool registry.
11. Initialize a pool with the RebalanceXHook address.
12. Seed test liquidity and test tokens.
13. Deploy or run backend indexer.
14. Run three keeper agents.
15. Deploy frontend.
16. Run end-to-end rebalance and exit tests.
17. Verify contracts where supported.
18. Record contract addresses, chain ID, deployer and transaction hashes.
24.4 Environment variables (illustrative)
# Frontend
NEXT_PUBLIC_CHAIN_ID=
NEXT_PUBLIC_RPC_URL=
NEXT_PUBLIC_REBALANCE_HOOK_ADDRESS=
NEXT_PUBLIC_POOL_MANAGER_ADDRESS=
NEXT_PUBLIC_POSITION_MANAGER_ADDRESS=
 
# Backend / indexer
RPC_URL=
DATABASE_URL=
INDEXER_START_BLOCK=
STATE_VIEW_ADDRESS=
 
# Keeper agent (one environment per keeper)
KEEPER_ALPHA_PRIVATE_KEY=
KEEPER_BETA_PRIVATE_KEY=
KEEPER_GAMMA_PRIVATE_KEY=
KEEPER_MIN_STAKE=
 
# Contracts / deployment
DEPLOYER_PRIVATE_KEY=
POOL_MANAGER_ADDRESS=
POSITION_MANAGER_ADDRESS=
REBALANCE_HOOK_ADDRESS=
MANDATE_REGISTRY_ADDRESS=
KEEPER_REGISTRY_ADDRESS=
COORDINATOR_ADDRESS=
VAULT_FACTORY_ADDRESS=
REWARD_ESCROW_ADDRESS=
REWARD_TOKEN_ADDRESS=
BOND_TOKEN_ADDRESS=
Private keys must never use the NEXT_PUBLIC_ prefix or be included in client bundles. Prefer local keystores or secure signing infrastructure instead of plain environment variables for real deployments. Maintain exactly one development environment file at the repository root: /.env. Do not create frontend/.env, backend/.env, per-keeper .env files, or nested .env.example files. The root .gitignore must ignore /.env and all secret-bearing environment files. Backend and keeper processes should load the root file by an explicit resolved path. Frontend code must never receive keeper/deployer keys; only explicitly public values may be exposed to the browser. A Next.js process launched from frontend/ does not automatically search the parent directory for .env, so use a documented root-level launcher that loads /.env into the process environment before starting the frontend. Do not copy secrets into a second file. Document the variable list in docs/deployment.md.
25. Analytics and Monitoring
25.1 LP-facing metrics
* Current position range and in-range status.
* Number of rebalances.
* Last rebalance timestamp.
* Total keeper rewards paid.
* Current mandate status.
* Recent transaction hashes.
* Position fee information where available.
25.2 Keeper-facing metrics
* Current stake / locked stake.
* Proposals submitted.
* Proposals selected.
* Successful executions.
* Expired commitments.
* Total rewards earned.
* Average execution time.
25.3 Protocol monitoring
Monitor:
* Failed vault position mints.
* Hook callback rejections.
* Invalid keeper proposals.
* Round finalization errors.
* Execution failures.
* Tick drift rejections.
* Reward payout errors.
* Keeper expiry/slash events.
* Indexer lag and RPC failures.
25.4 Metrics interpretation
Rebalance count, reward paid, and keeper execution rate are operational metrics. They must not be described as LP returns, alpha, or proof of superior strategy performance. Any future APR or fee comparison must use a clearly stated period, benchmark, and methodology.
26. Product Limitations and Explicit Decisions
Question
	MVP decision
	Does a hook initiate keeper actions?
	No. Keeper agents monitor and submit transactions.
	What does the hook do?
	Validates supported liquidity modification callbacks against mandate and execution context.
	What contract changes the position?
	RebalanceX PositionVault calls Uniswap v4 PositionManager.
	Does RebalanceX replace Uniswap v4?
	No. It uses v4 pools and position infrastructure.
	Can RebalanceX manage every existing pool?
	No. MVP uses a pool created with the RebalanceX hook.
	Can a hook be added to an existing initialized pool?
	No. The hook is part of the PoolKey at initialization.
	Does the LP keep the PositionManager NFT in their EOA during the MVP?
	No. The vault holds it during the active mandate; the LP can exit via the vault.
	Can a keeper withdraw LP principal?
	No. Keeper reward is paid separately; vault execution sends position proceeds to the vault.
	Can multiple keepers propose?
	Yes. MVP demonstrates three.
	Who selects the proposal?
	Onchain coordinator using deterministic scoring.
	Can LP change the mandate?
	Yes, with version increment; stale proposals become invalid.
	Can a keeper execute a proposal that was not selected?
	No.
	Is a rebalance guaranteed to be profitable?
	No.
	Does the MVP use AI to choose ranges?
	No. Keeper strategies can be rule-based.
	Is the price trigger manipulation-proof?
	No. MVP uses tick thresholds and drift checks; production needs additional price-source safeguards.
	Is keeper slashing in P0?
	No; P1 and only for objectively verifiable missed execution.
	Is a real Uniswap v4 position required for the demo?
	Yes.
	Is a local Anvil demo acceptable as a fallback?
	Yes, if clearly identified as local.
	Is Reactive Network mandatory?
	No. Event-driven automation is optional.
	

27. Risks and Mitigation Plan
Risk
	Impact
	Mitigation
	PositionManager rebalance action sequence is more complex than expected
	Critical
	Build a standalone decrease-and-remint Foundry proof before frontend work. Pin periphery version.
	LP vault custody model is not secure enough
	Critical
	Minimize vault surface; implement explicit owner exit; no arbitrary calls; test token/NFT flows; use test assets only.
	Hook does not receive sufficient context to authenticate vault execution
	Critical
	Build a minimal hook/PositionManager/vault prototype first; use verified hook data and vault active context.
	Hook address permissions mismatch
	High
	Use HookMiner; assert getHookPermissions() and address flags; test callbacks.
	Price moves after proposal submission
	High
	Bind reference tick and max drift; recheck at execution; use PositionManager slippage bounds.
	Spot tick manipulation
	High
	Document as MVP limitation; add TWAP/oracle safeguards before production.
	Keeper submits low-quality or spam proposals
	Medium
	Stake requirement, proposal cap, short windows, hard constraints, and minimum proposal deposit if needed.
	Keeper fails to execute after selection
	Medium
	Execution deadline and P1 bounded expiry penalty; allow LP to reopen round.
	Reward escrow or payout bug
	High
	Pay only after successful execution; one-time state transition; test duplicate calls.
	LP funds become stuck in partial rebalance state
	Critical
	Prefer atomic PositionManager batching; if impossible, implement explicit recoverable state and LP withdrawal path.
	Backend/indexer goes down
	Medium
	Keep all authority onchain; allow direct contract interaction; rebuild index from events.
	Scope expands before core rebalance works
	High
	Enforce P0/P1/P2. Defer multiple pools, oracle strategies, AI and cross-chain.
	Selected testnet lacks compatible v4 deployments
	High
	Verify PoolManager and PositionManager deployment before network commitment.
	

28. Development Roadmap
Phase 0 — Repository and Uniswap v4 compatibility audit
Goal: Confirm the starting repository, pinned protocol interfaces, and deployment prerequisites.
* Inspect the existing frontend/, backend/, docs/, and assets/ folders; preserve frontend/design/template.html.
* Create/verify the root .env and .gitignore; do not add nested environment files.
* Start from the official Uniswap Foundation v4-template inside backend/contracts/ or adapt its required files without adding a new top-level folder.
* Pin v4-core and v4-periphery versions, run baseline Foundry tests, and verify the target network addresses if testnet deployment is planned.
Deliverable: architecture decision record, pinned dependencies, clean test baseline, and known-good repo workflow.
Phase 1 — Minimal valid hook proof
Goal: Prove that RebalanceX has a genuine and testable Uniswap v4 hook.
* Implement beforeAddLiquidity and beforeRemoveLiquidity callbacks with matching getHookPermissions().
* Mine/deploy a hook address whose permission bits match the callbacks; initialize a new pool with this hook in its PoolKey.
* Execute add/remove liquidity through the actual PoolManager/PositionManager path and record callback sender, PoolKey, params, and hookData in tests.
* Prove authorized operations pass and unauthorized liquidity modifications revert.
Deliverable: Foundry integration tests proving that the hook is valid, attached to a pool, called by Uniswap v4, and able to allow/reject liquidity modifications. This is the first hard go/no-go gate.
Phase 2 — Atomic position lifecycle and vault
Goal: Prove a vault can mint, decrease, and replace a position safely.
* Implement PositionVaultFactory and PositionVault, including LP ownership, deposits, and emergency exit.
* Mint a PositionManager position to the vault; decrease the old position, resolve token deltas, and mint a replacement range.
* Test the exact action sequence against pinned v4-periphery; confirm that LP tokens and the NFT never pass to keeper accounts.
Deliverable: one LP creates a vault-managed v4 position, migrates it to a new range, and can exit.
Phase 3 — Mandates and hook execution context
Goal: Make the hook enforce LP-defined limits.
* Implement MandateRegistry, versioning, and width, center-deviation, drift, slippage, reward, cooldown, and status constraints.
* Bind execution context to mandate ID, vault, selected proposal, execution ID, expiry, and expected range; never trust arbitrary hookData alone.
* Test forged, stale, expired, mismatched, and replayed execution contexts.
Deliverable: hook permits only the approved vault operation for the active mandate.
Phase 4 — Keeper registration and proposal market
Goal: Demonstrate genuine competition among independent keepers.
* Implement KeeperRegistry, minimum stake, round lifecycle, proposal submission, hard constraints, score library, and deterministic tie-breakers.
* Run three distinct keeper wallets/agents (tight, balanced, and wide); each reads state independently and submits its own onchain proposal.
* Demonstrate at least one invalid proposal rejected by a hard constraint.
Deliverable: three keeper accounts submit competing proposals and the coordinator deterministically selects the expected eligible proposal.
Phase 5 — Selected execution, reward, and reputation
Goal: Complete the end-to-end marketplace transaction.
* Recheck tick, max drift, mandate version, deadline, and vault status onchain; execute the migration via PositionVault and PositionManager.
* Verify the hook callback and active context; pay reward only after successful execution; update onchain keeper records.
* Test duplicate execution, expired proposal, failed PositionManager call, unauthorized keeper, and no reward after failure.
Deliverable: one transaction changes a real v4 position, exercises the hook, pays the selected keeper, and records the outcome.
Phase 6 — Frontend, design fidelity, and indexer
Goal: Make the protocol understandable and easy for judges to operate.
* Inspect frontend/design/template.html before coding; reproduce its layout, typography, colors, spacing, cards, and responsive behavior in reusable components.
* Implement LP mandate/position screens, keeper registration and proposal screens, score breakdown, execution history, pause, and exit.
* Read authoritative policy and position state from chain; refresh after transactions and show clear failure reasons.
Deliverable: interactive frontend that demonstrates the LP and keeper workflows and follows the supplied design reference.
Phase 7 — Test coverage, security, and local demo hardening
Goal: Make the project robust enough for independent evaluation.
* Complete Foundry unit, hook integration, PositionManager integration, and security tests for success, rejection, stale context, replay, drift/slippage, failed execution, reward, and exit.
* Run a clean-clone setup using only the root .env; ensure both tests and frontend work.
* Measure demo metrics and prepare architecture diagrams/screenshots.
Deliverable: reproducible local demo, passing critical tests, and complete evidence.
Phase 8 — Optional public testnet deployment
Goal: Improve judge verification with a public deployment where feasible.
* Verify compatible PoolManager/PositionManager deployments, deploy the hook with the correct flags, create a hooked pool, seed test assets, and execute a public rebalance.
* Verify contracts where supported and record chain ID, addresses, and transaction hashes; keep a local Anvil fallback.
Deliverable: public testnet showcase if time and infrastructure permit. Testnet deployment is not a Hookathon binary qualification.
Phase 9 — Submission and presentation
Goal: Satisfy every binary qualification and present evidence against the weighted rubric.
* Make the repository public and check the exact final branch; write the root README with setup, hook details, partner code locations, tests, demo, and limitations.
* Complete docs/submission-checklist.md and docs/code-provenance.md; submit both progress updates using the issued Project ID.
* Record a human-narrated video no longer than five minutes; do not use an AI voice; show the actual hook path and a complete rebalance.
* Check video accessibility; final form uses Uniswap Hook Incubator (UHI), original participant cohort, and only partner tracks actually implemented.
Deliverable: one eligible Hookathon final submission with an evidence-backed pitch.
29. Repository Structure Proposal
Use the existing repository layout. Do not create additional top-level directories. Keep Solidity contracts and keeper agents under backend/, user-facing code under frontend/, documentation under docs/, and diagrams/screenshots/demo assets under assets/. Preserve frontend/design/template.html unchanged.
RebalanceX/
├── frontend/  # Existing
│   ├── design/template.html  # Existing UI reference; preserve
│   ├── app/  # Next.js routes/pages
│   ├── components/  # Reusable UI
│   ├── hooks/  # React hooks
│   ├── lib/  # wagmi/viem and API clients
│   └── public/  # Static assets
├── backend/  # Existing
│   ├── contracts/  # Foundry project
│   │   ├── src/  # Solidity contracts/libraries
│   │   ├── test/  # Unit, integration, security tests
│   │   ├── script/  # Deployment/demo scripts
│   │   └── foundry.toml
│   ├── keepers/  # Three independent keeper agents
│   ├── api/  # Read APIs and transaction helpers
│   └── indexer/  # Event indexing/read models
├── docs/  # Existing
│   ├── architecture.md, hook-design.md, mandate-spec.md
│   ├── scoring.md, keeper-api.md, security.md
│   ├── testing.md, deployment.md, demo-script.md
│   ├── submission-checklist.md, partner-integrations.md
│   └── code-provenance.md
├── assets/  # Existing
│   ├── diagrams/
│   ├── screenshots/
│   └── demo/
├── .env  # Single shared local env; never commit
├── .gitignore  # Single root ignore file
├── README.md  # Required public repo entry point
└── LICENSE  # Recommended open-source license
29.1 Root .env policy
* One root .env is the only live local configuration file. Do not create frontend/.env, backend/.env, per-keeper .env files, or nested .env.example files.
* Root .gitignore must ignore /.env, node_modules/, .next/, dist/, Foundry out/, cache/, broadcast/, coverage, logs, and OS metadata.
* Never commit private keys, seed phrases, RPC/API credentials, or real user data.
* Backend/keeper processes load the root .env through an explicit resolved path. Frontend browser code receives only explicitly allowlisted public values.
* Because Next.js launched inside frontend/ does not automatically load the parent .env, document a root-level launcher that loads it into the process environment. Do not copy secrets into a second file.
* Use distinct root variables for KEEPER_ALPHA, KEEPER_BETA, and KEEPER_GAMMA; never reuse keeper keys.
29.2 README as a judging artifact
The root README must include the problem, differentiator, architecture, hook permissions/callbacks, PositionManager flow, mandate/scoring rules, setup, test commands, local/testnet demo, addresses where applicable, demo video link, limitations, license, and a partner-integration map with exact files/contracts/functions. If no partner technology is integrated, state “No partner integrations”; do not list future plans as completed work.
30. Success Metrics
30.1 Core product success
The MVP succeeds if:
* One LP creates a managed v4 position.
* One mandate is stored onchain.
* Three keepers independently submit valid proposals.
* At least one invalid proposal is rejected.
* Coordinator deterministically selects the expected winner.
* The selected keeper triggers a real PositionManager range migration.
* RebalanceXHook validates the liquidity modification.
* Keeper receives reward only after successful execution.
* LP can pause and exit.
30.2 Technical success
* All critical Foundry tests pass.
* Hook callback tests use the real PoolManager call path.
* PositionManager migration integration test passes.
* Position token ID and range are correct after rebalance.
* Failed execution preserves state and does not pay reward.
* Deployment scripts are reproducible.
* Frontend state is reconciled with chain.
30.3 Showcase success
* Public or local demo can be completed from documented steps.
* Repository contains the hook, vault, coordinator, keeper registry, and tests.
* Contract addresses and transaction hashes are available.
* Team can explain why RebalanceX uses both a hook and an external keeper process.
* Demo clearly distinguishes simulated keeper algorithms from protocol-enforced onchain selection and execution.
* Public GitHub repository is accessible and the correct final branch is linked.
* A human-narrated video of five minutes or less is accessible to judges; no AI voice is used.
* README lists only actual partner integrations and exact code locations, or explicitly states No partner integrations.
* Code provenance identifies new Hookathon work and attributes reused templates/libraries.
* The project has both Foundry tests and an interactive frontend, although the eligibility rule requires at least one.
31. Future Roadmap
V1.1 — Stronger keeper economics
* Robust lock/bond system.
* Slashing for objectively attributable non-performance.
* Commit-reveal or private proposal modes.
* Keeper service-level history and richer performance measures.
V1.2 — More mandate options
* More strategy templates.
* Different trigger types.
* TWAP/oracle-aware drift checks.
* Dynamic reward markets.
* Per-mandate keeper allow/deny lists.
V1.3 — Broader Uniswap v4 support
* Multiple pools.
* Additional pool configurations and fee modes.
* More complete fee collection and position analytics.
* Support for externally held PositionManager NFTs with explicit delegation.
V1.4 — Automation network integration
* Reactive/event-driven monitoring.
* Third-party keeper operators.
* Redundant monitoring providers.
* Public keeper SDK and standard agent interfaces.
V2 — Portfolio-level management
* Multiple positions managed under one LP mandate.
* Cross-pool capital allocation.
* Strategy risk budgeting across pools.
* Portfolio-level keeper competition.
Cross-chain management and portfolio reallocation should only be introduced after the single-position lifecycle and execution safety are proven.
32. Final Product Definition
RebalanceX is a permissionless marketplace for active liquidity management on Uniswap v4. LPs create managed positions and define onchain constraints for how those positions may be rebalanced. Independent keepers monitor market conditions and compete by submitting candidate ranges and execution terms. The RebalanceX Coordinator validates and scores proposals, selects the most suitable eligible plan, and authorizes a PositionVault to execute the migration through Uniswap v4's PositionManager. RebalanceXHook validates the relevant liquidity modification callbacks against the active mandate and execution context. Successful keepers receive LP-funded rewards and build an onchain performance record.
The MVP focuses on one verifiable capability:
A liquidity provider can set explicit management constraints, receive competing keeper proposals, and have a selected keeper execute a real Uniswap v4 position rebalance through a custom hook that enforces the mandate, without giving the keeper direct control of LP principal.
33. Important Technical References
Uniswap v4 official documentation
1. Architecture — hooks, singleton design, and flash accounting:
https://developers.uniswap.org/docs/protocols/v4/concepts/architecture
2. Hooks — lifecycle callbacks, permissions, hook-address requirements, and pool hook behavior:
https://developers.uniswap.org/docs/protocols/v4/concepts/hooks
3. Liquidity Hooks — beforeAddLiquidity, afterAddLiquidity, beforeRemoveLiquidity, and afterRemoveLiquidity:
https://developers.uniswap.org/docs/protocols/v4/guides/hooks/liquidity-hooks
4. Hook Deployment — permission flags and HookMiner / CREATE2 deployment pattern:
https://developers.uniswap.org/docs/protocols/v4/guides/hooks/hook-deployment
5. Position Manager — command-based position management:
https://developers.uniswap.org/docs/protocols/v4/guides/position-manager
6. Managing Liquidity — minting, increasing, decreasing, and collecting fees through PositionManager:
https://developers.uniswap.org/docs/protocols/v4/guides/managing-liquidity/overview
7. StateView — offchain pool-state reads for frontend, analytics, and keepers:
https://developers.uniswap.org/docs/protocols/v4/guides/state-view
8. v4-template — official Foundry hook starter with a preconfigured test environment:
https://github.com/uniswapfoundation/v4-template
9. v4-core — Uniswap v4 core contracts:
https://github.com/Uniswap/v4-core
10. v4-periphery — PositionManager and periphery contracts:
https://github.com/Uniswap/v4-periphery
Uniswap Build with Us
Build with Us: https://developers.uniswap.org/docs/ecosystem/builder-support/build-with-us
Relevant program context:
* Hook routing allowlisting is relevant only if RebalanceX wants its hooked pool considered by the Uniswap Labs routing algorithm/interfaces. It is a routing-compatibility review, not a security audit or endorsement.
* Custom Hooks is a potential support path for teams building bespoke hook infrastructure.
* Permissioned Pools are not required for the RebalanceX MVP unless the underlying asset itself needs transfer/access restrictions.
Implementation notes
* Pin dependency versions and use the matching official interfaces rather than copying outdated snippets.
* Confirm hook callback caller semantics from the exact pinned PositionManager implementation.
* Confirm the exact action encoding and token-delta resolution for a full position migration in Foundry before implementing the frontend.
* Treat current tick/spot price as an observable state, not a forecast or manipulation-proof oracle.
End of Product Requirements Document
34. Hookathon Context and UHI11 Positioning
34.1 Hookathon objective
The Hookathon is the build phase at the end of the Uniswap Hook Incubator. The final project must contain a valid custom Uniswap v4 hook (or an exception approved by Atrium Academy before the deadline), functional code written during the Hookathon period, and a verifiable presentation. Multiple ideas may be submitted at the idea stage, but each developer/team may submit only one final hook project.
34.2 UHI11 theme alignment
UHI11 focuses on Active Management & Curation: empowering curators and automated strategies to actively manage and rebalance liquidity positions through hooks. RebalanceX aligns through LP-defined mandates and independent keepers competing to manage concentrated liquidity. The pitch must explain the curation/competition layer, not merely describe automated range adjustment.
34.3 Originality and competitive differentiation
The public Request for Hooks material already includes Auto-Position Rebalancing and Keeper Activity Hook concepts, and UHI11 examples include vault/token-gated hooks, curated LP networks, auto-rebalancing, and performance/strategy hooks. RebalanceX must not claim that automated rebalancing or keeper activity alone is unprecedented. Its differentiator is the combination of:
* Open competition: multiple independent keepers submit proposals for the same LP mandate instead of one LP-selected bot acting alone.
* LP-defined execution boundary: the LP sets hard range, drift, slippage, reward, cooldown, and exit constraints.
* Transparent selection: hard filters, deterministic scoring, and tie-breakers are visible and reproducible.
* Hook-enforced execution: RebalanceXHook validates liquidity callbacks against the active selected proposal and registered vault context.
* Onchain accountability: execution outcomes and keeper rewards/performance counters are recorded.
The pitch should compare RebalanceX with a conventional single-keeper auto-rebalancer and explain what is permissionless, competitive, verifiable, and constrained. Do not claim that no comparable project exists unless a documented competitive review supports that claim.
34.4 Required product narrative
RebalanceX turns Uniswap v4 liquidity management into an open competition: LPs set the rules, independent keepers propose ranges, and a custom hook enforces the selected strategy during real position changes.
35. Hookathon Binary Qualifications and Submission Gates
These are pass/fail eligibility requirements, not optional polish. The team must maintain docs/submission-checklist.md and verify every item before final submission.
Binary qualification
	Pass/fail requirement
	RebalanceX evidence / release gate
	Public GitHub repo
	Public; correct repo and branch linked
	Public repository, correct final branch, clean README setup, no secrets
	Demo/explainer video
	Accessible, no more than 5 minutes, no AI voice
	Human-narrated video demonstrating the hook and complete flow; test link logged out
	Valid Uniswap v4 hook
	Valid hook or pre-approved exception
	Hook source, matching permission bits/mined address, pool initialized with hook, callback integration tests
	Written and workable code
	Functional code created during Hookathon
	New feature commits and working behavior; not only mock UI or concept
	README partner integrations
	Names actual partners and code locations, or states No partner integrations
	README integration map with exact files/contracts/functions and test/demo evidence
	Returning-team new code
	Only new work since prior judged submission counts
	Identify pre-existing work; isolate new code if applicable
	Originality / attribution
	No uncredited copied code
	Credit templates, workshops, libraries, adapted snippets; no copied team projects
	Functionality evidence
	Unit tests OR interactive frontend
	RebalanceX targets both Foundry tests and an interactive UI
	

35.1 Valid hook gate
A valid RebalanceXHook must compile against the pinned v4 interfaces, implement its declared callbacks, be deployed at an address with matching permission bits, be included in the pool PoolKey at initialization, and be called by the actual PoolManager path during a PositionManager liquidity operation. Tests must prove that valid mandate operations pass and unauthorized/out-of-mandate changes revert. A PositionManager-only application with no functioning hook must not be assumed to qualify. Any exception requires prior written approval from Atrium Academy.
35.2 Testnet status
A public testnet deployment is not mandatory under the supplied Hookathon guidelines. It is desirable if a compatible PoolManager and PositionManager deployment is available and time permits. If not, provide a reproducible local Anvil environment, a valid hook, tests, and/or interactive frontend. Label local execution clearly; never present it as a public testnet transaction.
35.3 Team submission constraints
* Only one final Hookathon project may be submitted per developer/team; RebalanceX is the selected final project in this PRD.
* Use the Project ID from the initial idea submission email for progress updates (format similar to HK-UHI#-####).
* Only one team member needs to submit each progress update.
* Submit Progress Update 1 and Progress Update 2 using the event forms and original Project ID; use current organizer-provided deadlines/forms.
* Final submission type must be Uniswap Hook Incubator (UHI).
* Select the cohort the developer originally participated in; alumni select their graduated cohort, not the current cohort.
* Select only sponsor/partner tracks for which an implemented and verifiable integration exists.
36. Weighted Judging Rubric and RebalanceX Evidence Plan
Judges score eligible submissions from 0–5 in each category and apply the stated weights. Build and record evidence for every category; do not rely on pitch claims alone.
Category
	Weight
	RebalanceX evidence to build
	Original Idea
	30%
	Differentiate from a standard auto-rebalancer: multiple competing keepers, LP mandates, deterministic proposal selection, and public performance record. Acknowledge overlap with public auto-rebalancing/keeper requests.
	Unique Execution
	25%
	Three independent agents, hard filters, weighted scoring/tie-breakers, hook-enforced context, PositionManager migration, bounded rewards, onchain execution history.
	Impact
	20%
	Measure out-of-range time, trigger-to-execution time, proposal count, execution success rate, gas, reward, and LP constraints. Do not promise yield or IL reduction.
	Functionality
	15%
	Passing Foundry tests, actual PoolManager callback, real PositionManager migration, rejected cases, keeper payment, LP exit, interactive frontend.
	Presentation Pitch
	10%
	Human-narrated video under five minutes covering problem, hook, market, actual transaction, and impact/limitations.
	

36.1 Demo metrics
* Number of eligible keepers and number of proposals received.
* Number of proposals rejected by hard constraints.
* Proposal score breakdown and selected keeper.
* Tick/range before and after rebalance.
* Trigger-to-proposal and trigger-to-execution time in the demo.
* Gas used and keeper reward paid.
* Confirmation that LP principal remained in the vault.
* Confirmation that invalid proposals/unauthorized liquidity calls reverted.
If keeper strategies are simulated locally, label them as independent demo agents. Do not imply they are live third-party operators or that testnet execution proves mainnet economics.
37. Mandatory Demo and Video Specification
37.1 Video constraints
* Maximum duration is 5 minutes. Target 4:30–4:50 to leave a margin.
* Use human-recorded narration. Do not use AI-generated voices.
* The link must be accessible to judges without requesting access.
* Show the actual hook interaction and transaction/test evidence; do not substitute a frontend animation.
* Identify whether the demonstration is local or testnet.
37.2 Suggested 4:45 storyboard
Time
	Segment
	Must show
	0:00–0:30
	Problem/product
	LP management burden, single-keeper limitation, RebalanceX value proposition
	0:30–1:05
	Architecture
	LP mandate → keepers → coordinator → vault/PositionManager → hook; explain hook vs keeper roles
	1:05–1:50
	LP setup
	Connect wallet, create mandate, deposit test tokens, show v4 token ID/range
	1:50–2:45
	Competition
	Three keepers, proposals, invalid proposal, filters, scores, selected keeper
	2:45–3:45
	Onchain rebalance
	PositionManager transaction, hook evidence, old/new range, vault balances, reward payout
	3:45–4:20
	Security/tests
	Unauthorized rejection, no reward after failed execution, LP exit, Foundry test result
	4:20–4:45
	Impact/close
	Measured metrics, differentiation, limitations, repo/video links
	

37.3 Video quality checklist
* Audio is clear; narration is human.
* No AI voice; duration is under 5 minutes.
* Browser/terminal text is legible.
* The demo environment is labelled local or testnet.
* The submitted branch matches the code shown.
* Rehearse before recording and verify the link from a logged-out browser.
38. README, Partner Integration, and Code Provenance Requirements
38.1 Required README content
* RebalanceX name and one-sentence summary; problem and target user.
* Originality/differentiator versus conventional single-keeper rebalancers.
* Architecture diagram and end-to-end flow.
* Exact Uniswap v4 hook permissions and callback behavior.
* PositionManager execution path and supported actions.
* Mandate fields, proposal filters, scoring formula, and tie-breakers.
* Contract map with exact source paths and key functions.
* Prerequisites, root .env setup, local setup, tests, and demo commands.
* Local/testnet addresses and transaction hashes where available.
* Demo video link, limitations, security assumptions, license.
* Partner integrations actually implemented, with exact code locations and evidence; or “No partner integrations”.
38.2 Code provenance and originality
Maintain docs/code-provenance.md with component, origin (new code / official template / third-party library / adapted example), source URL, modified files, attribution, and whether it was part of a prior judged submission. Use standard dependencies and official templates where appropriate, but do not directly copy another team project or present tutorial code as original work.
38.3 Partner integration claims
Only implemented, testable integrations in the public repository may be selected in the final form. A future plan to use Reactive Network, an oracle, an indexer, or any sponsor tool is not an integration. If only Uniswap v4 is integrated, state that accurately and do not claim a sponsor track.
39. Final Submission Package and Event Operations
Asset
	Required content
	Location/reference
	Public GitHub repository
	Correct public URL and final branch
	GitHub link
	Working hook
	Hook source and permission/deployment/test configuration
	backend/contracts/src/
	Functional code
	New Hookathon-period functionality
	Commit history/source files
	Functional evidence
	Foundry tests and interactive frontend (build both)
	backend/contracts/test/; frontend/
	README
	Setup, architecture, integrations, demo and limitations
	Root README.md
	Demo video
	Human-narrated; ≤5 minutes; accessible
	Submission link; keep source/reference in assets/demo/
	Diagrams/screenshots
	Architecture and key interaction screenshots
	assets/diagrams/; assets/screenshots/
	Deployment/test evidence
	Addresses, chain ID, tx hashes, test output
	docs/deployment.md; docs/testing.md
	Submission checklist
	Binary gates checked
	docs/submission-checklist.md
	Code provenance
	New/reused code and attribution
	docs/code-provenance.md
	

39.1 Final form checklist
* Confirm Project ID from the initial idea submission email.
* Confirm this is the only final hook project for the developer/team.
* Select Submission Type: Uniswap Hook Incubator (UHI).
* Select the correct original participant cohort; alumni select their graduated cohort.
* Select only partner tracks with implemented integrations.
* Add the public GitHub repo and exact final branch.
* Add the accessible demo video and verify it is no longer than five minutes.
* Check README partner integration map or “No partner integrations”.
* Confirm valid hook and functional code; verify tests and/or interactive frontend.
39.2 Progress updates
Track Progress Update 1 (one week into the Hookathon) and Progress Update 2 (two weeks into the Hookathon) in docs/submission-checklist.md. Use the original Project ID. Only one team member needs to submit each update. Do not rely on dates or form URLs copied into this PRD; use the latest organizer-provided instructions.
40. Hookathon Go/No-Go Release Checklist
40.1 Eligibility gates
* ☐ Public GitHub repository is accessible.
* ☐ Correct final branch is linked and contains submitted code.
* ☐ Valid RebalanceXHook is deployed/mined correctly, attached to a v4 pool, and exercised through actual PoolManager callbacks, or a written exception was approved by Atrium before deadline.
* ☐ Functional code was written during the Hookathon period.
* ☐ If a returning team, claimed eligible work is new since the prior judged submission.
* ☐ Code is original or appropriately attributed; no uncredited copied project code.
* ☐ README lists actual partner integrations and code locations or says “No partner integrations”.
* ☐ At least one of tests or interactive frontend is complete; RebalanceX targets both.
* ☐ Demo video is accessible, human-narrated, and no more than five minutes.
40.2 Quality gates for a competitive score
* ☐ LP mandate can be created and enforced onchain.
* ☐ Three independent keeper agents submit proposals.
* ☐ Invalid proposals are rejected by hard constraints.
* ☐ Proposal scores and tie-break rules are deterministic and visible.
* ☐ Only the selected proposal can execute.
* ☐ PositionManager performs a real range migration.
* ☐ RebalanceXHook is demonstrably involved in the actual liquidity change.
* ☐ LP principal remains in the vault; keeper reward is paid only after success.
* ☐ LP pause and emergency exit work.
* ☐ Foundry tests cover success, rejection, stale proposal, replay, failed execution, unauthorized liquidity modification, and exit.
* ☐ Frontend follows frontend/design/template.html.
* ☐ Demo metrics are measured, not invented.
* ☐ Video explains why RebalanceX is more than basic auto-rebalancing.
40.3 Clean-clone review
A team member who did not write the deployment/demo script should clone the public repository, follow only the README, configure the single root .env, run tests, launch the frontend, and complete the local demo. Resolve undocumented manual steps before final submission.
41. Updated Final Product Definition
RebalanceX is a permissionless marketplace for active liquidity management on Uniswap v4. LPs create a vault-managed position and set onchain constraints for how it may be rebalanced. Independent keepers monitor pool conditions and compete by submitting candidate tick ranges and execution terms. The RebalanceX Coordinator filters proposals against hard mandate rules, calculates and exposes a deterministic score, selects a proposal, and authorizes the PositionVault to migrate the position through Uniswap v4 PositionManager. The custom RebalanceXHook validates liquidity modification callbacks against the registered vault and active selected execution context. Successful execution triggers an LP-funded keeper reward and an onchain performance record.
The core Hookathon contribution is not simply automatic range adjustment. It is the combination of competitive keeper curation, LP-defined execution constraints, transparent proposal selection, and hook-enforced position changes.
The MVP succeeds when a judge can create a mandate, observe multiple keeper proposals, verify why one was selected, execute a real Uniswap v4 range migration, inspect the hook enforcement, and confirm that the LP retains control through pause and exit functions.
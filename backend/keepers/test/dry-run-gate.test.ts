import assert from "node:assert/strict";
import test from "node:test";

import {keeperDryRun} from "../src/config.js";

const set = (name: string, value: string | undefined): void => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

test("a keeper sends a transaction only with both explicit opt-ins", () => {
  // The root `.env` records KEEPER_DRY_RUN=0, so this case is what a hand-started workspace
  // script reads. It must stay in monitoring mode instead of spending testnet funds.
  set("KEEPER_SUBMIT", undefined);
  set("KEEPER_DRY_RUN", "0");
  assert.equal(keeperDryRun(), true, "KEEPER_DRY_RUN=0 alone must stay dry");

  set("KEEPER_SUBMIT", "1");
  assert.equal(keeperDryRun(), false, "both opt-ins enable submission");

  set("KEEPER_DRY_RUN", undefined);
  assert.equal(keeperDryRun(), true, "KEEPER_SUBMIT=1 without KEEPER_DRY_RUN=0 stays dry");

  set("KEEPER_DRY_RUN", "1");
  assert.equal(keeperDryRun(), true, "KEEPER_DRY_RUN=1 always stays dry");

  set("KEEPER_SUBMIT", undefined);
  set("KEEPER_DRY_RUN", undefined);
  assert.equal(keeperDryRun(), true, "a fresh checkout never sends");
});

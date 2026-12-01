import assert from "node:assert/strict";
import test from "node:test";

import {canEmergencyExit} from "../lib/portfolioExit";

const owner = {connected: true, supportedChain: true, isOwner: true};

test("the owner can exit while a round is open, active or paused", () => {
  assert.equal(canEmergencyExit({...owner, status: 1}), true);
  assert.equal(canEmergencyExit({...owner, status: 2}), true);
});

test("exit stays closed for a foreign wallet, the wrong chain, and a closed vault", () => {
  assert.equal(canEmergencyExit({...owner, isOwner: false, status: 1}), false);
  assert.equal(canEmergencyExit({...owner, connected: false, status: 1}), false);
  assert.equal(canEmergencyExit({...owner, supportedChain: false, status: 1}), false);
  assert.equal(canEmergencyExit({...owner, status: 4}), false);
  assert.equal(canEmergencyExit({...owner, status: 0}), false);
});

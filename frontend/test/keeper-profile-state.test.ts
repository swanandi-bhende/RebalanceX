import assert from "node:assert/strict";
import test from "node:test";

import {
  keeperEligibilityLabel,
  keeperProfileState,
  walletKeeperRoleLabel,
  walletLpRoleLabel,
  walletMatchesAddress,
} from "../lib/keeperProfileState";

test("keeper status is unknown until its configured registry read succeeds", () => {
  assert.equal(keeperProfileState({configured: false, loading: false, error: false}), "unconfigured");
  assert.equal(keeperProfileState({configured: true, loading: true, error: false}), "loading");
  assert.equal(keeperProfileState({configured: true, loading: false, error: true}), "error");
  assert.equal(keeperProfileState({configured: true, loading: false, error: false, status: 0}), "not-registered");
  assert.equal(keeperProfileState({configured: true, loading: false, error: false}), "unknown");
  assert.equal(keeperProfileState({configured: true, loading: false, error: false, status: 1}), "active");
  assert.equal(keeperProfileState({configured: true, loading: false, error: false, status: 2}), "jailed");
  assert.equal(keeperProfileState({configured: true, loading: false, error: false, status: 3}), "unknown");
});

test("eligibility is not reported as false while the registry read is pending or unavailable", () => {
  assert.equal(keeperEligibilityLabel({loading: true, error: false}), "Checking eligibility");
  assert.equal(keeperEligibilityLabel({loading: false, error: true}), "Eligibility unavailable");
  assert.equal(keeperEligibilityLabel({loading: false, error: false, eligible: undefined}), "Eligibility unavailable");
  assert.equal(keeperEligibilityLabel({loading: false, error: false, eligible: false}), "Not eligible");
  assert.equal(keeperEligibilityLabel({loading: false, error: false, eligible: true}), "Eligible");
});

test("the header reports an unreadable registry as unavailable, not as an empty role", () => {
  assert.equal(walletKeeperRoleLabel({loading: true, error: false, registered: false}), "Checking…");
  assert.equal(walletKeeperRoleLabel({loading: false, error: true, registered: false}), "Unavailable");
  assert.equal(walletKeeperRoleLabel({loading: false, error: true, registered: true}), "Unavailable");
  assert.equal(walletKeeperRoleLabel({loading: false, error: false, registered: false}), "Not registered");
  assert.equal(walletKeeperRoleLabel({loading: false, error: false, registered: true}), "Registered");

  assert.equal(walletLpRoleLabel({loading: true, error: false, count: 0}), "Checking…");
  assert.equal(walletLpRoleLabel({loading: false, error: true, count: 0}), "Unavailable");
  assert.equal(walletLpRoleLabel({loading: false, error: true, count: 3}), "Unavailable");
  assert.equal(walletLpRoleLabel({loading: false, error: false, count: 0}), "No positions yet");
  assert.equal(walletLpRoleLabel({loading: false, error: false, count: 1}), "1 position");
  assert.equal(walletLpRoleLabel({loading: false, error: false, count: 6}), "6 positions");
});

test("wallet authorization follows the connected address case-insensitively", () => {
  const owner = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const other = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  assert.equal(walletMatchesAddress(owner.toUpperCase().replace("0X", "0x"), owner), true);
  assert.equal(walletMatchesAddress(other, owner), false);
  assert.equal(walletMatchesAddress(undefined, owner), false);
});

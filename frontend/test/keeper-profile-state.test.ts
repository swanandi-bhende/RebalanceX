import assert from "node:assert/strict";
import test from "node:test";

import {
  keeperOnboardingHint,
  keeperOnboardingLabel,
  keeperOnboardingState,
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

test("a registered keeper without enough stake is not shown as unregistered or eligible", () => {
  const base = {
    configured: true,
    loading: false,
    error: false,
    status: 1,
    minStake: 10n ** 18n,
  };
  assert.equal(keeperOnboardingState({...base, eligible: false, stake: 5n * 10n ** 17n}), "insufficient-stake");
  assert.equal(keeperOnboardingState({...base, eligible: false, stake: 10n ** 18n}), "not-eligible");
  assert.equal(keeperOnboardingState({...base, eligible: false}), "not-eligible");
  assert.equal(keeperOnboardingState({...base, eligible: true, stake: 5n * 10n ** 17n}), "eligible");
  assert.equal(keeperOnboardingState({...base, status: 0}), "not-registered");
  assert.equal(keeperOnboardingState({...base, status: 2}), "jailed");
  assert.equal(keeperOnboardingState({...base, status: 7}), "unknown");
});

test("an unreadable registry is never reported as unregistered", () => {
  assert.equal(
    keeperOnboardingState({configured: true, loading: true, error: false, status: 1, eligible: true}),
    "loading",
  );
  assert.equal(
    keeperOnboardingState({configured: true, loading: false, error: true, status: 1, eligible: true}),
    "error",
  );
  assert.equal(
    keeperOnboardingState({configured: false, loading: false, error: false}),
    "unconfigured",
  );
  assert.equal(
    keeperOnboardingState({configured: true, loading: false, error: false}),
    "unknown",
  );
  assert.equal(
    keeperOnboardingState({configured: true, loading: false, error: false, status: 1}),
    "unknown",
  );
  assert.equal(keeperOnboardingLabel("error"), "Registration unavailable");
});

test("the next step names the minimum stake and never promises rewards", () => {
  const hint = keeperOnboardingHint({
    state: "insufficient-stake",
    symbol: "RXUSD",
    minStake: 10n ** 16n,
    decimals: 18,
  });
  assert.match(hint, /0\.01 RXUSD/);
  assert.match(hint, /eligible/);
  assert.doesNotMatch(hint, /reward|yield|profit|APR/i);

  const unreadable = keeperOnboardingHint({state: "error", symbol: "RXUSD"});
  assert.match(unreadable, /Retry/);
  assert.doesNotMatch(unreadable, /not registered/i);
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

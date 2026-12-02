import assert from "node:assert/strict";
import {readdirSync, readFileSync, statSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";

function filesUnder(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) filesUnder(path, out);
    else if (path.endsWith(".tsx")) out.push(path);
  }
  return out;
}

function stringLiterals(source: string): string[] {
  return [...source.matchAll(/"([^"\\]|\\.)*"|'([^'\\]|\\.)*'/g)].map((match) => match[0]);
}

test("public pages do not describe RebalanceX as V1 or V2", () => {
  const root = new URL("..", import.meta.url).pathname;
  const paths = [...filesUnder(join(root, "app")), ...filesUnder(join(root, "components"))];
  const hits: string[] = [];
  for (const path of paths) {
    for (const literal of stringLiterals(readFileSync(path, "utf8"))) {
      if (/\bV1\b|\bV2\b/.test(literal)) hits.push(`${path}: ${literal}`);
    }
  }
  assert.deepEqual(hits, []);
});

test("judge docs describe one product and do not call the demo tokens networks", () => {
  const docs = ["demo-runbook.md", "getting-test-tokens.md", "wallet-setup.md"].map((name) =>
    readFileSync(new URL(`../../docs/${name}`, import.meta.url), "utf8"),
  );
  for (const doc of docs) {
    assert.doesNotMatch(doc, /\bV1\b|\bV2\b/);
    assert.match(doc, /Base Sepolia/);
  }
  assert.match(docs[1], /not networks/);
  assert.match(docs[2], /wallet_watchAsset|Adding a token/);
});

#!/usr/bin/env node
/**
 * ABI drift check.
 *
 * Every ABI string in the three TypeScript packages (`frontend/lib/abis.ts`,
 * `backend/shared/src/abis.ts`, `backend/keepers/src/abis.ts`) is canonicalised and looked up in the
 * union of every ABI emitted by `forge build` (including the vendored Uniswap v4 and ERC20 sources).
 * A typo in an argument type changes the 4-byte selector, so this catches a class of bug that a
 * TypeScript typecheck cannot see.
 *
 * Run after `npm run contracts:build`:  node scripts/check-abis.mjs
 * Exits 1 and prints the offending signatures when something does not match.
 */
import {readFileSync, readdirSync, statSync} from "node:fs";
import {join} from "node:path";

const OUT = "backend/contracts/out";
const SOURCES = ["frontend/lib/abis.ts", "backend/shared/src/abis.ts", "backend/keepers/src/abis.ts"];

function canonical(signature) {
  const withoutReturns = signature.split(/\s+returns\b/)[0].trim();
  const open = withoutReturns.indexOf("(");
  const name = withoutReturns.slice(0, open);
  const body = withoutReturns.slice(open + 1, withoutReturns.lastIndexOf(")"));
  const parts = [];
  let depth = 0;
  let current = "";
  for (const char of body) {
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else current += char;
  }
  if (current.trim()) parts.push(current);
  const types = parts
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      if (part.startsWith("(")) {
        const inner = part.slice(1, part.lastIndexOf(")"));
        return `(${canonical(`f(${inner})`).slice(2, -1)})`;
      }
      return part.split(/\s+/)[0];
    });
  return `${name}(${types.join(",")})`;
}

function jsonFiles(directory) {
  const found = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) found.push(...jsonFiles(path));
    else if (entry.endsWith(".json")) found.push(path);
  }
  return found;
}

const compiled = new Set();
for (const file of jsonFiles(OUT)) {
  let artifact;
  try {
    artifact = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    continue;
  }
  if (!Array.isArray(artifact.abi)) continue;
  for (const entry of artifact.abi) {
    if (entry.type !== "function" && entry.type !== "event") continue;
    const args = (entry.inputs ?? []).map((input) =>
      input.type.startsWith("tuple") ? `(${input.components.map((part) => part.type).join(",")})` : input.type,
    );
    compiled.add(`${entry.name}(${args.join(",")})`);
  }
}

const used = new Map();
for (const source of SOURCES) {
  const text = readFileSync(source, "utf8");
  for (const match of text.matchAll(/"(function|event)\s+([^"]+)"/g)) {
    const signature = canonical(match[2]);
    if (!used.has(signature)) used.set(signature, new Set());
    used.get(signature).add(source);
  }
}

const missing = [...used.entries()].filter(([signature]) => !compiled.has(signature));

console.log(`compiled signatures: ${compiled.size}`);
console.log(`ABI strings checked: ${used.size}`);
console.log(`missing: ${missing.length}`);
for (const [signature, files] of missing) {
  console.log(`  ${signature}`);
  for (const file of files) console.log(`    used in ${file}`);
}
process.exit(missing.length === 0 ? 0 : 1);

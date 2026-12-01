#!/usr/bin/env node
// Adapted from qday-io/aevum-starter-kit (MIT License, PQA Labs)
// Verifies compiled Foundry bytecode contains zero Cancun-only opcodes unsupported on QDay Aevum (Shanghai EVM).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const CANCUN_ONLY = {
  0x49: "BLOBHASH",
  0x4a: "BLOBBASEFEE",
  0x5c: "TLOAD",
  0x5d: "TSTORE",
  0x5e: "MCOPY",
};

const outDir = process.argv[2] ?? "contracts/out";

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (name.endsWith(".json")) yield p;
  }
}

function findCancunOpcodes(hex) {
  const code = Buffer.from(hex.replace(/^0x/, ""), "hex");
  if (code.length === 0) return [];
  const metaLen = code.length >= 2 ? code.readUInt16BE(code.length - 2) + 2 : 0;
  const end = metaLen < code.length ? code.length - metaLen : code.length;
  const found = [];
  for (let i = 0; i < end; i++) {
    const op = code[i];
    if (CANCUN_ONLY[op]) found.push(`${CANCUN_ONLY[op]}@byte:${i}`);
    if (op >= 0x60 && op <= 0x7f) i += op - 0x5f; // skip PUSH1..PUSH32 immediate bytes
  }
  return found;
}

let checked = 0;
let failures = 0;

for (const file of walk(outDir)) {
  const artifact = JSON.parse(readFileSync(file, "utf8"));
  const target = Object.keys(artifact.metadata?.settings?.compilationTarget ?? {})[0] ?? "";
  if (!target.startsWith("src/")) continue;

  for (const [kind, hex] of [
    ["creation", artifact.bytecode?.object],
    ["runtime", artifact.deployedBytecode?.object],
  ]) {
    if (!hex || hex === "0x") continue;
    checked++;
    const bad = findCancunOpcodes(hex);
    if (bad.length > 0) {
      failures++;
      console.error(`FAIL ${target} (${kind}): ${bad.join(", ")}`);
    } else {
      const byteLen = (hex.replace(/^0x/, "").length / 2);
      console.log(`PASS ${target} (${kind}, ${byteLen} bytes): Shanghai-safe`);
    }
  }
}

if (checked === 0) {
  console.error(`No compiled src/ artifacts found in ${outDir}. Run forge build first.`);
  process.exit(1);
}
if (failures > 0) {
  console.error("Found Cancun-only opcodes! Set evm_version = \"shanghai\" in contracts/foundry.toml.");
  process.exit(1);
}
console.log(`OK: ${checked} bytecode blobs verified Shanghai-safe for QDay Aevum (Chain 44005).`);

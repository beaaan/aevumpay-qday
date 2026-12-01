#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const outPath = join(process.cwd(), "contracts", "out", "AevumPayVault.sol", "AevumPayVault.json");
const raw = JSON.parse(readFileSync(outPath, "utf8"));

const artifact = {
  contractName: "AevumPayVault",
  solcVersion: "0.8.24",
  evmVersion: "shanghai",
  optimizerRuns: 200,
  constructorArgDefaultToken: "0x456569838f1d43009A91ebA4263147Afd7233483",
  abi: raw.abi,
  bytecode: raw.bytecode.object,
  deployedBytecodeLength: raw.deployedBytecode.object.replace(/^0x/, "").length / 2,
};

mkdirSync(join(process.cwd(), "artifacts"), { recursive: true });
writeFileSync(join(process.cwd(), "artifacts", "AevumPayVault.json"), JSON.stringify(artifact, null, 2));
console.log(`Exported artifacts/AevumPayVault.json (${artifact.deployedBytecodeLength} runtime bytes, ${artifact.abi.length} ABI items)`);

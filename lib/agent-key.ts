import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type { Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";

/**
 * The agent's key is stored unencrypted, outside the repo, readable only by you.
 * The agent must be able to sign without asking for a password, and the key has
 * little power: the vault's rules apply to whoever holds it, and the owner can
 * replace it. Never put the owner's key here.
 */
export function agentKeyFile(): string {
  return process.env.MAROO_AGENT_KEY_FILE ?? path.join(homedir(), ".maroo-invoice-agent", "agent.key");
}

/** Create a new agent key. Refuses to overwrite an existing one. */
export function createAgentKey(file = agentKeyFile()): PrivateKeyAccount {
  if (existsSync(file)) {
    throw new Error(`An agent key already exists (${loadAgent(file).address}) in ${file}.`);
  }
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const key = generatePrivateKey();
  writeFileSync(file, key + "\n", { mode: 0o600, flag: "wx" });
  chmodSync(file, 0o600);
  return privateKeyToAccount(key);
}

export function loadAgent(file = agentKeyFile()): PrivateKeyAccount {
  if (!existsSync(file)) throw new Error("No agent key found. Run npm run agent:create first.");
  const key = readFileSync(file, "utf8").trim();
  // Do not echo the content: it may be a mistyped key.
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${file} does not contain a valid private key.`);
  return privateKeyToAccount(key as Hex);
}

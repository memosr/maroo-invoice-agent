import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { createAgentKey, loadAgent } from "../lib/agent-key.js";

describe("lib/agent-key", () => {
  const file = () => path.join(mkdtempSync(path.join(tmpdir(), "agent-key-")), "nested", "agent.key");

  it("creates a key only the user can read, and loads it back", () => {
    const f = file();
    const agent = createAgentKey(f);
    assert.equal(loadAgent(f).address, agent.address);
    if (process.platform !== "win32") assert.equal(statSync(f).mode & 0o777, 0o600);
  });

  it("never overwrites an existing key", () => {
    const f = file();
    createAgentKey(f);
    const before = readFileSync(f, "utf8");
    assert.throws(() => createAgentKey(f), /already exists/);
    assert.equal(readFileSync(f, "utf8"), before);
  });

  it("does not leak the file content when it is not a key", () => {
    const f = file();
    createAgentKey(f);
    writeFileSync(f, "secret words");
    assert.throws(() => loadAgent(f), (e: Error) => /valid private key/.test(e.message) && !e.message.includes("secret"));
  });
});

// Creates the agent's own wallet. Prints the address only, never the key.
import { agentKeyFile, createAgentKey } from "../lib/agent-key.js";
import { runScript } from "../lib/run.js";

await runScript(async () => {
  const agent = createAgentKey();
  console.log(`Agent address ${agent.address}`);
  console.log(`Key saved to  ${agentKeyFile()} (only you can read it)`);
});

// Opt-in live eval for flow@1 against the bundled sample project only.
// Not part of npm test. Does not set TNT_LIVE_COPILOT or TNT_PROVIDER_SMOKE_KEY.
//
// node --import tsx scripts/flow-live-eval.ts
// node --import tsx scripts/flow-live-eval.ts --budget 1

import {secretService} from '../server/ai/config.js';
import {runLiveEval} from '../server/ai/flow-live-eval.js';
import {createKeychainStore} from '../server/ai/keychain.js';

try {
  const result = await runLiveEval({
    argv: process.argv.slice(2),
    env: process.env,
    cwd: process.cwd(),
    log: line => console.log(line),
    readStoredKey: () => createKeychainStore().get(secretService('openrouter')),
  });
  process.exit(result.exitCode);
} catch (error) {
  console.log(error instanceof Error ? error.message : 'The live eval failed.');
  process.exit(1);
}

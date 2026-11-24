import { sleep } from "../../utils/sleep.js";
import { isClaudeCliProvider } from "../cli-output-records.js";
import { claudeCliSessionTranscriptHasContent } from "../command/attempt-execution.helpers.js";

/** Checks whether a Claude CLI session binding has reached its transcript file. */
export async function isCliBindingFlushed(
  sessionId: string | undefined,
  provider: string | undefined,
  workspaceDir?: string,
  options?: { skipTranscriptProbe?: boolean; env?: NodeJS.ProcessEnv },
): Promise<boolean> {
  if (!provider || !isClaudeCliProvider(provider)) {
    return true;
  }
  if (!sessionId) {
    return false;
  }
  // Warm-stdin sessions keep continuity in the managed stdio child and do not
  // write native transcripts. Probing them would always clear a valid binding.
  if (options?.skipTranscriptProbe) {
    return true;
  }
  for (const delayMs of [0, 50, 150]) {
    if (delayMs > 0) {
      await sleep(delayMs);
    }
    if (
      await claudeCliSessionTranscriptHasContent({ sessionId, workspaceDir, env: options?.env })
    ) {
      return true;
    }
  }
  return false;
}

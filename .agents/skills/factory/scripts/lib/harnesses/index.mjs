// The Harness seam: one adapter per harness. Build, install, the Guard and the Pi runner loop over
// HARNESSES (or pick one with harnessNamed) instead of knowing any harness themselves.
//
// Every adapter has:
//   name, vocabulary, webTools, hookMatcher
//   tools(access, { web })          its tool names for an Access Level (+ Web Access)
//   toolCall(raw)                   its payload as { tool, action, command, file, cwd, agent }
//   deny(reason)                    { payload, stderr? } in the form it expects a denial
//   renderAgent(source)             [{ path, text }] generated agent files
//   generatedFiles()                [{ path, text }] other generated files
//   install(where)                  { skill, trees, texts, result } install targets
//   settings(where, { skill, config })  [{ to, merge }] settings / hooks merges
import { antigravity } from './antigravity.mjs';
import { claude } from './claude.mjs';
import { pi } from './pi.mjs';

export { ACCESS_LEVELS, parseFrontmatter } from './shared.mjs';
export { mergeClaudeSettings } from './claude.mjs';

export const HARNESSES = [claude, antigravity, pi];

export function harnessNamed(name) {
  const harness = HARNESSES.find((h) => h.name === name);
  if (!harness) throw new Error(`Unknown harness '${name}' (use ${HARNESSES.map((h) => h.name).join(', ')})`);
  return harness;
}

// What every Harness adapter is built from. An adapter declares its tool vocabulary (each tool's
// Guard action), its tools per Access Level, its web tools and how its payload spells a tool call;
// defineHarness derives the rest (tools(), the hook matcher, toolCall()).
import path from 'node:path';

/**
 *   readonly       read and search only (interface-explorer)
 *   report         read, run commands, write one report file (reviewers)
 *   write          full code + shell access (slice-builder, pr-publisher)
 *   orchestrating  write + may spawn helper sub-agents where the harness allows (triage, spec)
 */
export const ACCESS_LEVELS = ['readonly', 'report', 'write', 'orchestrating'];

/** What the Guard reasons about: a shell command, a file edit, or anything else. */
export const ACTIONS = ['shell', 'edit', 'other'];

export const toPosix = (p) => p.replace(/\\/g, '/');
export const yamlString = (value) => JSON.stringify(String(value));
export const relativePosix = (from, to) => toPosix(path.relative(from, to));

const firstOf = (obj, keys) => {
  for (const key of keys) if (obj?.[key] !== undefined) return obj[key];
  return undefined;
};

/**
 * Build an adapter from its declaration:
 *   vocabulary  { toolName: 'shell' | 'edit' | 'other' }, every tool the harness has
 *   levels      { accessLevel: [toolName] }, without web tools
 *   webTools    tools an agent with Web Access gets on top of its level
 *   hooked      whether the Guard runs as a hook that needs a tool matcher (false: sees every call)
 *   fields      how the payload spells { name, input, command, file, cwd } (lists of keys, first wins)
 */
export function defineHarness({ name, vocabulary, levels, webTools = [], hooked = true, fields, ...rest }) {
  for (const [tool, action] of Object.entries(vocabulary)) {
    if (!ACTIONS.includes(action)) throw new Error(`${name}: tool '${tool}' has unknown action '${action}'`);
  }
  const guarded = Object.keys(vocabulary).filter((tool) => vocabulary[tool] !== 'other');
  return {
    name,
    vocabulary,
    webTools,
    /** The harness's tools for an Access Level, plus its web tools for an agent with Web Access. */
    tools(access, { web = false } = {}) {
      const tools = levels[access];
      if (!tools) throw new Error(`Unknown access level '${access}' (use ${ACCESS_LEVELS.join(', ')})`);
      return web ? [...tools, ...webTools] : [...tools];
    },
    /** The PreToolUse matcher that sends every shell and edit tool through the Guard (null: no hook). */
    hookMatcher: hooked ? guarded.join('|') : null,
    /** A tool call in this harness's payload, as the Guard sees it. */
    toolCall(raw = {}) {
      const tool = firstOf(raw, fields.name) ?? '';
      const input = firstOf(raw, fields.input) ?? {};
      return {
        tool,
        action: vocabulary[tool] ?? 'other',
        command: firstOf(input, fields.command),
        file: firstOf(input, fields.file),
        cwd: raw.cwd ?? firstOf(input, fields.cwd || []),
        agent: raw.agent_type ?? raw.agentType ?? process.env.FACTORY_AGENT ?? null,
      };
    },
    ...rest,
  };
}

/** Minimal frontmatter reader for the generated agent prompt files (flat `key: value` lines). */
export function parseFrontmatter(markdown) {
  const text = markdown.replace(/\r\n/g, '\n');
  const match = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return { meta: {}, body: text };
  const meta = {};
  for (const line of match[1].split('\n')) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    if (value.startsWith('"')) {
      try {
        value = JSON.parse(value);
      } catch {
        // keep the raw value
      }
    }
    meta[kv[1]] = value;
  }
  return { meta, body: text.slice(match[0].length) };
}

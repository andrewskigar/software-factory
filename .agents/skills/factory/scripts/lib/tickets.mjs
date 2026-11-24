// The Ticket module: owns a run's tickets/ folder of Tracer-Bullet Tickets. Callers ask it
// questions (list, frontier, problems) and ask it to act (claim, mark done, add); they never
// see ticket paths, regexes or raw markdown.
import fs from 'node:fs';
import path from 'node:path';

import { readCheckboxes, readField, readList, writeField } from './fields.mjs';

/** Slugify a string for run and ticket file names. */
export function slugify(text) {
  return String(text || 'run')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'run';
}

const DONE = ['done', 'resolved', 'completed', 'closed'];
const CLAIMED = ['claimed', 'in-progress', 'in_progress', 'active'];

function normalizeStatus(raw) {
  const value = (raw || '').toLowerCase();
  if (DONE.includes(value)) return 'done';
  if (CLAIMED.includes(value)) return 'claimed';
  return 'ready-for-agent';
}

function parseBlockedBy(text) {
  const raw = readField(text, 'Blocked by');
  if (!raw || /^(none|n\/a|-|nothing)\b/i.test(raw.replace(/`/g, ''))) return [];
  return readList(text, 'Blocked by').map((item) => item.match(/^[0-9a-zA-Z_-]+/)?.[0] || item);
}

function parseTicket(text, file) {
  const heading = text.match(/^#\s+([0-9a-zA-Z_-]+)\s*:\s*(.+)$/m) || file.match(/^([0-9]+)-(.+)\.md$/);
  const testChange = readField(text, 'Test change');
  const { checked, unchecked } = readCheckboxes(text);
  return {
    id: heading ? heading[1].trim() : file.replace(/\.md$/, ''),
    title: heading ? heading[2].trim() : file.replace(/\.md$/, ''),
    file,
    status: normalizeStatus(readField(text, 'Status')),
    blocked_by: parseBlockedBy(text),
    seam: readField(text, 'Seam'),
    commit: readField(text, 'Commit'),
    components: readList(text, ['Component', 'Components']),
    test_change_required: !(testChange && /^(not[- ]required|none|no\b|optional)/i.test(testChange)),
    criteria_total: checked.length + unchecked.length,
    criteria_checked: checked.length,
    criteria_unchecked: unchecked,
  };
}

/**
 * Open a run's tickets folder. `components` are the repo's Component names: a ticket without a
 * `**Component:**` line targets the only Component, or 'all' of them.
 */
export function openTickets(runDir, { components = [] } = {}) {
  const dir = path.join(runDir, 'tickets');
  const fallback = components.length === 1 ? [components[0]] : ['all'];

  /** Tickets as written, before the Component fallback. */
  function readAll() {
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .sort()
      .map((f) => parseTicket(fs.readFileSync(path.join(dir, f), 'utf8'), f));
  }

  function list() {
    return readAll().map((t) => ({ ...t, components: t.components.length > 0 ? t.components : fallback }));
  }

  /** Everything that would stall the run: Component naming, duplicate ids, dangling blockers, cycles. */
  function problems() {
    const tickets = readAll();
    const found = [];
    const known = components.join(', ');
    for (const t of tickets) {
      if (components.length > 1 && t.components.length === 0) {
        found.push(
          `ticket '${t.id}' (${t.file}) has no '**Component:**' line; this repo has several components (${known}), so each ticket must name the one(s) it changes, or 'all'`
        );
        continue;
      }
      const unknown = components.length > 0 ? t.components.filter((c) => c !== 'all' && !components.includes(c)) : [];
      if (unknown.length > 0) {
        found.push(`ticket '${t.id}' (${t.file}) names unknown component(s): ${unknown.join(', ')} (known: ${known})`);
      }
    }

    const byId = new Map();
    for (const t of tickets) {
      if (byId.has(t.id)) found.push(`duplicate ticket id '${t.id}' in ${byId.get(t.id).file} and ${t.file}`);
      else byId.set(t.id, t);
    }
    for (const t of tickets) {
      const unknown = t.blocked_by.filter((id) => !byId.has(id));
      if (unknown.length > 0) {
        found.push(`ticket '${t.id}' (${t.file}) is blocked by unknown ticket id(s): ${unknown.join(', ')}`);
      }
    }

    // Depth-first search; each cycle is reported once, as the path that closes it.
    const state = new Map(); // id -> 'visiting' | 'visited'
    const visit = (id, trail) => {
      if (state.get(id) === 'visited' || !byId.has(id)) return;
      if (state.get(id) === 'visiting') {
        const cycle = [...trail.slice(trail.indexOf(id)), id];
        found.push(`circular ticket dependency: ${cycle.join(' -> ')}`);
        return;
      }
      state.set(id, 'visiting');
      for (const dep of byId.get(id).blocked_by) visit(dep, [...trail, id]);
      state.set(id, 'visited');
    };
    for (const id of byId.keys()) visit(id, []);
    return found;
  }

  /** Open tickets whose blockers are all done can be worked now; the rest wait. */
  function frontier() {
    const tickets = list();
    const doneIds = new Set(tickets.filter((t) => t.status === 'done').map((t) => t.id));
    const result = { total: tickets.length, unblocked: [], claimed: [], blocked: [], done: [] };
    for (const t of tickets) {
      const open_blockers = t.blocked_by.filter((id) => !doneIds.has(id));
      if (t.status === 'done') result.done.push(t);
      else if (t.status === 'claimed') result.claimed.push({ ...t, open_blockers });
      else if (open_blockers.length === 0) result.unblocked.push(t);
      else result.blocked.push({ ...t, open_blockers });
    }
    result.all_done = tickets.length > 0 && result.done.length === tickets.length;
    return result;
  }

  /** The ticket with this id (`01`, `#01`) or file name. */
  function get(idOrFile) {
    const target = String(idOrFile).replace(/^#/, '');
    const ticket = list().find((t) => t.id === target || t.file === target);
    if (!ticket) throw new Error(`Ticket '${idOrFile}' not found.`);
    return ticket;
  }

  function rewrite(ticket, edit) {
    const file = path.join(dir, ticket.file);
    fs.writeFileSync(file, edit(fs.readFileSync(file, 'utf8')), 'utf8');
  }

  /** Claim an unblocked ticket for one slice-builder. Claiming a claimed ticket is a no-op. */
  function claim(idOrFile) {
    const ticket = get(idOrFile);
    if (ticket.status === 'claimed') return ticket;
    if (ticket.status === 'done') throw new Error(`Ticket '${ticket.id}' is already done.`);
    const blocked = frontier().blocked.find((b) => b.id === ticket.id);
    if (blocked) {
      throw new Error(`Ticket '${ticket.id}' is blocked by unfinished ticket(s): ${blocked.open_blockers.join(', ')}.`);
    }
    rewrite(ticket, (text) => writeField(text, 'Status', 'claimed'));
    return get(ticket.id);
  }

  /** Throw unless the ticket is claimed and every Acceptance Criterion is ticked. */
  function assertCompletable(idOrFile) {
    const ticket = get(idOrFile);
    if (ticket.status === 'done') throw new Error(`Ticket '${ticket.id}' is already done.`);
    if (ticket.status !== 'claimed') {
      throw new Error(
        `Ticket '${ticket.id}' must be claimed (claim-ticket) before it can be completed; current status: ${ticket.status}.`
      );
    }
    if (ticket.criteria_unchecked.length > 0) {
      throw new Error(
        `Cannot complete ticket '${ticket.id}': ${ticket.criteria_unchecked.length} acceptance criteria are still unchecked:\n` +
          ticket.criteria_unchecked.map((c) => `  - ${c}`).join('\n')
      );
    }
    return ticket;
  }

  /** Mark a completable ticket done, recording its commit and appending `## heading` sections. */
  function markDone(idOrFile, { commit = null, sections = [] } = {}) {
    const ticket = assertCompletable(idOrFile);
    rewrite(ticket, (text) => {
      let next = writeField(text, 'Status', 'done');
      if (commit) next = writeField(next, 'Commit', commit);
      for (const { heading, body } of sections) next = `${next.replace(/\n*$/, '')}\n\n## ${heading}\n\n${body}\n`;
      return next;
    });
    return get(ticket.id);
  }

  /**
   * Write a new ready-for-agent ticket numbered after the highest existing id, as
   * `tickets/NN-<slug>.md`, using the same template spec-architect follows.
   */
  function add({ slug, title, whatToBuild, seam, components: named = null, blockedBy = [], testChange = null, criteria }) {
    const highest = Math.max(0, ...readAll().map((t) => Number.parseInt(t.id, 10)).filter(Number.isFinite));
    const id = String(highest + 1).padStart(2, '0');
    const file = `${id}-${slug}.md`;
    const lines = [
      `# ${id}: ${title}`,
      '',
      `**What to build:** ${whatToBuild}`,
      `**Seam:** ${seam}`,
      ...(named?.length ? [`**Component:** ${named.join(', ')}`] : []),
      `**Blocked by:** ${blockedBy.length ? blockedBy.join(', ') : 'None'}`,
      ...(testChange ? [`**Test change:** ${testChange}`] : []),
      '**Status:** ready-for-agent',
      '',
      '## Acceptance criteria',
      ...criteria.map((c) => `- [ ] ${c}`),
      '',
    ];
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, file), lines.join('\n'), 'utf8');
    return get(file);
  }

  return { list, get, frontier, problems, claim, assertCompletable, markDone, add };
}

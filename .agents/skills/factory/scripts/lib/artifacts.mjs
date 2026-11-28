// Run artifact readers: what the gates read from the artifacts agents write. Each reader takes an
// artifact's text and returns its parsed values; none of them touches the filesystem. The prompt
// templates in src/agents/*.md and these readers are one contract (tests/prompt-templates.test.mjs).
import { readField, readList } from './fields.mjs';

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const HEADING = /^(#{1,6})\s/;
const FIELD = /^\*\*[^*]+:\*\*/;

/**
 * The lines of the section a `**Label:**` field or a `## Label` heading opens (a field's same-line
 * value included), up to the next field or a heading at the same or a higher level. Null when absent.
 */
function section(text, label) {
  const lines = text.split(/\r?\n/);
  const opener = new RegExp(`^(?:\\*\\*${escape(label)}:\\*\\*(.*)|(#{1,6})\\s+${escape(label)}\\s*:?\\s*)$`, 'i');
  const start = lines.findIndex((l) => opener.test(l));
  if (start === -1) return null;
  const [, sameLine, hashes] = lines[start].match(opener);
  const body = sameLine?.trim() ? [sameLine.trim()] : [];
  for (const line of lines.slice(start + 1)) {
    const heading = line.match(HEADING);
    if (heading && (!hashes || heading[1].length <= hashes.length)) break;
    if (!hashes && FIELD.test(line)) break;
    body.push(line);
  }
  return body;
}

const bullets = (lines) => (lines || []).map((l) => l.match(/^\s*[-*]\s+(.+)$/)?.[1].trim()).filter(Boolean);

// ---------------------------------------------------------------------------
// Agent Brief (01-brief.md)
// ---------------------------------------------------------------------------

/**
 * An Agent Brief: its status (`ready-for-agent` | `needs-info` | `wontfix`; a missing Status is
 * ready), summary, seam, named components, Acceptance Criteria (only from its Acceptance criteria
 * section) and `missing`: what a ready brief must state but this one doesn't.
 */
export function readBrief(text) {
  const status = (readField(text, 'Status') || '').toLowerCase();
  const criteria = (section(text, 'Acceptance criteria') || [])
    .map((l) => l.match(/^\s*[-*]\s*\[[ xX]\]\s+(.+)$/)?.[1].trim())
    .filter(Boolean);
  const desired = (section(text, 'Desired behavior') || []).join('\n').trim();
  return {
    status: /^needs-info\b/.test(status) ? 'needs-info' : /^wontfix\b/.test(status) ? 'wontfix' : 'ready-for-agent',
    summary: readField(text, 'Summary') || null,
    seam: readField(text, 'Seam') || null,
    components: readList(text, ['Component', 'Components']),
    criteria,
    missing: [!desired && 'Desired behavior', criteria.length === 0 && 'Acceptance criteria'].filter(Boolean),
  };
}

// ---------------------------------------------------------------------------
// Review Report (reviews/round-N-<axis>.md)
// ---------------------------------------------------------------------------

/** A bullet that is wholly a placeholder ("None", "N/A", "No … found"), optionally quoted or ending in a period. */
const isPlaceholder = (bullet) => /^["'`]?(none|n\/a|no\b.*\bfound)\.?["'`]?\.?$/i.test(bullet);

/**
 * A Review Report's Verdict (`PASS` | `FAIL`, or null when it declares none) and its Findings:
 * the bullets under `## Findings`, through its subsections. Everything else is context for humans.
 */
export function readReviewReport(text) {
  const verdict =
    (readField(text, 'Verdict') || '').match(/^(PASS|FAIL)\b/i) || text.match(/^##\s*Verdict\s*\n+\s*(PASS|FAIL)/im);
  return {
    verdict: verdict ? verdict[1].toUpperCase() : null,
    findings: bullets(section(text, 'Findings')).filter((bullet) => !isPlaceholder(bullet)),
  };
}

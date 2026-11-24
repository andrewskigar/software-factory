// Artifact Field grammar: the `**Label:** value` lines that prompts write into run artifacts
// (briefs, tickets, review reports) and gates read back. The plain `Label: value` form is
// accepted on read; writes always use the bold form.

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function labelPattern(labels) {
  return (Array.isArray(labels) ? labels : [labels]).map(escape).join('|');
}

function fieldLine(labels) {
  const alt = labelPattern(labels);
  return new RegExp(`^(?:\\*\\*(?:${alt}):\\*\\*|(?:${alt}):)[ \\t]*(.*)$`, 'im');
}

/** Trimmed value of the first matching field, or null. `labels` may list aliases. */
export function readField(text, labels) {
  const match = text.match(fieldLine(labels));
  return match ? match[1].trim() : null;
}

/** Items of a comma/semicolon list field, without backticks or a leading `#`. */
export function readList(text, labels) {
  const value = readField(text, labels);
  if (!value) return [];
  return value
    .split(/[,;]+/)
    .map((item) => item.replace(/`/g, '').trim().replace(/^#/, ''))
    .filter(Boolean);
}

/** Text with the first matching field set to `value` (bold form), appended when absent. */
export function writeField(text, labels, value) {
  const label = Array.isArray(labels) ? labels[0] : labels;
  const line = `**${label}:** ${value}`;
  const pattern = fieldLine(labels);
  if (pattern.test(text)) return text.replace(pattern, () => line);
  return `${text.replace(/\n*$/, '')}\n\n${line}\n`;
}

/** Checkbox lines (`- [ ]` / `- [x]`): all of them in document order, and split by tick. */
export function readCheckboxes(text) {
  const all = [];
  const checked = [];
  const unchecked = [];
  for (const m of text.matchAll(/^\s*-\s*\[([ xX])\]\s+(.+)$/gm)) {
    all.push(m[2].trim());
    (m[1] === ' ' ? unchecked : checked).push(m[2].trim());
  }
  return { all, checked, unchecked };
}

/** Compact, prompt-safe labels from a Maestro hierarchy. Not the raw tree. */

export const SCREEN_LABEL_LIMIT = 40;
/** Longer than this is omitted whole. A clipped prefix would not match the element. */
export const SCREEN_LABEL_CHARS = 80;
/** Label lines only. The prompt header is small and sits outside this cap. */
export const SCREEN_LABEL_BYTE_LIMIT = 2_048;

export type ScreenLabelContext = {labels: string[]; omitted: number};

type Node = {attributes?: Record<string, unknown>; children?: unknown};

/**
 * Visible labels in hierarchy order.
 *
 * Typed field content is never a label. `value` is ignored, and a text or
 * secure field contributes only an accessibility name that is different from
 * that value. A label that merely repeats a sensitive `value` is dropped even
 * when the element type is missing. Duplicate labels are dropped, because an
 * exact text selector would not pick one element. Labels longer than
 * {@link SCREEN_LABEL_CHARS} are dropped whole.
 */
export function screenLabelsFromHierarchy(tree: unknown): ScreenLabelContext {
  const found: string[] = [];
  let omitted = 0;
  visit(tree, found, () => { omitted++; });
  const counts = new Map<string, number>();
  for (const label of found) counts.set(norm(label), (counts.get(norm(label)) ?? 0) + 1);
  const unique: string[] = [];
  for (const label of found) {
    if ((counts.get(norm(label)) ?? 0) !== 1) { omitted++; continue; }
    unique.push(label);
  }
  return capLabels(unique, omitted);
}

export function capLabels(labels: readonly string[], omitted: number): ScreenLabelContext {
  const kept: string[] = [];
  let used = 0;
  for (const label of labels) {
    if (kept.length >= SCREEN_LABEL_LIMIT) { omitted += labels.length - kept.length; break; }
    const line = Buffer.byteLength(`- ${label}\n`);
    if (used + line > SCREEN_LABEL_BYTE_LIMIT) { omitted += labels.length - kept.length; break; }
    kept.push(label);
    used += line;
  }
  return {labels: kept, omitted};
}

function visit(node: unknown, found: string[], drop: () => void) {
  if (Array.isArray(node)) {
    for (const child of node) visit(child, found, drop);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const record = node as Node;
  const attributes = record.attributes && typeof record.attributes === 'object' && !Array.isArray(record.attributes) ? record.attributes : undefined;
  if (attributes) {
    const label = safeLabel(attributes);
    if (label.kind === 'keep') found.push(label.text);
    else if (label.kind === 'drop') drop();
  }
  if (Array.isArray(record.children)) for (const child of record.children) visit(child, found, drop);
}

function safeLabel(attributes: Record<string, unknown>): {kind: 'keep'; text: string} | {kind: 'drop'} | {kind: 'skip'} {
  const value = textOf(attributes.value);
  const entry = fieldKind(attributes);
  const named = entry === 'static'
    ? textOf(attributes.accessibilityText) || textOf(attributes.text) || textOf(attributes.title)
    : textOf(attributes.accessibilityText) || textOf(attributes.title) || textOf(attributes.hintText);
  if (!named) return value ? {kind: 'drop'} : {kind: 'skip'};
  if (named.length > SCREEN_LABEL_CHARS) return {kind: 'drop'};
  if (value && norm(named) === norm(value) && (entry !== 'static' || looksSensitive(named))) return {kind: 'drop'};
  return {kind: 'keep', text: named};
}

function fieldKind(attributes: Record<string, unknown>) {
  const blob = [attributes.class, attributes.type, attributes.elementType, attributes.traits].map(textOf).join(' ');
  if (/secure|password/i.test(blob) || attributes.password === true || attributes.password === 'true' || attributes.secure === true || attributes.secure === 'true') return 'secret' as const;
  if (/textfield|textview|edittext|searchfield|uitextfield|textarea/i.test(blob)) return 'field' as const;
  return 'static' as const;
}

function looksSensitive(value: string) {
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(value)) return true;
  if (/(?:\d[ -]?){13,19}/.test(value)) return true;
  return value.length >= 20 && /^[A-Za-z0-9+/_.=-]+$/.test(value);
}

function textOf(value: unknown) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
}

function norm(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase('en-US');
}

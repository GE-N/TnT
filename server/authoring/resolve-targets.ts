import type { Candidate } from '../picker.js';

export type ScreenTextSelector = {target: 'text'; match: 'exact'; value: string};
export type ResolveQuality = 'exact' | 'normalized' | 'partial' | 'weak';
export type ResolveStatus = 'bound' | 'ambiguous' | 'none';

export type ResolveTarget = {key: string; label: string};

export type RankedElement = {
  id: string;
  text: string;
  quality: ResolveQuality;
  unique: boolean;
  selector: ScreenTextSelector;
};

export type ClassifiedTarget = {
  key: string;
  label: string;
  status: ResolveStatus;
  /** How the bound element matched. Absent unless status is bound. */
  match?: 'exact' | 'normalized';
  selector?: ScreenTextSelector;
  candidateId?: string;
  /** Exact or normalized hits. One entry when bound, every tie when ambiguous, empty when none. */
  candidates: RankedElement[];
  /** Weaker labels for the user to pick. Never used for auto-bind. */
  suggestions: RankedElement[];
};

export type LiteralMatcher = (candidates: Candidate[], text: string) => Candidate[];

const TARGET_LIMIT = 30;

export function readResolveTargets(value: unknown): ResolveTarget[] {
  if (!Array.isArray(value) || value.length > TARGET_LIMIT) throw new Error('Provide up to 30 targets from the current screen.');
  const keys = new Set<string>();
  return value.map(item => {
    if (!item || typeof item !== 'object') throw new Error('Each target needs a key and a label.');
    const row = item as {key?: unknown; label?: unknown};
    if (typeof row.key !== 'string' || !row.key.trim() || row.key.length > 120) throw new Error('Each target needs a key.');
    if (typeof row.label !== 'string' || row.label.length > 1000) throw new Error('Each target label must be at most 1000 characters.');
    if (keys.has(row.key)) throw new Error('Target keys must be unique.');
    keys.add(row.key);
    return {key: row.key, label: row.label};
  });
}

/** Collapse case and whitespace. Exact equality is compared separately and is not changed here. */
export function normalizeTargetLabel(value: string) {
  return value.normalize('NFKC').replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-US');
}

export function classifyTargets(candidates: readonly Candidate[], targets: readonly ResolveTarget[], matchLiteral: LiteralMatcher): ClassifiedTarget[] {
  return targets.map(target => classifyOne(candidates, target, matchLiteral));
}

function classifyOne(candidates: readonly Candidate[], target: ResolveTarget, matchLiteral: LiteralMatcher): ClassifiedTarget {
  const label = target.label.trim();
  const wanted = normalizeTargetLabel(label);
  const base = {key: target.key, label: target.label, candidates: [] as RankedElement[], suggestions: [] as RankedElement[]};
  if (!wanted) return {...base, status: 'none'};
  const hits = new Map<string, {candidate: Candidate; quality: 'exact' | 'normalized'; value: string}>();
  for (const candidate of candidates) {
    const found = relation(label, wanted, candidate);
    if (!found) continue;
    const previous = hits.get(candidate.id);
    if (!previous || (previous.quality !== 'exact' && found.quality === 'exact')) hits.set(candidate.id, {candidate, ...found});
  }
  if (!hits.size) return {...base, status: 'none', suggestions: suggestionsFor(candidates, wanted, new Set(), matchLiteral)};
  const byValue = new Map<string, 'exact' | 'normalized'>();
  for (const hit of hits.values()) {
    const previous = byValue.get(hit.value);
    if (!previous || previous !== 'exact') byValue.set(hit.value, hit.quality);
  }
  const groups = [...byValue.entries()].map(([value, quality]) => ({value, quality, matches: matchLiteral([...candidates], value)}));
  const ranked = groups.flatMap(group => group.matches.map(candidate => element(candidate, group.quality, group.matches.length === 1)));
  const uniqueGroups = groups.filter(group => group.matches.length === 1);
  if (byValue.size === 1 && uniqueGroups.length === 1) {
    const only = uniqueGroups[0];
    const match = only.matches[0];
    return {
      ...base,
      status: 'bound',
      match: only.quality,
      selector: selectorFor(only.value),
      candidateId: match.id,
      candidates: [element(match, only.quality, true)],
    };
  }
  const seen = new Set<string>();
  const ambiguous = ranked.filter(item => seen.has(item.id) ? false : (seen.add(item.id), true));
  if (!ambiguous.length) {
    for (const hit of hits.values()) {
      if (seen.has(hit.candidate.id)) continue;
      seen.add(hit.candidate.id);
      ambiguous.push(element(hit.candidate, hit.quality, false));
    }
  }
  return {...base, status: 'ambiguous', candidates: ambiguous};
}

function relation(label: string, wanted: string, candidate: Candidate): {quality: 'exact' | 'normalized'; value: string} | undefined {
  let normalized: string | undefined;
  for (const text of textsOf(candidate)) {
    const trimmed = text.trim();
    if (!trimmed) continue;
    if (trimmed === label) return {quality: 'exact', value: trimmed};
    if (normalizeTargetLabel(trimmed) === wanted) normalized = trimmed;
  }
  return normalized ? {quality: 'normalized', value: normalized} : undefined;
}

function textsOf(candidate: Candidate) {
  return [...new Set([candidate.text, ...candidate.textLabels].filter((value): value is string => !!value))];
}

function selectorFor(value: string): ScreenTextSelector {
  return {target: 'text', match: 'exact', value};
}

function element(candidate: Candidate, quality: ResolveQuality, unique: boolean): RankedElement {
  const text = candidate.text.trim() || textsOf(candidate)[0]?.trim() || '';
  return {id: candidate.id, text, quality, unique, selector: selectorFor(text)};
}

function suggestionsFor(candidates: readonly Candidate[], wanted: string, used: Set<string>, matchLiteral: LiteralMatcher): RankedElement[] {
  const wantedWords = words(wanted);
  const ranked = candidates.flatMap(candidate => {
    if (used.has(candidate.id)) return [];
    const text = candidate.text.trim();
    if (!text) return [];
    const score = overlap(wantedWords, words(normalizeTargetLabel(text)));
    return [{candidate, text, score}];
  }).sort((a, b) => b.score - a.score || a.text.length - b.text.length || a.text.localeCompare(b.text));
  const partial = ranked.filter(item => item.score > 0).slice(0, 5);
  const weak = partial.length >= 2 ? [] : ranked.filter(item => item.score === 0).slice(0, 2 - partial.length);
  return [...partial, ...weak].map(item => element(item.candidate, item.score > 0 ? 'partial' : 'weak', matchLiteral([...candidates], item.text).length === 1));
}

function words(value: string) {
  return new Set(value.split(' ').filter(word => word.length > 2));
}

function overlap(wanted: Set<string>, found: Set<string>) {
  if (!wanted.size || !found.size) return 0;
  let shared = 0;
  for (const word of wanted) if (found.has(word)) shared++;
  return shared / wanted.size;
}

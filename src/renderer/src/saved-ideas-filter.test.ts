import { describe, expect, it } from 'vitest';
import { filterSavedIdeas, highlightMatches } from './saved-ideas-filter.ts';

type Idea = {
  id: string;
  title: string;
  prompt: string;
  notes?: string;
};

const ideaA: Idea = {
  id: 'a',
  title: 'Keyboard command palette',
  prompt: 'Add a ⌘K palette that jumps between runs.',
  notes: 'zzz is only in these notes',
};
const ideaB: Idea = {
  id: 'b',
  title: 'Run history export',
  prompt: 'Export a finished run as Markdown.',
};
const ideaC: Idea = {
  id: 'c',
  title: 'Offline banner',
  prompt: 'Show a banner when a provider is unreachable.',
};
const ideas = [ideaA, ideaB, ideaC] as const;

describe('filterSavedIdeas', () => {
  it('matches title and prompt literally, case-insensitively, in input order', () => {
    expect(filterSavedIdeas(ideas, 'PALETTE')).toEqual([ideaA]);
    expect(filterSavedIdeas(ideas, 'markdown')).toEqual([ideaB]);
    expect(filterSavedIdeas(ideas, 'run')).toEqual([ideaA, ideaB]);
    expect(filterSavedIdeas(ideas, '  banner  ')).toEqual([ideaC]);
    expect(filterSavedIdeas(ideas, '.*')).toEqual([]);
    expect(filterSavedIdeas(ideas, 'run history export')).toEqual([ideaB]);
  });

  it('treats blank queries as no filter and does not search other fields', () => {
    expect(filterSavedIdeas(ideas, '')).toEqual(ideas);
    expect(filterSavedIdeas(ideas, '   ')).toEqual(ideas);
    expect(filterSavedIdeas(ideas, 'zzz')).toEqual([]);
    expect(filterSavedIdeas(ideas, 'zzz')).not.toContain(ideaA);
  });

  it('always keeps the requested idea without duplicating or reordering it', () => {
    expect(filterSavedIdeas(ideas, 'zzz', ideaB.id)).toEqual([ideaB]);
    expect(filterSavedIdeas(ideas, 'run', ideaA.id)).toEqual([ideaA, ideaB]);
    const result = filterSavedIdeas(ideas, 'zzz', ideaB.id);
    expect(result[0]).toBe(ideaB);
    expect(result).toHaveLength(1);
  });

  it('returns original objects without mutating the input', () => {
    const original = [...ideas];
    const result = filterSavedIdeas(original, 'run');

    expect(result[0]).toBe(ideaA);
    expect(result[1]).toBe(ideaB);
    expect(original).toEqual([...ideas]);
  });
});

describe('highlightMatches', () => {
  it('returns left-to-right matching and non-matching segments', () => {
    expect(highlightMatches('Run history run', 'RUN')).toEqual([
      { text: 'Run', match: true },
      { text: ' history ', match: false },
      { text: 'run', match: true },
    ]);
  });

  it('does not overlap matches and preserves adjacent matches as separate segments', () => {
    expect(highlightMatches('aaaa', 'aa')).toEqual([
      { text: 'aa', match: true },
      { text: 'aa', match: true },
    ]);
  });

  it('handles empty and non-matching input without empty segments', () => {
    expect(highlightMatches('Offline', '')).toEqual([{ text: 'Offline', match: false }]);
    expect(highlightMatches('Offline', 'zzz')).toEqual([{ text: 'Offline', match: false }]);
    expect(highlightMatches('', 'a')).toEqual([]);
  });

  it('preserves original text and does not shift later matches when lowercase changes length', () => {
    const result = highlightMatches('İ plan', 'plan');

    expect(result).toEqual([
      { text: 'İ ', match: false },
      { text: 'plan', match: true },
    ]);
    expect(result.map((segment) => segment.text).join('')).toBe('İ plan');
    expect(result.filter((segment) => segment.match)).toHaveLength(1);
  });
});

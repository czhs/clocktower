import { describe, expect, it } from 'vitest';
import { CHARACTER_INFO } from '@ct/protocol';
import { TABLE_STORIES, dealTable, mulberry32, randomTableStory, setupCounts, tableNightSheet, tableStoryBag } from '../src/index.js';

describe('table stories', () => {
  it('has 3 stories per script', () => {
    for (const s of ['trouble-brewing', 'bad-moon-rising', 'sects-and-violets']) expect(TABLE_STORIES.filter((x) => x.script === s).length).toBe(3);
  });
  for (const story of TABLE_STORIES)
    it(`${story.id} is a legal, unique setup at 5-15`, () => {
      for (let n = 5; n <= 15; n++) {
        const bag = tableStoryBag(story, n);
        expect(bag.length).toBe(n);
        expect(new Set(bag).size).toBe(n);
        const c = setupCounts(n, bag);
        const count = (t: string) => bag.filter((x) => CHARACTER_INFO[x].type === t).length;
        expect(count('demon')).toBe(1);
        expect(count('minion')).toBe(c.minions);
        for (const x of bag) expect(story.script === 'trouble-brewing' ? true : CHARACTER_INFO[x]).toBeTruthy();
        const deal = dealTable(story, n, mulberry32(n));
        expect(deal.coins.length).toBe(n);
        expect(deal.bluffs.length).toBe(3);
        const first = tableNightSheet(story.script, bag, deal.believes, true, n);
        expect(first[0]!.key).toBe('dusk');
        expect(first.some((s) => s.key === 'minion-info')).toBe(n >= 7);
      }
    });
  it('random stories deal at every count', () => {
    for (const s of ['trouble-brewing', 'bad-moon-rising', 'sects-and-violets'] as const)
      for (let n = 5; n <= 15; n++) expect(dealTable(randomTableStory(s, mulberry32(n)), n, mulberry32(n + 1)).coins.length).toBe(n);
  });
});

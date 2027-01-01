import { describe, it, expect } from 'vitest';
import type { Item } from '../src/core/model';
import { suggestItems } from '../src/lib/suggest';

const suggest = (typed: string, ...others: string[]) =>
  suggestItems([typed, ...others].map((text, i) => ({ id: String(i), note: 'n', text, checked: i % 2 === 0, order: i, indent: 0 }) as Item), '0');

describe('checklist suggestions', () => {
  it('matches only the start of an item, ignoring case', () => {
    expect(suggest('MI', 'Oat milk', 'Milk')).toEqual(['Milk']);
    expect(suggest('mi', 'Oat milk', 'Milk', 'Salami', 'mints')).toEqual(['Milk', 'mints']);
  });
  it('leaves out duplicates and what is already typed', () => {
    expect(suggest('milk', 'Milk', 'milk chocolate', 'Milk Chocolate ')).toEqual(['milk chocolate']);
  });
  it('suggests nothing for an empty item, and at most five', () => {
    expect(suggest('  ', 'Milk', '')).toEqual([]);
    expect(suggest('a', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6')).toHaveLength(5);
  });
  it('treats typed symbols literally', () => {
    expect(suggest('(', '(maybe) eggs', 'eggs')).toEqual(['(maybe) eggs']);
  });
});

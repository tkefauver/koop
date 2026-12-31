import { describe, it, expect } from 'vitest';
import { pasteLines } from '../src/lib/pasteLines';

const WRAPPED = `The goal of this app is to be an easy to use, friendly yet slick tool that helps pool players practice by helping them restore their own saved layouts to try a shot again, setup drills with instructions and offer shot
  challenges with achievements they earn. Other uses include keeping score for different games (snooker, 1 pocket, etc), offer shot suggestions to run the table or play safe or allow 2 users to connect remotely and play each
  other on their own tables by matching the layout of their opponents last turn. All of these features and modes use a combination of detection, tracking and matching that we can use. Design and build a menu system and
  functionality mentioned above with slick but classy UX for a full-fledged app named "Pool Up" with a cool logo you think would appeal to an american pool player. Make a classy but minimal design, using felt color green, shiny
  brassy yellow and lacquered oak browns.`;

describe('pasting text into a checklist', () => {
  it('keeps wrapped prose as one item', () => {
    expect(pasteLines(WRAPPED)).toEqual([WRAPPED.replace(/\n\s*/g, ' ')]);
    expect(pasteLines(WRAPPED.replace(/\n/g, '\r\n') + '\n')).toHaveLength(1);
  });

  it('makes one item per paragraph', () => {
    expect(pasteLines(`${WRAPPED}\n\n${WRAPPED}`)).toHaveLength(2);
    expect(pasteLines(`${WRAPPED}\nMilk`)).toHaveLength(2);
  });

  it('still splits a list', () => {
    expect(pasteLines('milk\neggs\n\n  bread \n')).toEqual(['milk', 'eggs', 'bread']);
    const long = 'Call the plumber about the kitchen sink that has been leaking since Monday';
    expect(pasteLines(`${long}\nEggs\nMilk`)).toEqual([long, 'Eggs', 'Milk']);
    expect(pasteLines(`- ${long}\n- eggs`)).toEqual([`- ${long}`, '- eggs']);
  });

  it('handles text with nothing in it', () => {
    expect(pasteLines('\n \n')).toEqual([]);
  });
});

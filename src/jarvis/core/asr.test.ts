import { describe, expect, it } from 'vitest';
import { sampleWorkshopProject } from '../../data/sampleWorkshop';
import { cleanSpeech, dropFillers, fixSlips, joinTags, numerals, repairSpeech, wordsToNumber } from './asr';

const P = sampleWorkshopProject();
const tagged = (...labels: string[]) => ({ items: labels.map((label, k) => ({ ...P.items[0], id: `t${k}`, label })) });

describe('hesitations', () => {
  it('drops uh, um and friends wherever they fall', () => {
    expect(dropFillers('uh place a work bench near em four')).toBe('place a work bench near em four');
    expect(dropFillers('pilot, uh, show the safety lens')).toBe('pilot, show the safety lens');
    expect(dropFillers('um plan view please')).toBe('plan view please');
    expect(dropFillers('Umm... erm go to site')).toBe('go to site');
    expect(dropFillers('can you like rotate M4 ninety degrees')).toBe('can you rotate M4 ninety degrees');
    expect(dropFillers('make it look like the old layout')).toBe('make it look like the old layout');
    expect(dropFillers('uh')).toBe('');
  });
});

describe('amounts said as words', () => {
  it('reads one number, not a run of digits', () => {
    expect(wordsToNumber('forty five')).toBe(45);
    expect(wordsToNumber('a hundred and twenty')).toBe(120);
    expect(wordsToNumber('one and a half')).toBe(1.5);
    expect(wordsToNumber('half a')).toBe(0.5);
    expect(wordsToNumber('five one')).toBeUndefined();
    expect(wordsToNumber('bench')).toBeUndefined();
  });
  it('turns amounts before a unit into digits and leaves other number words alone', () => {
    expect(numerals('shift A5 two metres right')).toBe('shift A5 2 metres right');
    expect(numerals('turn M4 forty five degrees')).toBe('turn M4 45 degrees');
    expect(numerals('move it half a metre left')).toBe('move it 0.5 metre left');
    expect(numerals('move it a metre left')).toBe('move it 1 metre left');
    expect(numerals('move this one meter right')).toBe('move this 1 meter right');
    expect(numerals('move M4 one and a half metres up')).toBe('move M4 1.5 metres up');
    expect(numerals('move a five one meter right')).toBe('move a five 1 meter right');
    expect(numerals('two tool trolleys by the welding zone')).toBe('two tool trolleys by the welding zone');
    expect(numerals('move that one left')).toBe('move that one left');
  });
});

describe('spelled-out tags', () => {
  it('joins letters and digits into a tag that exists', () => {
    expect(joinTags('place a bench near em four', P)).toBe('place a bench near M4');
    expect(joinTags('move a five 1 meter right', P)).toBe('move A5 1 meter right');
    expect(joinTags('rotate m 4 90', P)).toBe('rotate M4 90');
    expect(joinTags('near tee see one', tagged('TC1', 'TC2'))).toBe('near TC1');
    expect(joinTags('move tc one 1 meter left', tagged('TC1'))).toBe('move TC1 1 meter left');
    expect(joinTags('show me n d t', tagged('NDT'))).toBe('show me NDT');
    expect(joinTags('remove pea see.', tagged('PC'))).toBe('remove PC.');
    expect(joinTags('Rotate M490.', P)).toBe('Rotate M4 90.');
    expect(joinTags('move A51 meter right', P)).toBe('move A5 1 meter right');
  });
  it('leaves ordinary words, amounts and missing tags alone', () => {
    expect(joinTags('place a bench near M4', P)).toBe('place a bench near M4');
    expect(joinTags('go to site', P)).toBe('go to site');
    expect(joinTags('move it a 5 m left', P)).toBe('move it a 5 m left');
    expect(joinTags('near em forty', P)).toBe('near em forty');
    expect(joinTags('is it blocked', P)).toBe('is it blocked');
    expect(joinTags('rotate M10', P)).toBe('rotate M10');
    expect(joinTags('rotate M100', P)).toBe('rotate M100');
  });
});

describe('sound-alikes of commands', () => {
  it('fixes common recogniser slips on the app vocabulary only', () => {
    expect(fixSlips('shoe traffic')).toBe('show traffic');
    expect(fixSlips('go too site')).toBe('go to site');
    expect(fixSlips('go to the side')).toBe('go to the site');
    expect(fixSlips('back to the side.')).toBe('back to the site');
    expect(fixSlips('side view')).toBe('side view');
    expect(fixSlips('move M4 to the side of A2')).toBe('move M4 to the side of A2');
    expect(fixSlips('play a die')).toBe('play a day');
    expect(fixSlips('three d view')).toBe('3d view');
  });
  it('reads "turn it around" as half a turn', () => {
    expect(cleanSpeech('turn it around')).toBe('turn it 180 degrees');
    expect(cleanSpeech('turn M4 around.')).toBe('turn M4 180 degrees');
    expect(cleanSpeech('walk around')).toBe('walk around');
  });
  it('chains every repair', () => {
    expect(repairSpeech('uh place a work bench near em four', P)).toBe('place a workbench near M4');
  });
});

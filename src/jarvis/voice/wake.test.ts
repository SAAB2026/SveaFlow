import { describe, expect, it } from 'vitest';
import { commandText, stripWake } from './wake';

describe('stripWake', () => {
  it('strips the wake word and punctuation', () => {
    expect(stripWake('Pilot, place a bench')).toEqual({ woke: true, rest: 'place a bench' });
    expect(stripWake('jarvis show traffic')).toEqual({ woke: true, rest: 'show traffic' });
    expect(stripWake('JARVIS: go to site')).toEqual({ woke: true, rest: 'go to site' });
  });

  it('accepts a short greeting before the name', () => {
    expect(stripWake('hey pilot, plan view')).toEqual({ woke: true, rest: 'plan view' });
    expect(stripWake('OK Jarvis turn on flow')).toEqual({ woke: true, rest: 'turn on flow' });
  });

  it('wakes on the bare name with nothing after it', () => {
    expect(stripWake('Pilot.')).toEqual({ woke: true, rest: '' });
  });

  it('ignores speech without the wake word', () => {
    expect(stripWake('place a bench')).toEqual({ woke: false, rest: 'place a bench' });
    expect(stripWake('the pilot said hello').woke).toBe(false);
    expect(stripWake('pilots are busy').woke).toBe(false);
    expect(stripWake("pilot's seat").woke).toBe(false);
  });

  it('commandText keeps plain commands as spoken', () => {
    expect(commandText('rotate M4 90')).toBe('rotate M4 90');
    expect(commandText('Jarvis, rotate M4 90')).toBe('rotate M4 90');
  });
});

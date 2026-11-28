import { describe, expect, it } from 'vitest';
import { pickVoice, scoreVoice } from './voices';

const v = (name: string, lang: string) => ({ name, lang });

describe('pickVoice', () => {
  it('prefers a natural English male voice', () => {
    const list = [
      v('Microsoft Aria Online (Natural) - English (United States)', 'en-US'),
      v('Microsoft David - English (United States)', 'en-US'),
      v('Google US English', 'en-US'),
      v('Microsoft Ryan Online (Natural) - English (United Kingdom)', 'en-GB'),
      v('Microsoft Guy Online (Natural) - English (United States)', 'en-US'),
      v('Google français', 'fr-FR'),
    ];
    expect(pickVoice(list)?.name).toContain('Ryan');
  });

  it('falls back to a plain male English voice when no natural one exists', () => {
    const list = [v('Google US English', 'en-US'), v('Microsoft Zira - English (United States)', 'en-US'), v('Google UK English Male', 'en-GB'), v('Microsoft David - English (United States)', 'en-US')];
    expect(pickVoice(list)?.name).toBe('Google UK English Male');
  });

  it('ranks a natural voice above a non-natural male one', () => {
    expect(scoreVoice(v('Microsoft Christopher Online (Natural)', 'en-US'))).toBeGreaterThan(scoreVoice(v('Microsoft David', 'en-US')));
  });

  it('accepts underscore locales and returns null without English', () => {
    expect(pickVoice([v('Daniel', 'en_GB')])?.name).toBe('Daniel');
    expect(pickVoice([v('Anna', 'de-DE'), v('Thomas', 'fr-FR')])).toBeNull();
    expect(pickVoice([])).toBeNull();
  });
});

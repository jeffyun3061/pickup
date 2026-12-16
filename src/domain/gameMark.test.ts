import { describe, expect, it } from 'vitest';
import { gameMark } from './gameMark';

describe('gameMark', () => {
  it('keeps a stable accent across translations without a bundled asset', () => {
    expect(gameMark('new-game', '신규').accent).toBe(gameMark('new-game', 'new').accent);
    expect(gameMark('new-game', '  신규').initial).toBe('신');
    expect(gameMark('new-game', 'new').initial).toBe('N');
  });
  it('handles empty and non-BMP names', () => {
    expect(gameMark('', ' ').initial).toBe('P');
    expect(gameMark('id', '𠮷野').initial).toBe('𠮷');
  });
});

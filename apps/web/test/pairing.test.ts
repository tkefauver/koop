import { describe, it, expect } from 'vitest';
import { parsePairing } from '../src/sync/manager';

describe('parsePairing', () => {
  it('reads koop:// links as Android and iOS hand them to the app', () => {
    expect(parsePairing('koop://pair#pair=abc123def456&r=ws%3A%2F%2F192.168.1.15%3A47474%2Fkoop')).toEqual({ space: 'abc123def456', relays: ['ws://192.168.1.15:47474/koop'] });
    expect(parsePairing('koop://pair#pair=abc123def456')).toEqual({ space: 'abc123def456', relays: [] });
  });
  it('reads relay-served http links and bare codes', () => {
    expect(parsePairing('http://192.168.1.15:47474/#pair=abc123def456&r=ws%3A%2F%2F192.168.1.15%3A47474%2Fkoop')?.relays).toEqual(['ws://192.168.1.15:47474/koop']);
    expect(parsePairing('abc123def456')).toEqual({ space: 'abc123def456', relays: [] });
    expect(parsePairing('https://example.com/')).toBeNull();
  });
});

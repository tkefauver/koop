import { describe, it, expect, vi } from 'vitest';

type Handler = (res?: unknown, err?: unknown) => void;
const zc = vi.hoisted(() => ({ handler: undefined as unknown }));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', isPluginAvailable: (n: string) => n === 'ZeroConf' },
  registerPlugin: () => ({ watch: (_: unknown, h: unknown) => { zc.handler = h; return Promise.resolve('1'); } }),
}));
vi.stubGlobal('window', {});
const { native } = await import('../src/lib/platform');
const { bestRelayUrl } = await import('../src/sync/manager');

describe('relay discovery on mobile', () => {
  const service = { name: 'desk', port: 47474, ipv4Addresses: ['10.0.0.2'], txtRecord: { id: 'r1', name: 'Desk' } };
  const start = () => {
    const seen = vi.fn();
    native()!.onRelays!(seen);
    return { seen, send: zc.handler as Handler };
  };

  it('ignores the empty reply Android sends when it starts', () => {
    const { seen, send } = start();
    expect(() => send(undefined)).not.toThrow();
    expect(seen).not.toHaveBeenCalled();
  });

  it('reports a failure instead of throwing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { seen, send } = start();
    send(null, { message: 'no permission' });
    expect(warn).toHaveBeenCalledWith('Relay discovery failed:', 'no permission');
    expect(seen).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("uses the relay's own address list over the one Android picked", () => {
    const { seen, send } = start();
    send({ action: 'resolved', service: { ...service, ipv4Addresses: ['172.18.0.1'], txtRecord: { ...service.txtRecord, addrs: '192.168.1.17,172.18.0.1' } } });
    expect(seen.mock.lastCall![0][0].urls[0]).toBe('ws://192.168.1.17:47474/koop');
  });

  it('adds relays, and removes them even when the goodbye has no details', () => {
    const { seen, send } = start();
    send({ action: 'resolved', service });
    expect(seen).toHaveBeenLastCalledWith([{ id: 'r1', name: 'Desk', urls: ['ws://10.0.0.2:47474/koop'] }]);
    send({ action: 'removed', service: { name: 'desk', port: 0 } });
    expect(seen).toHaveBeenLastCalledWith([]);
  });
});

describe('choosing a discovered relay address', () => {
  const ws = (...ips: string[]) => ips.map((ip) => `ws://${ip}:47474/koop`);
  it('prefers the home network over Docker addresses, in any order', () => {
    expect(bestRelayUrl(ws('172.18.0.1', '192.168.1.17'))).toBe(ws('192.168.1.17')[0]);
    expect(bestRelayUrl(ws('172.17.0.1', '10.0.0.5'))).toBe(ws('10.0.0.5')[0]);
  });
  it('still uses a 172 address when it is the only one', () => {
    expect(bestRelayUrl(ws('172.18.0.1'))).toBe(ws('172.18.0.1')[0]);
    expect(bestRelayUrl([])).toBeUndefined();
  });
});

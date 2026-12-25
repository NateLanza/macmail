import type { NetworkInterfaceInfo } from 'node:os';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { leadingOut, watchNetwork } from './networkWatch.ts';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const at = (address: string, internal = false) => ({ address, internal }) as NetworkInterfaceInfo;

test('only addresses that lead out count', () => {
  const interfaces = {
    lo0: [at('127.0.0.1', true), at('::1', true), at('fe80::1', true)],
    en0: [at('fe80::1c2b:3aff:fe4d:5e6f'), at('192.168.1.20'), at('2001:db8::20')],
    en1: [at('169.254.10.20'), at('FEBF::1'), at('169.25.4.1')],
    en2: undefined,
    utun0: [at('fec0::1'), at('fd00::1')],
  };
  expect(leadingOut(interfaces)).toEqual([
    'en0 192.168.1.20',
    'en0 2001:db8::20',
    'en1 169.25.4.1',
    'utun0 fec0::1',
    'utun0 fd00::1',
  ]);
});

test('it calls when an address comes, and not when one goes or stays', () => {
  let interfaces: ReturnType<Parameters<typeof watchNetwork>[1] & {}> = {};
  let isBroken = false;
  const onReturned = vi.fn();
  const local = [at('127.0.0.1', true), at('fe80::2')];
  const calls = (en0: string[], en1: string[] = []) => {
    onReturned.mockClear();
    interfaces = { lo0: local, en0: en0.map((one) => at(one)), en1: en1.map((one) => at(one)) };
    vi.advanceTimersByTime(2_000);
    return onReturned.mock.calls.length;
  };
  interfaces = { en0: [at('192.168.1.20')] };
  watchNetwork(onReturned, () => {
    if (isBroken) throw new Error('The system says nothing');
    return interfaces;
  });
  // The engine connects by itself when it starts.
  expect(calls(['192.168.1.20'])).toBe(0);
  expect(calls([])).toBe(0);
  expect(calls([])).toBe(0);
  expect(calls(['169.254.3.4'])).toBe(0);
  expect(calls(['192.168.1.20'])).toBe(1);
  expect(calls(['192.168.1.20'])).toBe(0);
  // From one network to another, with a cable that has the same address, and with one more.
  expect(calls(['10.0.0.5'])).toBe(1);
  expect(calls([], ['10.0.0.5'])).toBe(1);
  expect(calls(['10.0.0.6'], ['10.0.0.5'])).toBe(1);
  expect(calls(['10.0.0.6'])).toBe(0);

  isBroken = true;
  expect(calls([])).toBe(0);
  isBroken = false;
  expect(calls(['10.0.0.6'])).toBe(0);
  expect(calls(['10.0.0.7'])).toBe(1);
});

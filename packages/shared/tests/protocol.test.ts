import { describe, expect, it } from 'vitest';
import {
  PROTOCOL_NAMESPACE,
  PROTOCOL_VERSION,
  createEnvelope,
  isProtocolEnvelope,
} from '../src/protocol.js';

describe('protocol guards', () => {
  it('creates and validates synpler v1 envelopes', () => {
    const msg = createEnvelope('studio', 'READY', { appVersion: '0.1.0', projectOpen: true }, 'req-1');
    expect(msg.ns).toBe(PROTOCOL_NAMESPACE);
    expect(msg.v).toBe(PROTOCOL_VERSION);
    expect(isProtocolEnvelope(msg)).toBe(true);
  });

  it('rejects wrong namespace, version, sender, or message type', () => {
    expect(
      isProtocolEnvelope({
        ns: 'samplelab',
        v: 1,
        from: 'studio',
        type: 'READY',
        payload: { appVersion: '0.1.0', projectOpen: false },
      }),
    ).toBe(false);

    expect(
      isProtocolEnvelope({
        ns: 'synpler',
        v: 2,
        from: 'studio',
        type: 'READY',
        payload: {},
      }),
    ).toBe(false);

    expect(
      isProtocolEnvelope({
        ns: 'synpler',
        v: 1,
        from: 'other',
        type: 'READY',
        payload: {},
      }),
    ).toBe(false);

    expect(
      isProtocolEnvelope({
        ns: 'synpler',
        v: 1,
        from: 'ext',
        type: 'UNKNOWN_TYPE',
        payload: {},
      }),
    ).toBe(false);
  });
});

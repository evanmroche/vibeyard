import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as net from 'net';
import {
  acquirePort,
  releasePort,
  getAssignedPort,
  _resetForTesting,
} from './session-port-allocator';

describe('session-port-allocator', () => {
  const spawnedServers: net.Server[] = [];

  beforeEach(() => {
    _resetForTesting();
  });

  afterEach(async () => {
    while (spawnedServers.length) {
      const s = spawnedServers.pop()!;
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  });

  function holdPort(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', reject);
      server.once('listening', () => {
        spawnedServers.push(server);
        resolve();
      });
      server.listen({ host: '127.0.0.1', port, exclusive: true });
    });
  }

  it('returns a port in the allocator range', async () => {
    const port = await acquirePort('s1');
    expect(port).not.toBeNull();
    expect(port).toBeGreaterThanOrEqual(3100);
    expect(port).toBeLessThanOrEqual(3999);
  });

  it('returns distinct ports for distinct sessions', async () => {
    const a = await acquirePort('s1');
    const b = await acquirePort('s2');
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a).not.toBe(b);
  });

  it('is idempotent — same session returns the same port', async () => {
    const first = await acquirePort('s1');
    const second = await acquirePort('s1');
    expect(first).toBe(second);
  });

  it('skips ports already bound by another process', async () => {
    await holdPort(3100);
    const port = await acquirePort('s1');
    expect(port).not.toBe(3100);
    expect(port).toBeGreaterThanOrEqual(3101);
  });

  it('releases ports back to the pool', async () => {
    const a = await acquirePort('s1');
    releasePort('s1');
    expect(getAssignedPort('s1')).toBeUndefined();
    // A fresh acquire under the same id should succeed, and since nothing
    // else is holding the old slot, the allocator should reuse it.
    const b = await acquirePort('s1');
    expect(b).toBe(a);
  });

  it('exposes the assigned port via getAssignedPort', async () => {
    const port = await acquirePort('s1');
    expect(getAssignedPort('s1')).toBe(port);
    expect(getAssignedPort('nonexistent')).toBeUndefined();
  });
});

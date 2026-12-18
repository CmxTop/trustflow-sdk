import { EscrowMonitor } from '../src/escrow/monitor';
import { TrustFlowEventEmitter, type ParsedTrustFlowEvent } from '../src/events';

function createdEvent(escrowId: string): ParsedTrustFlowEvent {
  return {
    type: 'escrow_created',
    contractId: 'CABC',
    ledger: 1,
    timestamp: '2024-01-01T00:00:00Z',
    id: `ev-${escrowId}`,
    pagingToken: `pt-${escrowId}`,
    data: { escrowId, sender: 'GS', recipient: 'GR', amount: 100n },
  };
}

describe('Event emitter .once() / .off() listener removal (#807)', () => {
  describe('EscrowMonitor', () => {
    it('fires a once() handler exactly once and cleans up internal wrapper tracking', async () => {
      const monitor = new EscrowMonitor();
      const seen: string[] = [];

      monitor.once('escrow_created', (event) => {
        seen.push(event.data.escrowId);
      });

      monitor.deliver([createdEvent('1'), createdEvent('2')]);
      await Promise.resolve();

      expect(seen).toEqual(['1']);
      expect((monitor as any).handlers.get('escrow_created')?.size).toBe(0);
      expect((monitor as any).onceWrappers.size).toBe(0);
    });

    it('cancels a once() handler via off() before the event fires', async () => {
      const monitor = new EscrowMonitor();
      const handler = jest.fn();

      monitor.once('escrow_created', handler);
      monitor.off('escrow_created', handler);

      monitor.deliver([createdEvent('1')]);
      await Promise.resolve();

      expect(handler).not.toHaveBeenCalled();
      expect((monitor as any).handlers.get('escrow_created')?.size).toBe(0);
      expect((monitor as any).onceWrappers.size).toBe(0);
    });

    it('treats off() after once() has already fired or repeated off() as safe no-ops', async () => {
      const monitor = new EscrowMonitor();
      const handler = jest.fn();

      monitor.once('escrow_created', handler);
      monitor.deliver([createdEvent('1')]);
      await Promise.resolve();

      expect(handler).toHaveBeenCalledTimes(1);
      expect(() => {
        monitor.off('escrow_created', handler);
        monitor.off('escrow_created', handler);
      }).not.toThrow();
      expect((monitor as any).onceWrappers.size).toBe(0);
    });

    it('handles duplicate once() registrations for the same handler and cancels all via off()', async () => {
      const monitor = new EscrowMonitor();
      const handler = jest.fn();

      monitor.once('escrow_created', handler);
      monitor.once('escrow_created', handler);
      monitor.off('escrow_created', handler);

      monitor.deliver([createdEvent('1')]);
      await Promise.resolve();

      expect(handler).not.toHaveBeenCalled();
      expect((monitor as any).onceWrappers.size).toBe(0);

      // When not cancelled, both duplicate registrations fire once and clean up
      monitor.once('escrow_created', handler);
      monitor.once('escrow_created', handler);
      monitor.deliver([createdEvent('2'), createdEvent('3')]);
      await Promise.resolve();

      expect(handler).toHaveBeenCalledTimes(2);
      expect((monitor as any).onceWrappers.size).toBe(0);
    });

    it('removes both persistent on() and one-time once() registrations for the same handler', async () => {
      const monitor = new EscrowMonitor();
      const handler = jest.fn();

      monitor.on('escrow_created', handler);
      monitor.once('escrow_created', handler);
      monitor.off('escrow_created', handler);

      monitor.deliver([createdEvent('1')]);
      await Promise.resolve();

      expect(handler).not.toHaveBeenCalled();
      expect((monitor as any).onceWrappers.size).toBe(0);
    });

    it('supports wildcard "*" with once() and off()', async () => {
      const monitor = new EscrowMonitor();
      const cancelled = jest.fn();
      const active = jest.fn();

      monitor.once('*', cancelled);
      monitor.once('*', active);
      monitor.off('*', cancelled);

      monitor.deliver([createdEvent('1'), createdEvent('2')]);
      await Promise.resolve();

      expect(cancelled).not.toHaveBeenCalled();
      expect(active).toHaveBeenCalledTimes(1);
      expect((monitor as any).onceWrappers.size).toBe(0);
    });

    it('clears tracked once wrappers on unsubscribeAll() and destroy()', async () => {
      const monitor = new EscrowMonitor();
      const h1 = jest.fn();
      const h2 = jest.fn();

      monitor.once('escrow_created', h1);
      monitor.unsubscribeAll();
      expect((monitor as any).onceWrappers.size).toBe(0);

      monitor.once('escrow_created', h2);
      monitor.destroy();
      expect((monitor as any).onceWrappers.size).toBe(0);

      monitor.deliver([createdEvent('1')]);
      await Promise.resolve();
      expect(h1).not.toHaveBeenCalled();
      expect(h2).not.toHaveBeenCalled();
    });
  });

  describe('TrustFlowEventEmitter', () => {
    interface TestEvents extends Record<string, unknown> {
      tick: number;
      done: string;
    }

    it('invokes once() listener once and prunes listener count to zero', () => {
      const emitter = new TrustFlowEventEmitter<TestEvents>();
      const seen: number[] = [];

      emitter.once('tick', (n) => seen.push(n));
      expect(emitter.listenerCount('tick')).toBe(1);
      expect(emitter.listenerCount()).toBe(1);

      expect(emitter.emit('tick', 1)).toBe(true);
      expect(emitter.emit('tick', 2)).toBe(false);

      expect(seen).toEqual([1]);
      expect(emitter.listenerCount('tick')).toBe(0);
      expect(emitter.listenerCount()).toBe(0);
      expect((emitter as any).onceWrappers.size).toBe(0);
    });

    it('removes a once() listener via off() before emit', () => {
      const emitter = new TrustFlowEventEmitter<TestEvents>();
      const listener = jest.fn();

      emitter.once('tick', listener);
      emitter.off('tick', listener);

      expect(emitter.listenerCount('tick')).toBe(0);
      expect(emitter.emit('tick', 42)).toBe(false);
      expect(listener).not.toHaveBeenCalled();
      expect((emitter as any).onceWrappers.size).toBe(0);
    });

    it('is safe and idempotent when off() is called after auto-fire or repeatedly', () => {
      const emitter = new TrustFlowEventEmitter<TestEvents>();
      const listener = jest.fn();

      emitter.once('done', listener);
      emitter.emit('done', 'ok');

      expect(listener).toHaveBeenCalledTimes(1);
      expect(() => {
        emitter.off('done', listener);
        emitter.off('done', listener);
        emitter.off('tick', () => {});
      }).not.toThrow();
      expect(emitter.listenerCount()).toBe(0);
    });

    it('handles duplicate once() and mixed on() + once() registrations cleanly', () => {
      const emitter = new TrustFlowEventEmitter<TestEvents>();
      const shared = jest.fn();

      // Duplicate once() cancelled before emit
      emitter.once('tick', shared);
      emitter.once('tick', shared);
      expect(emitter.listenerCount('tick')).toBe(2);
      emitter.off('tick', shared);
      expect(emitter.listenerCount('tick')).toBe(0);
      emitter.emit('tick', 1);
      expect(shared).not.toHaveBeenCalled();

      // Duplicate once() both firing once
      emitter.once('tick', shared);
      emitter.once('tick', shared);
      emitter.emit('tick', 2);
      emitter.emit('tick', 3);
      expect(shared).toHaveBeenCalledTimes(2);
      expect(emitter.listenerCount('tick')).toBe(0);

      // Mixed on() + once() both removed by off()
      shared.mockClear();
      emitter.on('tick', shared);
      emitter.once('tick', shared);
      expect(emitter.listenerCount('tick')).toBe(2);
      emitter.off('tick', shared);
      expect(emitter.listenerCount('tick')).toBe(0);
      emitter.emit('tick', 4);
      expect(shared).not.toHaveBeenCalled();
    });

    it('clears listeners and once wrappers via removeAllListeners(event?)', () => {
      const emitter = new TrustFlowEventEmitter<TestEvents>();
      const onTick = jest.fn();
      const onDone = jest.fn();

      emitter.once('tick', onTick);
      emitter.once('done', onDone);
      expect(emitter.listenerCount()).toBe(2);

      emitter.removeAllListeners('tick');
      expect(emitter.listenerCount('tick')).toBe(0);
      expect(emitter.listenerCount('done')).toBe(1);
      expect(emitter.emit('tick', 1)).toBe(false);

      emitter.removeAllListeners();
      expect(emitter.listenerCount()).toBe(0);
      expect(emitter.emit('done', 'finished')).toBe(false);
      expect((emitter as any).onceWrappers.size).toBe(0);
    });
  });
});

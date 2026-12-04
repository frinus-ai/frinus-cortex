// Espaço segurado no navegador: só avisa segurou / ainda segurando / soltou; digitação normal não muda.
import { describe, expect, it } from 'vitest';
import type { HoldKind } from './ptyinput';
import { SpaceHold, type HoldKeyEvent } from './spacehold';

class Clock {
  private items = new Map<number, { fn: () => void; ms: number }>();
  private seq = 1;
  readonly set = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const id = this.seq++;
    this.items.set(id, { fn, ms });
    return id as unknown as ReturnType<typeof setTimeout>;
  };
  readonly clear = (h: ReturnType<typeof setTimeout>): void => {
    this.items.delete(h as unknown as number);
  };
  /** Dispara os timers pendentes com este atraso. */
  fire(ms: number): void {
    for (const [id, t] of [...this.items]) {
      if (t.ms !== ms) continue;
      this.items.delete(id);
      t.fn();
    }
  }
  get size(): number {
    return this.items.size;
  }
}

function key(type: string, k: string, o: Partial<HoldKeyEvent> = {}): HoldKeyEvent {
  return { type, key: k, repeat: false, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, ...o };
}
const down = (k = ' ', o: Partial<HoldKeyEvent> = {}) => key('keydown', k, o);
const rep = (k = ' ') => key('keydown', k, { repeat: true });
const up = (k = ' ') => key('keyup', k);

function make(channel = true) {
  const sent: HoldKind[] = [];
  const changes: boolean[] = [];
  const clock = new Clock();
  let ok = channel;
  const h = new SpaceHold({
    send: (k) => {
      if (!ok) return false;
      sent.push(k);
      return true;
    },
    onChange: (v) => changes.push(v),
    setTimer: clock.set,
    clearTimer: clock.clear,
  });
  return { h, sent, changes, clock, setChannel: (v: boolean) => (ok = v) };
}

describe('SpaceHold', () => {
  it('espaço de digitação (toque) passa e não manda controle', () => {
    const t = make();
    expect(t.h.onKey(down())).toBe('pass');
    expect(t.h.onKey(key('keypress', ' '))).toBe('pass');
    expect(t.h.onKey(up())).toBe('pass');
    expect(t.sent).toEqual([]);
    expect(t.clock.size).toBe(0);
  });

  it('segurar: 1ª repetição manda start e é engolida; as próximas também; keyup manda end', () => {
    const t = make();
    expect(t.h.onKey(down())).toBe('pass'); // o toque vai pelo xterm
    expect(t.h.onKey(rep())).toBe('swallow');
    expect(t.h.onKey(key('keypress', ' ', { repeat: true }))).toBe('swallow');
    expect(t.h.onKey(rep())).toBe('swallow');
    expect(t.h.holding).toBe(true);
    expect(t.sent).toEqual(['start']);
    expect(t.h.onKey(up())).toBe('pass');
    expect(t.sent).toEqual(['start', 'end']);
    expect(t.changes).toEqual([true, false]);
    expect(t.clock.size).toBe(0);
  });

  it('batimento a cada 250 ms enquanto segura', () => {
    const t = make();
    t.h.onKey(down());
    t.h.onKey(rep());
    t.clock.fire(250);
    t.clock.fire(250);
    t.clock.fire(250);
    expect(t.sent).toEqual(['start', 'alive', 'alive', 'alive']);
    t.h.onKey(up());
    t.clock.fire(250);
    expect(t.sent.at(-1)).toBe('end');
  });

  it('sem repetição do sistema: espaço sem keyup por 600 ms conta como segurado', () => {
    const t = make();
    t.h.onKey(down());
    t.clock.fire(600);
    expect(t.sent).toEqual(['start']);
    t.h.onKey(up());
    expect(t.sent).toEqual(['start', 'end']);
  });

  it('keyup antes do limiar: o limiar não dispara', () => {
    const t = make();
    t.h.onKey(down());
    t.h.onKey(up());
    t.clock.fire(600);
    expect(t.sent).toEqual([]);
  });

  it('outra tecla com o espaço segurado solta (e passa)', () => {
    const t = make();
    t.h.onKey(down());
    t.h.onKey(rep());
    expect(t.h.onKey(down('a'))).toBe('pass');
    expect(t.sent).toEqual(['start', 'end']);
    expect(t.h.holding).toBe(false);
  });

  it('espaço com modificador nunca é hold (Shift+espaço, Ctrl+espaço) nem durante composição de IME', () => {
    const t = make();
    expect(t.h.onKey(key('keydown', ' ', { repeat: true, shiftKey: true }))).toBe('pass');
    expect(t.h.onKey(key('keydown', ' ', { repeat: true, ctrlKey: true }))).toBe('pass');
    expect(t.h.onKey(key('keydown', ' ', { repeat: true, isComposing: true }))).toBe('pass');
    expect(t.sent).toEqual([]);
  });

  it('end() (blur, aba escondida, terminal fechado) solta; sem hold ativo não manda nada', () => {
    const t = make();
    t.h.end();
    expect(t.sent).toEqual([]);
    t.h.onKey(down());
    t.h.onKey(rep());
    t.h.end();
    expect(t.sent).toEqual(['start', 'end']);
    expect(t.clock.size).toBe(0);
  });

  it('sem canal de controle (WebSocket fora): as repetições do navegador seguem como antes', () => {
    const t = make(false);
    t.h.onKey(down());
    expect(t.h.onKey(rep())).toBe('pass');
    expect(t.h.onKey(rep())).toBe('pass');
    expect(t.h.holding).toBe(false);
  });

  it('o canal cai no meio: para localmente no batimento seguinte (o watchdog do servidor solta lá)', () => {
    const t = make();
    t.h.onKey(down());
    t.h.onKey(rep());
    t.setChannel(false);
    t.clock.fire(250);
    expect(t.h.holding).toBe(false);
    expect(t.changes).toEqual([true, false]);
    expect(t.clock.size).toBe(0);
    expect(t.h.onKey(rep())).toBe('pass');
  });

  it('keydown novo do espaço com hold ativo (keyup perdido): solta antes e trata como toque', () => {
    const t = make();
    t.h.onKey(down());
    t.h.onKey(rep());
    expect(t.h.onKey(down())).toBe('pass');
    expect(t.sent).toEqual(['start', 'end']);
  });
});

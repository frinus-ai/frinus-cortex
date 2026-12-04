// Espaço segurado no navegador: só avisa segurou / ainda segurando / soltou; digitação normal não muda.
import { describe, expect, it } from 'vitest';
import type { HoldKind } from './ptyinput';
import { HOLD_REPEAT_FRESH_MS, SpaceHold, releaseHoldOnBlur, releaseHoldOnHidden, type HoldEventTarget, type HoldKeyEvent } from './spacehold';

class Clock {
  private items = new Map<number, { fn: () => void; ms: number }>();
  private seq = 1;
  /** Relógio (ms) que o SpaceHold lê; fire() o avança pelo atraso do timer. */
  t = 10_000;
  readonly now = (): number => this.t;
  readonly set = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const id = this.seq++;
    this.items.set(id, { fn, ms });
    return id as unknown as ReturnType<typeof setTimeout>;
  };
  readonly clear = (h: ReturnType<typeof setTimeout>): void => {
    this.items.delete(h as unknown as number);
  };
  /** Dispara os timers pendentes com este atraso. */
  fire(ms: number, lateBy = 0): void {
    this.t += ms + lateBy;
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
    now: clock.now,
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

  it('sem repetição do sistema (auto-repeat desligado): segurar o espaço NUNCA vira hold (sem gatilho por tempo)', () => {
    const t = make();
    t.h.onKey(down());
    t.clock.fire(600);
    t.clock.fire(5_000);
    expect(t.sent).toEqual([]);
    expect(t.h.holding).toBe(false);
    expect(t.clock.size).toBe(0);
    t.h.onKey(up());
    expect(t.sent).toEqual([]);
  });

  it('batimento só com repetição real recente: com as repetições chegando, segue indefinidamente', () => {
    const t = make();
    t.h.onKey(down());
    t.h.onKey(rep());
    for (let i = 0; i < 20; i++) {
      t.h.onKey(rep());
      t.clock.fire(250);
    }
    expect(t.sent.filter((k) => k === 'alive')).toHaveLength(20);
    expect(t.h.holding).toBe(true);
    t.h.onKey(up());
  });

  it('keyup perdido sem blur (repetições pararam): o batimento vira hold-end, nada de espaço por 120 s', () => {
    const t = make();
    t.h.onKey(down());
    t.h.onKey(rep());
    // Repetições param (atalho de captura de tela do sistema pegou o teclado; keyup nunca chega).
    for (let i = 0; i < 10 && t.h.holding; i++) t.clock.fire(250);
    expect(t.h.holding).toBe(false);
    expect(t.sent.at(-1)).toBe('end');
    const alives = t.sent.filter((k) => k === 'alive').length;
    expect(alives).toBeLessThanOrEqual(Math.ceil(HOLD_REPEAT_FRESH_MS / 250));
    expect(t.clock.size).toBe(0);
    expect(t.changes).toEqual([true, false]);
  });

  it('página travada (batimento atrasado): o atraso não conta contra a tecla', () => {
    const t = make();
    t.h.onKey(down());
    t.h.onKey(rep());
    t.clock.fire(250, 1_200); // a thread travou 1,2 s; as repetições ainda estão na fila
    expect(t.sent).toEqual(['start', 'alive']);
    expect(t.h.holding).toBe(true);
    t.h.onKey(rep()); // a fila de repetições chega
    t.clock.fire(250);
    expect(t.sent).toEqual(['start', 'alive', 'alive']);
    t.h.onKey(up());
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

class FakeTarget implements HoldEventTarget {
  visibilityState = 'visible';
  private ls = new Map<string, Set<() => void>>();
  addEventListener(type: string, fn: () => void): void {
    if (!this.ls.has(type)) this.ls.set(type, new Set());
    this.ls.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: () => void): void {
    this.ls.get(type)?.delete(fn);
  }
  emit(type: string): void {
    for (const fn of [...(this.ls.get(type) ?? [])]) fn();
  }
  count(type: string): number {
    return this.ls.get(type)?.size ?? 0;
  }
}

describe('ligação com a página (ptypane): blur e aba escondida soltam', () => {
  it('blur do terminal solta o espaço segurado', () => {
    const t = make();
    const el = new FakeTarget();
    const unbind = releaseHoldOnBlur(t.h, el);
    t.h.onKey(down());
    t.h.onKey(rep());
    el.emit('blur');
    expect(t.sent).toEqual(['start', 'end']);
    expect(t.h.holding).toBe(false);
    unbind();
    expect(el.count('blur')).toBe(0);
  });

  it('sem textarea (xterm não abriu): não quebra', () => {
    const t = make();
    expect(() => releaseHoldOnBlur(t.h, undefined)()).not.toThrow();
  });

  it('visibilitychange para escondida solta; para visível não faz nada; desligar remove o ouvinte', () => {
    const t = make();
    const doc = new FakeTarget();
    const unbind = releaseHoldOnHidden(t.h, doc);
    t.h.onKey(down());
    t.h.onKey(rep());
    doc.emit('visibilitychange'); // continua visível
    expect(t.h.holding).toBe(true);
    doc.visibilityState = 'hidden';
    doc.emit('visibilitychange');
    expect(t.sent).toEqual(['start', 'end']);
    unbind();
    expect(doc.count('visibilitychange')).toBe(0);
  });
});

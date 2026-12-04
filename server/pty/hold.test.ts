// Espaço segurado gerado no servidor: ritmo, watchdog (batimento e teto) e encerramento sem vazar timer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOLD_MAX_MS, HOLD_REPEAT_MS, HOLD_STALE_MS, parseHoldKind, SpaceRepeater, type HoldStopReason } from './hold';

/** Constantes do Claude Code 2.1.336 (controlador de voz): ativação e soltura do modo hold. */
const CLAUDE_ACTIVATION_GAP_MS = 120; // Ot: espaços seguidos a menos disto contam para os 5 da ativação
const CLAUDE_RELEASE_MS = 200; // q: 200 ms sem espaço = soltou

function harness(o: ConstructorParameters<typeof SpaceRepeater>[1] = {}) {
  const at: number[] = [];
  const stops: HoldStopReason[] = [];
  const r = new SpaceRepeater(
    (d) => {
      expect(d).toBe(' ');
      at.push(Date.now());
    },
    { onStop: (why) => stops.push(why), ...o },
  );
  return { r, at, stops };
}

describe('SpaceRepeater', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('valores escolhidos cabem nas janelas do Claude Code', () => {
    expect(HOLD_REPEAT_MS).toBeLessThan(CLAUDE_ACTIVATION_GAP_MS);
    expect(HOLD_REPEAT_MS * 3).toBeLessThan(CLAUDE_RELEASE_MS); // folga para 2 tiques perdidos
    expect(HOLD_STALE_MS).toBeGreaterThan(CLAUDE_RELEASE_MS);
  });

  it('escreve o 1º espaço na hora e depois a cada 33 ms, enquanto houver batimento', () => {
    const { r, at } = harness();
    r.handle('start');
    expect(at).toHaveLength(1);
    for (let i = 0; i < 12; i++) {
      vi.advanceTimersByTime(250);
      r.handle('alive');
    }
    const gaps = at.slice(1).map((t, i) => t - at[i]);
    expect(Math.max(...gaps)).toBe(HOLD_REPEAT_MS);
    expect(at.length).toBeGreaterThan(80); // 3 s a ~30/s
    expect(r.active).toBe(true);
    r.handle('end');
  });

  it('os 5 espaços da ativação do Claude saem em menos de 150 ms', () => {
    const { r, at } = harness();
    r.handle('start');
    vi.advanceTimersByTime(4 * HOLD_REPEAT_MS);
    expect(at).toHaveLength(5);
    expect(at[4] - at[0]).toBeLessThan(150);
    r.handle('end');
  });

  it('hold:end para na hora e não deixa timer', () => {
    const { r, at, stops } = harness();
    r.handle('start');
    vi.advanceTimersByTime(100);
    r.handle('end');
    const n = at.length;
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(at).toHaveLength(n);
    expect(stops).toEqual(['end']);
    expect(r.active).toBe(false);
  });

  it('watchdog: sem batimento por mais de 1,5 s, para sozinho', () => {
    const { r, at, stops } = harness();
    r.handle('start');
    vi.advanceTimersByTime(HOLD_STALE_MS + HOLD_REPEAT_MS * 2);
    expect(r.active).toBe(false);
    expect(stops).toEqual(['stale']);
    expect(vi.getTimerCount()).toBe(0);
    const n = at.length;
    expect(at[n - 1] - at[0]).toBeLessThanOrEqual(HOLD_STALE_MS);
    vi.advanceTimersByTime(1000);
    expect(at).toHaveLength(n);
  });

  it('travada de 1,2 s no navegador (batimento atrasado) não corta a repetição', () => {
    const { r, at } = harness();
    r.handle('start');
    vi.advanceTimersByTime(250);
    r.handle('alive');
    vi.advanceTimersByTime(250 + 1200); // próximo batimento só depois da travada
    r.handle('alive');
    expect(r.active).toBe(true);
    const gaps = at.slice(1).map((t, i) => t - at[i]);
    expect(Math.max(...gaps)).toBe(HOLD_REPEAT_MS);
    r.handle('end');
  });

  it('batimento depois do watchdog (página travou além de 1,5 s) RELIGA a repetição, como um start', () => {
    const { r, at, stops } = harness();
    r.handle('start');
    vi.advanceTimersByTime(HOLD_STALE_MS + 100);
    expect(stops).toEqual(['stale']);
    const n = at.length;
    r.handle('alive');
    expect(r.active).toBe(true);
    expect(at).toHaveLength(n + 1); // espaço na hora
    vi.advanceTimersByTime(HOLD_REPEAT_MS * 3);
    expect(at).toHaveLength(n + 4);
    r.handle('alive'); // idempotente: segue um timer só
    expect(vi.getTimerCount()).toBe(1);
    r.handle('end');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('religar pelo batimento não zera o teto de 120 s', () => {
    const { r, stops } = harness();
    r.handle('start');
    vi.advanceTimersByTime(HOLD_MAX_MS - 1_000);
    expect(stops).toEqual(['stale']);
    r.handle('alive');
    for (let t = 0; t < 2_000; t += 250) {
      vi.advanceTimersByTime(250);
      r.handle('alive');
    }
    expect(stops).toEqual(['stale', 'max']);
    expect(r.active).toBe(false);
    r.handle('alive'); // depois do teto, só um start novo
    expect(r.active).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('depois de end (inclusive end após o watchdog), batimento atrasado NÃO religa', () => {
    const { r, at } = harness();
    r.handle('start');
    r.handle('end');
    r.handle('alive');
    expect(r.active).toBe(false);
    r.handle('start');
    vi.advanceTimersByTime(HOLD_STALE_MS + 100); // stale
    r.handle('end');
    const n = at.length;
    r.handle('alive');
    vi.advanceTimersByTime(500);
    expect(at).toHaveLength(n);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('teto absoluto: para aos 120 s mesmo com batimento', () => {
    const { r, stops } = harness();
    r.handle('start');
    for (let t = 0; t < HOLD_MAX_MS + 1000; t += 250) {
      vi.advanceTimersByTime(250);
      r.handle('alive');
    }
    expect(r.active).toBe(false);
    expect(stops).toEqual(['max']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hold:start repetido vale como batimento (um timer só)', () => {
    const { r } = harness();
    r.handle('start');
    r.handle('start');
    r.handle('start');
    expect(vi.getTimerCount()).toBe(1);
    r.handle('end');
  });

  it('com atraso inicial, um hold:end antes do atraso não escreve nada', () => {
    const { r, at } = harness({ startDelayMs: 300 });
    r.handle('start');
    vi.advanceTimersByTime(200);
    r.handle('end');
    vi.advanceTimersByTime(500);
    expect(at).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('falha ao escrever (pty fechou): para e limpa', () => {
    const stops: HoldStopReason[] = [];
    let n = 0;
    const r = new SpaceRepeater(
      () => {
        if (++n > 2) throw new Error('EIO');
      },
      { onStop: (w) => stops.push(w) },
    );
    r.handle('start');
    vi.advanceTimersByTime(200);
    expect(stops).toEqual(['error']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('parseHoldKind só aceita start/alive/end', () => {
    expect(parseHoldKind('start')).toBe('start');
    expect(parseHoldKind('alive')).toBe('alive');
    expect(parseHoldKind('end')).toBe('end');
    expect(parseHoldKind('stop')).toBeUndefined();
    expect(parseHoldKind(1)).toBeUndefined();
  });
});

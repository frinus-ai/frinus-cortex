// Registro antigo (sessions/<pid>.json de antes de reiniciar) cujo PID voltou como thread ou como outro processo.
import { describe, expect, it } from 'vitest';
import { linuxProcStartMs, linuxTgid, pidAlive, registryMatchesProcess } from './registry';

const linux = process.platform === 'linux';

describe('linuxTgid', () => {
  it.runIf(linux)('lê o Tgid do /proc/<pid>/status', () => {
    const status = 'Name:\tBun Pool 8\nUmask:\t0022\nState:\tS\nTgid:\t10688\nNgid:\t0\nPid:\t10706\n';
    expect(linuxTgid(10706, () => status)).toBe(10688);
  });
  it.runIf(linux)('sem /proc legível: undefined', () => {
    expect(linuxTgid(1, () => { throw new Error('ENOENT'); })).toBeUndefined();
  });
});

describe('pidAlive', () => {
  it('o próprio processo está vivo', () => {
    expect(pidAlive(process.pid)).toBe(true);
  });
  it.runIf(linux)('uma thread de outro processo NÃO conta como sessão viva', async () => {
    const { readdirSync } = await import('node:fs');
    const tids = readdirSync(`/proc/${process.pid}/task`).map(Number).filter((t) => t !== process.pid);
    expect(tids.length).toBeGreaterThan(0); // o Node sempre tem threads de trabalho
    expect(pidAlive(tids[0])).toBe(false);
  });
});

describe('linuxProcStartMs', () => {
  it.runIf(linux)('calcula o início a partir de btime + ticks (comando com espaços e parênteses)', () => {
    const files: Record<string, string> = {
      '/proc/42/stat': '42 (Bun Pool (8) x) S 1 42 42 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 12345 0 0',
      '/proc/stat': 'cpu 1 2 3\nbtime 1796000000\nprocesses 9\n',
    };
    expect(linuxProcStartMs(42, (p) => files[p])).toBe(1796000000 * 1000 + 123450);
  });
  it.runIf(linux)('o início do próprio processo bate com o relógio', () => {
    const start = linuxProcStartMs(process.pid);
    expect(start).toBeDefined();
    expect(Math.abs(Date.now() - process.uptime() * 1000 - (start as number))).toBeLessThan(5_000);
  });
});

describe('registryMatchesProcess', () => {
  const startedAt = 1_796_138_283_268;
  it('processo que começou antes do registro (com folga) é o mesmo', () => {
    expect(registryMatchesProcess({ pid: 1, startedAt }, () => startedAt - 800)).toBe(true);
  });
  it('processo que começou depois do registro é outro (PID reaproveitado após reiniciar)', () => {
    expect(registryMatchesProcess({ pid: 1, startedAt }, () => startedAt + 2 * 86_400_000)).toBe(false);
  });
  it('sem dado para conferir: confia no registro', () => {
    expect(registryMatchesProcess({ pid: 1 }, () => startedAt + 2 * 86_400_000)).toBe(true);
    expect(registryMatchesProcess({ pid: 1, startedAt }, () => undefined)).toBe(true);
  });
});

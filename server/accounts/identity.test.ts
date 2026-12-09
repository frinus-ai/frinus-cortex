// Cor e sigla estáveis das contas (identity.ts), o uso em detectAccounts / contas do Codex e a conta apagada que sai
// da lista (AccountsService).
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { setQuiet } from '../log';
import { detectCodexAccounts } from '../sources/codex/accounts';
import { tempDir } from '../test/fixtures';
import { detectAccounts, discoverClaudeDirs } from './detect';
import { ACCOUNT_COLORS, assignAccountColors, assignAliasShorts, shortCandidates } from './identity';
import { AccountsService } from './service';

setQuiet(true);

const ids7 = ['.claude-fantasy', '.claude-fantasy.bak-manual', '.claude-jannuzzi', '.claude-monetizze', '.claude-rdx', '.claude-sc', '.claude-supermaxi'];

describe('paleta', () => {
  it('15 cores hexadecimais únicas, com as 5 históricas no começo', () => {
    expect(ACCOUNT_COLORS).toHaveLength(15);
    expect(new Set(ACCOUNT_COLORS).size).toBe(15);
    for (const c of ACCOUNT_COLORS) expect(c).toMatch(/^#[0-9a-f]{6}$/);
    expect(ACCOUNT_COLORS.slice(0, 5)).toEqual(['#f08a3c', '#4aa8e8', '#5cc97b', '#a77bf3', '#f06fa0']);
  });

  it('todas legíveis sobre o fundo roxo escuro (luminância relativa bem acima da do fundo)', () => {
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const bg = lum('#1e1530');
    for (const c of ACCOUNT_COLORS) expect((lum(c) + 0.05) / (bg + 0.05)).toBeGreaterThan(4.5);
  });
});

describe('cor estável por conta', () => {
  it('não depende da posição nem das outras contas (sem colisão)', () => {
    const a = assignAccountColors(['x1', 'x2', 'x3'].map((key) => ({ key })));
    // Ordem trocada e uma conta nova no meio: as que já existiam mantêm a cor.
    const b = assignAccountColors(['x3', 'x1', 'x2'].map((key) => ({ key })));
    expect(b).toEqual([a[2], a[0], a[1]]);
    const solo = (k: string) => assignAccountColors([{ key: k }])[0];
    expect(a).toEqual([solo('x1'), solo('x2'), solo('x3')]);
  });

  it('adicionar ou remover uma conta não muda a cor das outras (as 7 reais, sem colisão)', () => {
    const all = assignAccountColors(ids7.map((key) => ({ key })));
    expect(new Set(all).size).toBe(7);
    const without = ids7.filter((i) => i !== '.claude-sc');
    const less = assignAccountColors(without.map((key) => ({ key })));
    without.forEach((id, i) => expect(less[i]).toBe(all[ids7.indexOf(id)]));
    const more = assignAccountColors([...ids7, '.claude-nova'].map((key) => ({ key })));
    ids7.forEach((_, i) => expect(more[i]).toBe(all[i]));
  });

  it('colisão: contas diferentes nunca repetem a cor enquanto houver cor livre (15 contas = 15 cores)', () => {
    const keys = Array.from({ length: 15 }, (_, i) => `.claude-conta${i}`);
    const colors = assignAccountColors(keys.map((key) => ({ key })));
    expect(new Set(colors).size).toBe(15);
    // Determinístico: mesma entrada, mesma saída (e a ordem da lista não importa).
    expect(assignAccountColors(keys.map((key) => ({ key })))).toEqual(colors);
    const rev = assignAccountColors([...keys].reverse().map((key) => ({ key })));
    expect([...rev].reverse()).toEqual(colors);
    // Passou de 15: repete, mas não quebra.
    expect(assignAccountColors([...keys, 'extra'].map((key) => ({ key })))).toHaveLength(16);
  });

  it('override explícito tem prioridade e reserva a cor; "taken" também', () => {
    const home = assignAccountColors([{ key: 'a' }])[0];
    const c = assignAccountColors([{ key: 'a' }, { key: 'b', fixed: home }]);
    expect(c[1]).toBe(home);
    expect(c[0]).not.toBe(home);
    expect(assignAccountColors([{ key: 'a' }], [home])[0]).not.toBe(home);
    expect(assignAccountColors([{ key: 'a', fixed: '#123456' }])).toEqual(['#123456']);
  });
});

describe('sigla pelo alias', () => {
  it('candidatas: 3 primeiras letras, iniciais dos pedaços, e variações', () => {
    expect(shortCandidates('rdx')[0]).toBe('RDX');
    expect(shortCandidates('sc')[0]).toBe('SC');
    expect(shortCandidates('fantasy.bak-manual').slice(0, 3)).toEqual(['FAN', 'FBM', 'FAM']);
    expect(shortCandidates('Cafeteria')[0]).toBe('CAF');
    expect(shortCandidates('---')).toEqual([]);
    for (const c of shortCandidates('fantasy.bak-manual')) expect(c.length).toBeLessThanOrEqual(3);
  });

  it('as 7 contas reais', () => {
    const s = assignAliasShorts(ids7.map((key) => ({ key, alias: key.replace('.claude-', '') })));
    expect(s).toEqual(['FAN', 'FBM', 'JAN', 'MON', 'RDX', 'SC', 'SUP']);
  });

  it('sem colisão: quem tem o alias mais curto fica com a sigla ideal; fixas reservam; estável ao adicionar', () => {
    const items = [
      { key: 'k1', alias: 'fantasy' },
      { key: 'k2', alias: 'fantasy2' },
      { key: 'k3', alias: 'fanta', fixed: undefined },
    ];
    const s = assignAliasShorts(items);
    expect(new Set(s).size).toBe(3);
    expect(s[2]).toBe('FAN'); // alias mais curto
    // Sigla fixa (alias de shell) é reservada: ninguém mais usa
    const f = assignAliasShorts([{ key: 'a', alias: 'rdx' }, { key: 'b', alias: 'zzz', fixed: 'RDX' }]);
    expect(f[1]).toBe('RDX');
    expect(f[0]).not.toBe('RDX');
    expect(f[0]).toMatch(/^RD/);
    // Conta nova com outro alias não muda as existentes
    const base = assignAliasShorts(ids7.map((key) => ({ key, alias: key.replace('.claude-', '') })));
    const more = assignAliasShorts([...ids7, '.claude-zeta'].map((key) => ({ key, alias: key.replace('.claude-', '') })));
    expect(more.slice(0, 7)).toEqual(base);
    expect(more[7]).toBe('ZET');
  });
});

function mkClaude(home: string, name: string): string {
  const dir = join(home, name);
  mkdirSync(join(dir, 'projects'), { recursive: true });
  writeFileSync(join(dir, '.claude.json'), JSON.stringify({ mcpServers: { frinus: { command: 'frinus-mcp' } } }));
  return dir;
}

describe('detectAccounts no perfil Frinus', () => {
  it('sigla e cor estáveis pelo alias; override e alias de shell têm prioridade', () => {
    const tmp = tempDir();
    try {
      const dirs = ids7.map((id) => mkClaude(tmp.dir, id));
      const env = { FRINUS_ONLY: '1' };
      const accs = detectAccounts(dirs, { home: tmp.dir, env });
      expect(accs.map((a) => a.short)).toEqual(['FAN', 'FBM', 'JAN', 'MON', 'RDX', 'SC', 'SUP']);
      expect(accs.map((a) => a.name)).toEqual(['fantasy', 'fantasy.bak-manual', 'jannuzzi', 'monetizze', 'rdx', 'sc', 'supermaxi']);
      expect(new Set(accs.map((a) => a.color)).size).toBe(7);
      // Conta nova entra e uma sai: as outras mantêm sigla e cor.
      const nova = mkClaude(tmp.dir, '.claude-zeta');
      const more = detectAccounts([...dirs.slice(2), nova, ...dirs.slice(0, 2)], { home: tmp.dir, env });
      for (const a of accs) expect(more.find((m) => m.id === a.id)).toMatchObject({ short: a.short, color: a.color });
      const less = detectAccounts(dirs.filter((d) => !d.endsWith('-rdx')), { home: tmp.dir, env });
      for (const a of less) expect(accs.find((m) => m.id === a.id)).toMatchObject({ short: a.short, color: a.color });
      // Alias de shell (<= 3 letras) e override de short/cor mandam.
      writeFileSync(join(tmp.dir, '.zshrc'), `alias r='CLAUDE_CONFIG_DIR="$HOME/.claude-sc" claude'\n`);
      const ov = JSON.stringify([{ id: '.claude-rdx', short: 'Q', color: '#010203' }]);
      const prio = detectAccounts(dirs, { home: tmp.dir, env: { ...env, HABBLAUD_ACCOUNTS: ov } });
      expect(prio.find((a) => a.id === '.claude-sc')?.short).toBe('R');
      expect(prio.find((a) => a.id === '.claude-rdx')).toMatchObject({ short: 'Q', color: '#010203' });
    } finally {
      tmp.cleanup();
    }
  });

  it('fora do perfil Frinus a letra continua sequencial (A, B...) e a cor também é estável', () => {
    const tmp = tempDir();
    try {
      const dirs = ['.claude-a1', '.claude-b2'].map((id) => mkClaude(tmp.dir, id));
      const accs = detectAccounts(dirs, { home: tmp.dir, env: {} });
      expect(accs.map((a) => a.short)).toEqual(['A', 'B']);
      expect(accs[0].color).toBe(assignAccountColors([{ key: '.claude-a1' }, { key: '.claude-b2' }])[0]);
    } finally {
      tmp.cleanup();
    }
  });

  it('o badge cabe 3 letras (limite de 3 caracteres em todas as siglas)', () => {
    for (const a of ['rdx', 'fantasy.bak-manual', 'super-maxi-loja-1', 'a', 'çãõ-x'])
      for (const c of shortCandidates(a)) expect(c.length).toBeLessThanOrEqual(3);
  });
});

describe('contas do Codex: cor estável', () => {
  it('hash do id, sem repetir as do Claude Code e sem mudar ao entrar outra conta', () => {
    const tmp = tempDir();
    try {
      const mk = (n: string) => {
        const d = join(tmp.dir, n);
        mkdirSync(join(d, 'sessions'), { recursive: true });
        mkdirSync(join(d, 'thread-writer-locks'));
        return d;
      };
      const [a, b, c] = ['.codex', '.codex-um', '.codex-dois'].map(mk);
      const taken = { colors: ACCOUNT_COLORS.slice(0, 4) };
      const three = detectCodexAccounts([a, b, c], { home: tmp.dir, env: {}, taken });
      expect(new Set(three.map((x) => x.color)).size).toBe(3);
      for (const x of three) expect(taken.colors).not.toContain(x.color);
      const two = detectCodexAccounts([c, a], { home: tmp.dir, env: {}, taken });
      expect(two.map((x) => x.color)).toEqual([three[2].color, three[0].color]);
      // Override explícito continua mandando.
      const ov = detectCodexAccounts([a], { home: tmp.dir, env: { HABBLAUD_ACCOUNTS: JSON.stringify([{ provider: 'codex', mountDir: a, color: '#abcdef' }]) } });
      expect(ov[0].color).toBe('#abcdef');
    } finally {
      tmp.cleanup();
    }
  });
});

describe('AccountsService: conta cuja pasta sumiu', () => {
  it('o refresh periódico re-descobre as pastas: a apagada sai, a nova entra, e o uso dela é esquecido', () => {
    const tmp = tempDir();
    try {
      const rdx = mkClaude(tmp.dir, '.claude-rdx');
      const bak = mkClaude(tmp.dir, '.claude-fantasy.bak-manual');
      const env = { FRINUS_ONLY: '1' };
      let changes = 0;
      const svc = new AccountsService({
        dirs: discoverClaudeDirs(env, tmp.dir),
        discoverDirs: () => discoverClaudeDirs(env, tmp.dir),
        home: tmp.dir,
        env,
        onChange: () => changes++,
      });
      expect(svc.entries().map((e) => e.id)).toEqual(['.claude-fantasy.bak-manual', '.claude-rdx']);
      const before = svc.list(new Map());
      rmSync(bak, { recursive: true });
      changes = 0;
      svc.refresh();
      expect(svc.entries().map((e) => e.id)).toEqual(['.claude-rdx']);
      expect(changes).toBe(1);
      // A cor e a sigla da que ficou não mudaram.
      const after = svc.list(new Map());
      expect(after[0]).toMatchObject({ id: '.claude-rdx', short: 'RDX', color: before.find((b) => b.id === '.claude-rdx')?.color });
      // Conta nova aparece no refresh seguinte, sem mexer nas existentes.
      mkClaude(tmp.dir, '.claude-sc');
      svc.refresh();
      expect(svc.entries().map((e) => e.id)).toEqual(['.claude-rdx', '.claude-sc']);
      expect(svc.list(new Map())[0]).toMatchObject({ id: '.claude-rdx', color: after[0].color, short: 'RDX' });
      void rdx;
    } finally {
      tmp.cleanup();
    }
  });

  it('descoberta que falha mantém a lista; sem discoverDirs o refresh só relê', () => {
    const tmp = tempDir();
    try {
      const d = mkClaude(tmp.dir, '.claude-rdx');
      let boom = false;
      const svc = new AccountsService({
        dirs: [d],
        discoverDirs: () => {
          if (boom) throw new Error('x');
          return [d];
        },
        home: tmp.dir,
        env: {},
        onChange: () => {},
      });
      boom = true;
      svc.refresh();
      expect(svc.entries()).toHaveLength(1);
      const plain = new AccountsService({ dirs: [d], home: tmp.dir, env: {}, onChange: () => {} });
      plain.refresh();
      expect(plain.entries()).toHaveLength(1);
    } finally {
      tmp.cleanup();
    }
  });
});

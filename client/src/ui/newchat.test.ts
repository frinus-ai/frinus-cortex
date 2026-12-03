// Nova conversa: a pasta inicial e os atalhos de pasta de cada conta (a fixada, a última usada e as do histórico).
import { describe, expect, it } from 'vitest';
import { accountFolders } from './newchat';

const server = [
  { path: '/home/r/www/centerpag', name: 'centerpag', sessions: 7 },
  { path: '/home/r/www/monolito/app', name: 'app', sessions: 6 },
  { path: '/home/r/www/outro', name: 'outro', sessions: 1 },
  { path: '/home/r/www/quarto', name: 'quarto', sessions: 1 },
];

describe('accountFolders', () => {
  it('sem nada guardado: a mais recente do histórico da conta e até 3 atalhos', () => {
    const r = accountFolders(server, '', '');
    expect(r.initial).toBe('/home/r/www/centerpag');
    expect(r.shortcuts.map((s) => s.name)).toEqual(['centerpag', 'app', 'outro']);
  });

  it('a última usada com a conta vence o histórico e vem primeiro nos atalhos', () => {
    const r = accountFolders(server, '', '/home/r/www/monolito/app/');
    expect(r.initial).toBe('/home/r/www/monolito/app');
    expect(r.shortcuts.map((s) => s.path)).toEqual(['/home/r/www/monolito/app', '/home/r/www/centerpag', '/home/r/www/outro']);
  });

  it('a fixada vence tudo, aparece marcada e mesmo fora do histórico', () => {
    const r = accountFolders(server, '/home/r/fixa', '/home/r/www/monolito/app');
    expect(r.initial).toBe('/home/r/fixa');
    expect(r.shortcuts[0]).toEqual({ path: '/home/r/fixa', name: 'fixa', pinned: true });
    expect(r.shortcuts.filter((s) => s.pinned)).toHaveLength(1);
  });

  it('conta sem histórico nem preferência: sem pasta inicial (fica a de antes)', () => {
    expect(accountFolders([], '', '')).toEqual({ initial: '', shortcuts: [] });
  });
});

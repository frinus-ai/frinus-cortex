import { describe, expect, it } from 'vitest';
import type { TerminalEntry } from '../../../shared/types';
import { contributionChips, contributionEmpty, lastTurn, mergeEntries } from './lastreply-model';

let n = 0;
const user = (id: string, text = 'faz isso'): TerminalEntry => ({ kind: 'user', id, at: ++n, text });
const say = (id: string, text: string): TerminalEntry => ({ kind: 'assistant', id, at: ++n, text });
const tool = (id: string): TerminalEntry => ({ kind: 'tool', id, at: ++n, tool: 'Bash', title: 'Bash(ls)' });
const result = (id: string, toolUseId: string): TerminalEntry => ({ kind: 'result', id, at: ++n, toolUseId, text: 'ok' });
const think = (id: string): TerminalEntry => ({ kind: 'thinking', id, at: ++n });
const sys = (id: string): TerminalEntry => ({ kind: 'system', id, at: ++n, text: 'compactou' });

describe('lastTurn', () => {
  it('conversa vazia: nada', () => {
    expect(lastTurn([])).toMatchObject({ request: null, reply: null, pending: false });
  });

  it('só o pedido, sem resposta ainda', () => {
    const t = lastTurn([user('u1', 'oi')]);
    expect(t.reply).toBeNull();
    expect(t.request).toBe('oi');
    expect(t.pending).toBe(true);
  });

  it('junta os blocos de texto consecutivos (pensamento e sistema no meio não quebram)', () => {
    const t = lastTurn([user('u1', 'explica'), say('a1', 'Primeiro.'), think('t1'), say('a2', 'Segundo.'), sys('s1'), say('a3', 'Terceiro.')]);
    expect(t.reply).toBe('Primeiro.\n\nSegundo.\n\nTerceiro.');
    expect(t.request).toBe('explica');
    expect(t.partial).toBe(false);
    expect(t.pending).toBe(false);
  });

  it('ferramenta no meio: só o texto depois dela é a resposta final', () => {
    const t = lastTurn([user('u1'), say('a1', 'Vou ler o arquivo.'), tool('x1'), result('r1', 'x1'), say('a2', 'Pronto, está assim.')]);
    expect(t.reply).toBe('Pronto, está assim.');
    expect(t.partial).toBe(false);
  });

  it('resposta em andamento: termina em ferramenta, vale o último texto e fica parcial', () => {
    const t = lastTurn([user('u1'), say('a1', 'Vou rodar os testes.'), tool('x1')]);
    expect(t.reply).toBe('Vou rodar os testes.');
    expect(t.partial).toBe(true);
    const done = lastTurn([user('u1'), say('a1', 'Vou rodar os testes.'), tool('x1'), result('r1', 'x1')]);
    expect(done.partial).toBe(true);
  });

  it('pedido novo sem resposta: mantém a anterior e marca pending, com o pedido novo', () => {
    const t = lastTurn([user('u1', 'antigo'), say('a1', 'Feito.'), user('u2', 'novo pedido')]);
    expect(t.reply).toBe('Feito.');
    expect(t.pending).toBe(true);
    expect(t.request).toBe('novo pedido');
  });

  it('só considera o último turno e o pedido que o abriu', () => {
    const t = lastTurn([user('u1', 'um'), say('a1', 'R1'), user('u2', 'dois'), say('a2', 'R2')]);
    expect(t.reply).toBe('R2');
    expect(t.request).toBe('dois');
  });

  it('a chave muda quando entra um bloco novo', () => {
    const a = lastTurn([user('u1'), say('a1', 'x')]);
    const b = lastTurn([user('u1'), say('a1', 'x'), say('a2', 'y')]);
    expect(a.replyKey).not.toBe(b.replyKey);
  });

  it('ignora blocos de texto vazios', () => {
    expect(lastTurn([user('u1'), say('a1', '   ')]).reply).toBeNull();
  });
});

describe('mergeEntries', () => {
  it('não repete e respeita o limite (os mais antigos saem)', () => {
    const base = [user('u1'), say('a1', 'x')];
    expect(mergeEntries(base, [say('a1', 'x'), say('a2', 'y')])).toHaveLength(3);
    const many = mergeEntries([], Array.from({ length: 10 }, (_, i) => say(`a${i}`, 'z')), 4);
    expect(many.map((e) => e.id)).toEqual(['a6', 'a7', 'a8', 'a9']);
  });
});

describe('contribuição', () => {
  const zero = { memories: 0, searches: 0, specialists: 0, tasks: 0, deliveries: 0 };
  it('oculta quando tudo é zero e aparece com qualquer contador', () => {
    expect(contributionEmpty(zero)).toBe(true);
    expect(contributionEmpty({ ...zero, tasks: 1 })).toBe(false);
    expect(contributionEmpty({ ...zero, deliveries: 2 })).toBe(false);
  });

  it('linha de chips compacta; especialistas só no agente principal', () => {
    expect(contributionChips(zero, true)).toBe('🧠 0 · 🔎 0 · 👥 0 · ✅ 0 · 📦 0');
    expect(contributionChips({ ...zero, memories: 3 }, false)).toBe('🧠 3 · 🔎 0 · ✅ 0 · 📦 0');
  });
});

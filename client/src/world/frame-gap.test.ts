// A cena cede quadros ao terminal interativo (eco das teclas e /voice sem atraso quando o navegador está sem GPU).
import { describe, expect, it } from 'vitest';
import { sceneFrameGapMs } from './index';

interface FakeTerm {
  max?: boolean;
  focused?: boolean;
  holding?: boolean;
}

function fakeDoc(...terms: FakeTerm[]) {
  const focusInside = {};
  const els = terms.map((t) => ({
    classList: { contains: (c: string) => c === 'is-max' && !!t.max },
    contains: (n: unknown) => !!t.focused && n === focusInside,
    querySelector: (sel: string) => (sel === '.is-holding' && t.holding ? {} : null),
  }));
  return {
    querySelectorAll: () => els,
    activeElement: terms.some((t) => t.focused) ? focusInside : {},
  } as unknown as Pick<Document, 'querySelectorAll' | 'activeElement'>;
}

describe('sceneFrameGapMs', () => {
  it('sem terminal aberto: todo quadro', () => expect(sceneFrameGapMs(fakeDoc())).toBe(0));
  it('terminal aberto sem foco: todo quadro', () => expect(sceneFrameGapMs(fakeDoc({}))).toBe(0));
  it('digitando no terminal: ~15 quadros/s', () => expect(sceneFrameGapMs(fakeDoc({ focused: true }))).toBe(66));
  it('terminal maximizado cobre a cena: 2 quadros/s', () => expect(sceneFrameGapMs(fakeDoc({ max: true }))).toBe(500));
  it('várias janelas: digitando na segunda conta', () => expect(sceneFrameGapMs(fakeDoc({}, { focused: true }))).toBe(66));
  it('várias janelas: uma maximizada basta, mesmo com o foco noutra', () => expect(sceneFrameGapMs(fakeDoc({ focused: true }, { max: true }))).toBe(500));
  it('segurando o espaço (/voice hold): 4 quadros/s', () => expect(sceneFrameGapMs(fakeDoc({ focused: true, holding: true }))).toBe(250));
  it('segurando numa janela e o foco noutra: vale o maior intervalo', () => expect(sceneFrameGapMs(fakeDoc({ holding: true }, { focused: true }))).toBe(250));
  it('maximizado continua mandando, mesmo segurando o espaço', () => expect(sceneFrameGapMs(fakeDoc({ holding: true, max: true }))).toBe(500));
});

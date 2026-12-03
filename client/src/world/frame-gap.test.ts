// A cena cede quadros ao terminal interativo (eco das teclas e /voice sem atraso quando o navegador está sem GPU).
import { describe, expect, it } from 'vitest';
import { sceneFrameGapMs } from './index';

function fakeDoc(term: { max?: boolean; focused?: boolean } | null) {
  const el = term && {
    classList: { contains: (c: string) => c === 'is-max' && !!term.max },
    contains: (n: unknown) => n === focusInside,
  };
  const focusInside = {};
  return {
    querySelector: () => el,
    activeElement: term?.focused ? focusInside : {},
  } as unknown as Pick<Document, 'querySelector' | 'activeElement'>;
}

describe('sceneFrameGapMs', () => {
  it('sem terminal aberto: todo quadro', () => expect(sceneFrameGapMs(fakeDoc(null))).toBe(0));
  it('terminal aberto sem foco: todo quadro', () => expect(sceneFrameGapMs(fakeDoc({}))).toBe(0));
  it('digitando no terminal: ~15 quadros/s', () => expect(sceneFrameGapMs(fakeDoc({ focused: true }))).toBe(66));
  it('terminal maximizado cobre a cena: 2 quadros/s', () => expect(sceneFrameGapMs(fakeDoc({ max: true }))).toBe(500));
});

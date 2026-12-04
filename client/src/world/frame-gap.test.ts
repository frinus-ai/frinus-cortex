// A cena cede quadros ao terminal interativo (eco das teclas e /voice sem atraso quando o navegador está sem GPU).
import { describe, expect, it } from 'vitest';
import { SCENE_MAX_FPS_GAP_MS, SCENE_REDUCED_GAP_MS, sceneFrameGapMs, shouldDraw } from './index';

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

describe('shouldDraw (teto de q/s da cena)', () => {
  const G = SCENE_MAX_FPS_GAP_MS;
  it('primeiro quadro sempre desenha', () => expect(shouldDraw(1000, 0, false, G)).toBe(true));
  it('aba oculta nunca desenha, nem com gesto', () => {
    expect(shouldDraw(1000, 0, true, G)).toBe(false);
    expect(shouldDraw(5000, 100, true, 0, true)).toBe(false);
  });
  it('quadro de 60 Hz logo após o último é pulado; o seguinte (33 ms) desenha', () => {
    expect(shouldDraw(1016.7, 1000, false, G)).toBe(false);
    expect(shouldDraw(1033.4, 1000, false, G)).toBe(true);
  });
  it('gesto recente ignora o teto', () => expect(shouldDraw(1016.7, 1000, false, G, true)).toBe(true));
  it('gap 0 desenha todo quadro', () => expect(shouldDraw(1001, 1000, false, 0)).toBe(true));
  it('movimento reduzido: ~10 q/s', () => {
    expect(shouldDraw(1050, 1000, false, SCENE_REDUCED_GAP_MS)).toBe(false);
    expect(shouldDraw(1100, 1000, false, SCENE_REDUCED_GAP_MS)).toBe(true);
  });
});

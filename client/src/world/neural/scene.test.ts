// Tema "Cérebro": sessão fechada no terminal (some do snapshot) não pode ficar como fantasma na cena.
// A coreografia de saída do prédio (andar até o elevador) nunca termina aqui, porque o layout
// reescreve a posição a cada frame — então quem sai precisa sumir na hora.
import { describe, expect, it } from 'vitest';
import type { AgentInfo, OfficeSnapshot, RoomInfo } from '../../../../shared/types';
import type { Appearance, ArtModule, RoomTheme } from '../../art/api';
import { DEFAULT_WORLD_OPTIONS } from '../api';
import { Sim } from '../sim/sim';
import { NeuralScene } from './scene';

const T0 = 1_700_000_000_000;

const theme = {
  carpet: '#4f6d8f',
  carpet2: '#486685',
  wall: { base: '#e6e2da', trim: '#9a8f80', pattern: 'plain' },
  accent: '#3f7fd8',
  deskVariant: 'wood',
  chairVariant: 'black',
} as RoomTheme;
const appearance = { skin: '#f0c8a0', hairStyle: 'short', topStyle: 'tshirt', accessory: 'none', lanyard: null, look: 'm' } as unknown as Appearance;
const art = { appearanceFromSeed: () => appearance, roomTheme: () => theme } as unknown as ArtModule;

const room = (id: string, slot: number): RoomInfo => ({ id, name: id.replace('/', ''), path: id, slot, seed: slot * 99 + 7, createdAt: T0 });

function agent(id: string, roomId: string, extra: Partial<AgentInfo> = {}): AgentInfo {
  return {
    id,
    kind: 'main',
    roomId,
    name: 'Frinus',
    look: 'f',
    role: 'Agente principal',
    sessionId: `s-${id}`,
    account: '.claude',
    status: 'working',
    recent: [],
    tasks: [],
    startedAt: T0,
    lastEventAt: T0,
    statusSince: T0,
    stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
    seed: id.length * 1234567,
    ...extra,
  };
}

function snap(rooms: RoomInfo[], agents: AgentInfo[], serverTime: number, rev: number): OfficeSnapshot {
  return {
    rev,
    serverTime,
    rooms,
    agents,
    accounts: [{ id: '.claude', short: 'C', name: 'Conta C', color: '#f08a3c', configDir: '~/.claude', sessions: 1, usageStatus: 'ok' }],
    meta: { demo: true, sources: [], startedAt: T0, version: 't' },
  };
}

/** Laço igual ao do world/index.ts no tema frinus: sim.update e depois o layout neural. */
function run(sim: Sim, scene: NeuralScene, clock: { now: number }, seconds: number): void {
  for (let i = 0; i < Math.round(seconds * 30); i++) {
    clock.now += 1000 / 30;
    sim.update(1 / 30, clock.now);
    scene.layout(sim, clock.now);
  }
}

describe('cena neural: sessões encerradas', () => {
  it('sessão (e seu especialista) que sai do snapshot some da cena sem recarregar', () => {
    const sim = new Sim(art, () => ({ ...DEFAULT_WORLD_OPTIONS, liveliness: 'calm' }));
    const scene = new NeuralScene();
    const clock = { now: T0 };
    const rooms = [room('/frinus', 0)];
    const live = agent('vivo', '/frinus');
    const closed = agent('fechado', '/frinus');
    const sub = agent('fechado:sub', '/frinus', { kind: 'sub', parentId: 'fechado', name: 'Especialista' });
    sim.applySnapshot(snap(rooms, [live, closed, sub], clock.now, 1), clock.now);
    run(sim, scene, clock, 2);
    expect([...sim.chars.keys()].sort()).toEqual(['fechado', 'fechado:sub', 'vivo']);

    // terminal fechado: a sessão e o subagente somem do snapshot
    sim.applySnapshot(snap(rooms, [live], clock.now, 2), clock.now);
    run(sim, scene, clock, 6);
    expect([...sim.chars.keys()]).toEqual(['vivo']);
  });
});

// ---------------------------------------------------------------- layout sem colisão

const R_SOMA = 46;
const R_NEURON = 22;
/** Raio de colisão usado no teste: o do corpo com a "respiração" do desenho (~10%). */
const rad = (ch: { info: { kind: string } }): number => (ch.info.kind === 'sub' ? R_NEURON : R_SOMA) * 1.1;

function build(rooms: RoomInfo[], agents: AgentInfo[]): { sim: Sim; scene: NeuralScene; clock: { now: number } } {
  const sim = new Sim(art, () => ({ ...DEFAULT_WORLD_OPTIONS, liveliness: 'calm' }));
  const scene = new NeuralScene();
  const clock = { now: T0 };
  sim.applySnapshot(snap(rooms, agents, clock.now, 1), clock.now);
  run(sim, scene, clock, 4);
  return { sim, scene, clock };
}

function shown(sim: Sim) {
  return [...sim.chars.values()].filter((c) => c.visible && !c.gone);
}

function minGap(list: { x: number; y: number; info: { kind: string } }[]): number {
  let m = Infinity;
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) m = Math.min(m, Math.hypot(list[i].x - list[j].x, list[i].y - list[j].y) - rad(list[i]) - rad(list[j]));
  return m;
}

function subsFor(parent: string, n: number): AgentInfo[] {
  return Array.from({ length: n }, (_, i) => agent(`${parent}:s${i}`, '/frinus', { kind: 'sub', parentId: parent, name: `Esp ${i}` }));
}

describe('cena neural: layout sem colisão', () => {
  for (const count of [2, 3, 4, 5, 6]) {
    it(`${count} sessões na mesma sala: somas separadas por >= 2*raio + folga`, () => {
      const mains = Array.from({ length: count }, (_, i) => agent(`m${i}`, '/frinus', { startedAt: T0 + i }));
      const { sim } = build([room('/frinus', 0)], mains);
      const somas = shown(sim).filter((c) => c.info.kind === 'main');
      expect(somas).toHaveLength(count);
      for (let i = 0; i < somas.length; i++)
        for (let j = i + 1; j < somas.length; j++) expect(Math.hypot(somas[i].x - somas[j].x, somas[i].y - somas[j].y)).toBeGreaterThanOrEqual(2 * R_SOMA + 28 - 0.5);
    });
  }

  it('3 sessões x 5 subagentes: nenhum corpo toca outro (somas e neurônios)', () => {
    const mains = ['a', 'b', 'c'].map((id, i) => agent(id, '/frinus', { startedAt: T0 + i }));
    const subs = mains.flatMap((m) => subsFor(m.id, 5));
    const { sim } = build([room('/frinus', 0)], [...mains, ...subs]);
    expect(shown(sim)).toHaveLength(18);
    expect(minGap(shown(sim))).toBeGreaterThan(0);
  });

  it('várias salas, cada uma com leques: sem sobreposição entre salas distintas', () => {
    const rooms = [room('/a', 0), room('/b', 1), room('/c', 2), room('/d', 3)];
    const agents: AgentInfo[] = [];
    rooms.forEach((r, ri) => {
      for (let m = 0; m < 2; m++) {
        const id = `r${ri}m${m}`;
        agents.push(agent(id, r.id, { startedAt: T0 + m }));
        for (let s = 0; s < 4; s++) agents.push(agent(`${id}:s${s}`, r.id, { kind: 'sub', parentId: id }));
      }
    });
    const { sim } = build(rooms, agents);
    expect(minGap(shown(sim))).toBeGreaterThan(0);
  });

  it('estabilidade: posições de quem já estava não saltam entre quadros quando um subagente entra (o novo nasce da sessão-pai e desliza)', () => {
    const mains = ['a', 'b', 'c'].map((id, i) => agent(id, '/frinus', { startedAt: T0 + i }));
    const subs = mains.flatMap((m) => subsFor(m.id, 4));
    const { sim, scene, clock } = build([room('/frinus', 0)], [...mains, ...subs]);
    let last = new Map(shown(sim).map((c) => [c.id, { x: c.x, y: c.y }]));
    let worst = 0;
    const extra = agent('a:novo', '/frinus', { kind: 'sub', parentId: 'a', startedAt: T0 + 99 });
    sim.applySnapshot(snap([room('/frinus', 0)], [...mains, ...subs, extra], clock.now, 2), clock.now);
    for (let i = 0; i < 90; i++) {
      clock.now += 1000 / 30;
      sim.update(1 / 30, clock.now);
      scene.layout(sim, clock.now);
      for (const c of shown(sim)) {
        const p = last.get(c.id);
        if (p && c.id !== 'a:novo') worst = Math.max(worst, Math.hypot(c.x - p.x, c.y - p.y));
      }
      last = new Map(shown(sim).map((c) => [c.id, { x: c.x, y: c.y }]));
    }
    expect(worst).toBeLessThan(14);
  });

  it('mais de 6 subagentes ativos: mostra 6 e esconde o resto (selo +N)', () => {
    const m = agent('a', '/frinus');
    const { sim } = build([room('/frinus', 0)], [m, ...subsFor('a', 9)]);
    expect(shown(sim).filter((c) => c.info.kind === 'sub')).toHaveLength(6);
  });

  it('subagente concluído sai do leque (some depois de esmaecer)', () => {
    const m = agent('a', '/frinus');
    const subs = subsFor('a', 3);
    const { sim, scene, clock } = build([room('/frinus', 0)], [m, ...subs]);
    expect(shown(sim).filter((c) => c.info.kind === 'sub')).toHaveLength(3);
    const done = subs.map((s, i) => (i === 0 ? { ...s, status: 'done' as const } : s));
    sim.applySnapshot(snap([room('/frinus', 0)], [m, ...done], clock.now, 2), clock.now);
    run(sim, scene, clock, 4);
    expect(shown(sim).filter((c) => c.info.kind === 'sub')).toHaveLength(2);
  });
});

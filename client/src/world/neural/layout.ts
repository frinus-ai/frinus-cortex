// Layout "cérebro" (cena Frinus): posições dos núcleos (projetos), somas (sessões),
// neurônios (subagentes) e do hipocampo. Reaproveita a geometria do prédio como
// esqueleto da constelação — o centro de cada sala vira o núcleo de um cluster, e a
// faixa do corredor (centro vertical) abriga o hipocampo. Assim o picking de sala
// (world/index.ts usa room.layout.rect) continua coincidindo com o que é desenhado.
import { COL_W, CORRIDOR_Y, SOUTH_Y, TILE } from '../constants';
import type { Sim } from '../sim/sim';

/** Posição orbital do i-ésimo de n corpos ao redor de (cx, cy). Elipse achatada em y. */
export function orbit(cx: number, cy: number, i: number, n: number, radius: number, phase: number): { x: number; y: number } {
  if (n <= 1) return { x: cx, y: cy - radius * 0.25 };
  const a = phase + (i / n) * Math.PI * 2;
  return { x: cx + Math.cos(a) * radius, y: cy + Math.sin(a) * radius * 0.62 };
}

/** Hipocampo: núcleo de memória no centro do córtex (faixa do corredor). */
export function hippocampus(sim: Sim): { x: number; y: number } {
  const w = Math.max(1, sim.building.cols) * COL_W * TILE;
  return { x: w / 2, y: ((CORRIDOR_Y + SOUTH_Y) / 2) * TILE };
}

/** Centro do cluster de um projeto: centro do retângulo da sala (coords de mundo). */
export function clusterCenter(rect: { x: number; y: number; w: number; h: number }): { x: number; y: number } {
  return { x: (rect.x + rect.w / 2) * TILE, y: (rect.y + rect.h / 2) * TILE };
}

// ---------------------------------------------------------------------------
// Layout sem colisão (cena Cérebro): funções puras e determinísticas.
// ---------------------------------------------------------------------------

export interface Pt {
  x: number;
  y: number;
}

/** Distribui n somas de uma mesma sala numa grade centrada em (0,0), com espaçamento mínimo centro a centro. */
export function gridOffsets(n: number, spacing: number): Pt[] {
  if (n <= 0) return [];
  if (n === 1) return [{ x: 0, y: 0 }];
  const cols = n <= 3 ? n : n === 4 ? 2 : 3;
  const rows = Math.ceil(n / cols);
  const out: Pt[] = [];
  for (let k = 0; k < n; k++) {
    const row = Math.floor(k / cols);
    const inRow = row === rows - 1 ? n - row * cols : cols; // última linha centralizada
    const col = k - row * cols;
    out.push({ x: (col - (inRow - 1) / 2) * spacing, y: (row - (rows - 1) / 2) * spacing });
  }
  return out;
}

export interface FanOpts {
  /** raio do anel 0 (distância do centro da soma). */
  r0: number;
  /** acréscimo de raio por anel. */
  ringStep: number;
  /** meio-ângulo do leque (rad). */
  half: number;
  /** distância mínima centro a centro entre vizinhos do mesmo anel. */
  gap: number;
}

/** Posições (relativas à soma) de `count` corpos num leque que aponta para o ângulo `dir`, em anéis crescentes. */
export function fanSlots(count: number, dir: number, o: FanOpts): Pt[] {
  const out: Pt[] = [];
  let ring = 0;
  while (out.length < count) {
    const R = o.r0 + ring * o.ringStep;
    const cap = Math.max(1, Math.floor((2 * o.half * R) / o.gap) + 1);
    const c = Math.min(cap, count - out.length);
    const step = cap > 1 ? (2 * o.half) / (cap - 1) : 0;
    for (let i = 0; i < c; i++) {
      const a = dir + (i - (c - 1) / 2) * step;
      out.push({ x: Math.cos(a) * R, y: Math.sin(a) * R });
    }
    ring++;
  }
  return out;
}

export interface Body {
  x: number;
  y: number;
  r: number;
  /** 0 = parado; maior = mais "leve" (cede mais). */
  w: number;
}

/**
 * Relaxamento por repulsão de círculos (determinístico, O(n²·iter)). Muta x/y de `bodies`.
 * `gap` é a folga extra exigida entre as bordas.
 */
export function relaxCircles(bodies: Body[], iters: number, gap: number): void {
  const n = bodies.length;
  for (let it = 0; it < iters; it++) {
    let moved = false;
    for (let i = 0; i < n; i++) {
      const a = bodies[i];
      for (let j = i + 1; j < n; j++) {
        const b = bodies[j];
        const wsum = a.w + b.w;
        if (wsum <= 0) continue;
        const min = a.r + b.r + gap;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= min * min) continue;
        let d = Math.sqrt(d2);
        if (d < 1e-6) {
          // coincidentes: direção determinística pelo índice
          const t = (i * 2.399963 + j) % (Math.PI * 2);
          dx = Math.cos(t);
          dy = Math.sin(t);
          d = 1;
        }
        const push = (min - d) / d;
        a.x -= dx * push * (a.w / wsum);
        a.y -= dy * push * (a.w / wsum);
        b.x += dx * push * (b.w / wsum);
        b.y += dy * push * (b.w / wsum);
        moved = true;
      }
    }
    if (!moved) break;
  }
}

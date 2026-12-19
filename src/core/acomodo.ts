import type { Esquema, Tabla } from './modelo';

export const ANCHO = 260;
export const CABEZA = 40;
export const FILA = 26;
export const alto = (t: Tabla) => CABEZA + Math.max(1, t.columnas.length) * FILA + 10;

/**
 * Acomoda las tablas en columnas por dependencia: a la izquierda las que no apuntan a nadie, y cada
 * tabla una columna a la derecha de la más lejana a la que apunta. Los ciclos se cortan.
 */
export function acomodar(e: Esquema): Esquema {
  const capa = new Map<string, number>();
  const visitando = new Set<string>();
  const nivel = (id: string): number => {
    if (capa.has(id)) return capa.get(id)!;
    if (visitando.has(id)) return 0;
    visitando.add(id);
    let n = 0;
    for (const r of e.relaciones) if (r.desde === id && r.hacia !== id) n = Math.max(n, nivel(r.hacia) + 1);
    visitando.delete(id);
    capa.set(id, n);
    return n;
  };
  for (const t of e.tablas) nivel(t.id);
  const columnas: Tabla[][] = [];
  for (const t of e.tablas) (columnas[capa.get(t.id)!] ??= []).push(t);
  // Muchas tablas en una capa: se reparten en varias columnas para que el diagrama no quede muy alto
  const alturaMax = Math.max(900, Math.sqrt(e.tablas.reduce((s, t) => s + alto(t) + 40, 0) * 900));
  const pos = new Map<string, { x: number; y: number }>();
  let x = 40;
  for (const col of columnas.filter(Boolean)) {
    let y = 40;
    for (const t of col) {
      if (y > 40 && y + alto(t) > alturaMax) {
        x += ANCHO + 60;
        y = 40;
      }
      pos.set(t.id, { x, y });
      y += alto(t) + 40;
    }
    x += ANCHO + 90;
  }
  return { ...e, tablas: e.tablas.map((t) => ({ ...t, ...pos.get(t.id)! })) };
}

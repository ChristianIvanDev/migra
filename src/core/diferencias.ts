import { tipoCorto, type Columna, type Dialecto, type Esquema, type Indice, type Relacion, type Tabla } from './modelo';
import { defectoSql } from './sql';

/**
 * Compara dos esquemas por nombre (sin distinguir mayúsculas, igual que el lector). Un nombre que
 * cambió parece una tabla o columna que se borra y otra que se crea: para no perder datos, quien usa
 * la herramienta confirma los cambios de nombre (`Renombres`) y aquí se respetan.
 */

const k = (s: string) => s.toLowerCase();

export interface Renombres {
  /** nombre nuevo (minúsculas) → nombre anterior */
  tablas: Record<string, string>;
  /** «tabla nueva.columna nueva» (minúsculas) → nombre anterior de la columna */
  columnas: Record<string, string>;
}
export const sinRenombres = (): Renombres => ({ tablas: {}, columnas: {} });

export type Atributo = 'tipo' | 'nulo' | 'defecto' | 'unico' | 'autoinc';
export const NOMBRE_ATRIBUTO: Record<Atributo, string> = { tipo: 'tipo', nulo: 'nulos', defecto: 'valor por omisión', unico: 'único', autoinc: 'autoincremental' };

export interface CambioColumna {
  antes: Columna;
  despues: Columna;
  renombrada: boolean;
  cambios: Atributo[];
}

export interface CambioTabla {
  antes: Tabla;
  despues: Tabla;
  renombrada: boolean;
  nuevas: Columna[];
  quitadas: Columna[];
  cambiadas: CambioColumna[];
  /** Nombres de columna (los nuevos) de la llave primaria, si cambió. */
  pk?: { antes: string[]; despues: string[] };
}

export interface RelacionNombrada {
  r: Relacion;
  /** Tabla de origen, con su nombre en el esquema al que pertenece la relación. */
  tabla: Tabla;
}

export interface IndiceNombrado {
  i: Indice;
  tabla: Tabla;
}

export interface Diferencias {
  nuevas: Tabla[];
  quitadas: Tabla[];
  cambiadas: CambioTabla[];
  relacionesNuevas: RelacionNombrada[];
  relacionesQuitadas: RelacionNombrada[];
  indicesNuevos: IndiceNombrado[];
  indicesQuitados: IndiceNombrado[];
}

export interface Sugerencia {
  tipo: 'tabla' | 'columna';
  /** Para columnas, la tabla (nombre nuevo). */
  tabla?: string;
  antes: string;
  despues: string;
}

const iguales = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => k(x) === k(b[i]));

function atributos(a: Columna, b: Columna, d: Dialecto): Atributo[] {
  const r: Atributo[] = [];
  if (tipoCorto(a) !== tipoCorto(b)) r.push('tipo');
  if (!a.pk && !b.pk && a.nulo !== b.nulo) r.push('nulo');
  if ((defectoSql(a, d) ?? '') !== (defectoSql(b, d) ?? '')) r.push('defecto');
  if (a.unico !== b.unico && !a.pk && !b.pk) r.push('unico');
  if (a.autoinc !== b.autoinc) r.push('autoinc');
  return r;
}

export function comparar(A: Esquema, B: Esquema, d: Dialecto, ren: Renombres = sinRenombres()): Diferencias {
  const porNombreA = new Map(A.tablas.map((t) => [k(t.nombre), t]));
  const usadasA = new Set<string>();
  const nuevas: Tabla[] = [];
  const cambiadas: CambioTabla[] = [];
  /** Nombre nuevo de cada tabla anterior y de cada columna anterior (por id de A). */
  const tablaAB = new Map<string, string>();
  const columnaAB = new Map<string, string>();

  for (const tb of B.tablas) {
    const anterior = ren.tablas[k(tb.nombre)] ?? tb.nombre;
    const ta = porNombreA.get(k(anterior));
    if (!ta || usadasA.has(ta.id)) {
      nuevas.push(tb);
      continue;
    }
    usadasA.add(ta.id);
    tablaAB.set(ta.id, tb.nombre);

    const colsA = new Map(ta.columnas.map((c) => [k(c.nombre), c]));
    const usadas = new Set<string>();
    const ct: CambioTabla = { antes: ta, despues: tb, renombrada: k(ta.nombre) !== k(tb.nombre), nuevas: [], quitadas: [], cambiadas: [] };
    for (const cb of tb.columnas) {
      const previa = ren.columnas[`${k(tb.nombre)}.${k(cb.nombre)}`] ?? cb.nombre;
      const ca = colsA.get(k(previa));
      if (!ca || usadas.has(ca.id)) {
        ct.nuevas.push(cb);
        continue;
      }
      usadas.add(ca.id);
      columnaAB.set(ca.id, cb.nombre);
      const cambios = atributos(ca, cb, d);
      const renombrada = k(ca.nombre) !== k(cb.nombre);
      if (cambios.length || renombrada) ct.cambiadas.push({ antes: ca, despues: cb, renombrada, cambios });
    }
    ct.quitadas = ta.columnas.filter((c) => !usadas.has(c.id));
    const pkA = ta.columnas.filter((c) => c.pk).map((c) => columnaAB.get(c.id) ?? `#${c.nombre}`);
    const pkB = tb.columnas.filter((c) => c.pk).map((c) => c.nombre);
    if (!iguales(pkA, pkB)) ct.pk = { antes: ta.columnas.filter((c) => c.pk).map((c) => c.nombre), despues: pkB };
    if (ct.renombrada || ct.nuevas.length || ct.quitadas.length || ct.cambiadas.length || ct.pk) cambiadas.push(ct);
  }
  const quitadas = A.tablas.filter((t) => !usadasA.has(t.id));

  // Relaciones e índices: se comparan con los nombres nuevos.
  const nombreTablaA = (id: string) => tablaAB.get(id) ?? `#${A.tablas.find((t) => t.id === id)?.nombre ?? '?'}`;
  const nombreColA = (t: Tabla | undefined, id: string) => columnaAB.get(id) ?? `#${t?.columnas.find((c) => c.id === id)?.nombre ?? '?'}`;
  const tablaDe = (e: Esquema, id: string) => e.tablas.find((t) => t.id === id);
  const claveRel = (desde: string, cols: string[], hacia: string, refs: string[], r: Relacion) =>
    k([desde, cols.join(','), hacia, refs.join(','), r.alBorrar, r.alActualizar].join('|'));

  const relA = A.relaciones.map((r) => {
    const td = tablaDe(A, r.desde);
    const th = tablaDe(A, r.hacia);
    return { r, tabla: td!, clave: claveRel(nombreTablaA(r.desde), r.columnas.map((c) => nombreColA(td, c)), nombreTablaA(r.hacia), r.referidas.map((c) => nombreColA(th, c)), r) };
  }).filter((x) => x.tabla);
  const relB = B.relaciones.map((r) => {
    const td = tablaDe(B, r.desde);
    const th = tablaDe(B, r.hacia);
    const col = (t: Tabla | undefined, id: string) => t?.columnas.find((c) => c.id === id)?.nombre ?? '?';
    return { r, tabla: td!, clave: claveRel(td?.nombre ?? '?', r.columnas.map((c) => col(td, c)), th?.nombre ?? '?', r.referidas.map((c) => col(th, c)), r) };
  }).filter((x) => x.tabla);
  const enB = new Set(relB.map((x) => x.clave));
  const enA = new Set(relA.map((x) => x.clave));

  const claveIdx = (tabla: string, cols: string[], unico: boolean) => k(`${tabla}|${cols.join(',')}|${unico}`);
  const idxA = A.indices.map((i) => {
    const t = tablaDe(A, i.tabla);
    return { i, tabla: t!, clave: claveIdx(nombreTablaA(i.tabla), i.columnas.map((c) => nombreColA(t, c)), i.unico) };
  }).filter((x) => x.tabla);
  const idxB = B.indices.map((i) => {
    const t = tablaDe(B, i.tabla);
    return { i, tabla: t!, clave: claveIdx(t?.nombre ?? '?', i.columnas.map((c) => t?.columnas.find((x) => x.id === c)?.nombre ?? '?'), i.unico) };
  }).filter((x) => x.tabla);
  const idxEnB = new Set(idxB.map((x) => x.clave));
  const idxEnA = new Set(idxA.map((x) => x.clave));

  return {
    nuevas,
    quitadas,
    cambiadas,
    relacionesNuevas: relB.filter((x) => !enA.has(x.clave)).map(({ r, tabla }) => ({ r, tabla })),
    relacionesQuitadas: relA.filter((x) => !enB.has(x.clave)).map(({ r, tabla }) => ({ r, tabla })),
    indicesNuevos: idxB.filter((x) => !idxEnA.has(x.clave)).map(({ i, tabla }) => ({ i, tabla })),
    indicesQuitados: idxA.filter((x) => !idxEnB.has(x.clave)).map(({ i, tabla }) => ({ i, tabla })),
  };
}

export const sinCambios = (d: Diferencias) =>
  !d.nuevas.length && !d.quitadas.length && !d.cambiadas.length && !d.relacionesNuevas.length && !d.relacionesQuitadas.length && !d.indicesNuevos.length && !d.indicesQuitados.length;

/**
 * Posibles cambios de nombre: una tabla que se va y otra que llega con las mismas columnas, o una
 * columna que se va y otra que llega con el mismo tipo en la misma tabla.
 */
export function sugerencias(dif: Diferencias): Sugerencia[] {
  const s: Sugerencia[] = [];
  const firma = (t: Tabla) => t.columnas.map((c) => k(c.nombre)).sort().join(',');
  const libres = [...dif.nuevas];
  for (const q of dif.quitadas) {
    const i = libres.findIndex((n) => firma(n) === firma(q) && q.columnas.length > 0);
    if (i >= 0) {
      s.push({ tipo: 'tabla', antes: q.nombre, despues: libres[i].nombre });
      libres.splice(i, 1);
    }
  }
  for (const ct of dif.cambiadas) {
    const nuevas = [...ct.nuevas];
    for (const q of ct.quitadas) {
      const i = nuevas.findIndex((n) => tipoCorto(n) === tipoCorto(q));
      if (i >= 0) {
        s.push({ tipo: 'columna', tabla: ct.despues.nombre, antes: q.nombre, despues: nuevas[i].nombre });
        nuevas.splice(i, 1);
      }
    }
  }
  return s;
}

export function aplicar(ren: Renombres, s: Sugerencia): Renombres {
  if (s.tipo === 'tabla') return { ...ren, tablas: { ...ren.tablas, [k(s.despues)]: s.antes } };
  return { ...ren, columnas: { ...ren.columnas, [`${k(s.tabla!)}.${k(s.despues)}`]: s.antes } };
}

/** Los mismos cambios de nombre vistos al revés, para la migración de vuelta. */
export function invertir(ren: Renombres, A: Esquema, B: Esquema): Renombres {
  const tablas: Record<string, string> = {};
  for (const [nuevo, anterior] of Object.entries(ren.tablas)) {
    const tb = B.tablas.find((t) => k(t.nombre) === nuevo);
    if (tb) tablas[k(anterior)] = tb.nombre;
  }
  const columnas: Record<string, string> = {};
  for (const [clave, anterior] of Object.entries(ren.columnas)) {
    const [tablaNueva, colNueva] = clave.split('.');
    const tb = B.tablas.find((t) => k(t.nombre) === tablaNueva);
    const cb = tb?.columnas.find((c) => k(c.nombre) === colNueva);
    if (!tb || !cb) continue;
    const tablaAnterior = ren.tablas[tablaNueva] ?? tb.nombre;
    if (!A.tablas.some((t) => k(t.nombre) === k(tablaAnterior))) continue;
    columnas[`${k(tablaAnterior)}.${k(anterior)}`] = cb.nombre;
  }
  return { tablas, columnas };
}

import type { CambioTabla, Diferencias } from './diferencias';
import { DIALECTOS, type Columna, type Dialecto, type Esquema, type Indice, type Tabla } from './modelo';
import { crearTabla, defectoSql, definicion, lista, llaveForanea, nombreRelacion, nombreSql, ordenar, tipoSql } from './sql';

/**
 * Escribe el SQL para pasar del esquema A al B en un motor. Cada paso lleva su nivel de riesgo:
 * - seguro: no toca datos ni puede fallar por los datos que haya;
 * - cuidado: puede fallar con ciertos datos (nulos, duplicados, huérfanos) o bloquear la tabla;
 * - destructivo: borra datos (tablas, columnas o lo que no quepa en el tipo nuevo).
 */

export type Nivel = 'seguro' | 'cuidado' | 'destructivo';

export interface Paso {
  nivel: Nivel;
  tabla: string;
  /** Qué hace, en una línea. */
  titulo: string;
  sentencias: string[];
  /** Por qué no es seguro y qué hacer antes. */
  motivo?: string;
}

export interface Opciones {
  /** Las sentencias destructivas van comentadas, para que nadie las corra sin leerlas. */
  comentarDestructivos: boolean;
}

export interface Migracion {
  pasos: Paso[];
  sql: string;
  cuenta: Record<Nivel, number>;
}

const ENTEROS: Record<string, number> = { entero_chico: 1, entero: 2, entero_grande: 3 };
const DIGITOS: Record<string, number> = { entero_chico: 5, entero: 10, entero_grande: 19 };

/** ¿El tipo nuevo guarda todo lo que guardaba el anterior? */
export function ensancha(a: Columna, b: Columna): boolean {
  if (a.tipo === b.tipo) {
    if (a.tipo === 'varchar' || a.tipo === 'char') return (b.largo ?? 255) >= (a.largo ?? 255);
    if (a.tipo === 'decimal') return (b.precision ?? 12) - (b.escala ?? 2) >= (a.precision ?? 12) - (a.escala ?? 2) && (b.escala ?? 2) >= (a.escala ?? 2);
    return true;
  }
  if (ENTEROS[a.tipo] && ENTEROS[b.tipo]) return ENTEROS[b.tipo] >= ENTEROS[a.tipo];
  if (ENTEROS[a.tipo] && b.tipo === 'decimal') return (b.precision ?? 12) - (b.escala ?? 2) >= DIGITOS[a.tipo];
  if (ENTEROS[a.tipo] && b.tipo === 'real') return a.tipo !== 'entero_grande';
  if (b.tipo === 'texto') return a.tipo !== 'binario' && a.tipo !== 'json';
  if (a.tipo === 'char' && b.tipo === 'varchar') return (b.largo ?? 255) >= (a.largo ?? 255);
  if (a.tipo === 'fecha' && (b.tipo === 'fecha_hora' || b.tipo === 'marca_tiempo')) return true;
  if (a.tipo === 'fecha_hora' && b.tipo === 'marca_tiempo') return true;
  return false;
}

const sinLlave = (c: Columna): Columna => ({ ...c, pk: false, unico: false });

export function migrar(A: Esquema, B: Esquema, dif: Diferencias, d: Dialecto, op: Opciones = { comentarDestructivos: true }): Migracion {
  const n = (x: string) => nombreSql(x, d);
  const pasos: Paso[] = [];
  const quitadas = new Set(dif.quitadas.map((t) => t.id));
  const nombreIndice = (i: Indice, t: Tabla) => i.nombre || `idx_${t.nombre}_${i.columnas.map((c) => t.columnas.find((x) => x.id === c)?.nombre ?? '').join('_')}`.slice(0, 63);
  const columnasIdx = (i: Indice, t: Tabla) => lista(i.columnas, t, d);

  // En SQLite casi cualquier cambio de una tabla existente obliga a reconstruirla.
  const reconstruir = new Set<string>();
  if (d === 'sqlite') {
    for (const ct of dif.cambiadas) {
      const usada = (c: Columna) =>
        c.pk || c.unico ||
        ct.antes.columnas.length === 1 ||
        A.indices.some((i) => i.tabla === ct.antes.id && i.columnas.includes(c.id)) ||
        A.relaciones.some((r) => (r.desde === ct.antes.id && r.columnas.includes(c.id)) || (r.hacia === ct.antes.id && r.referidas.includes(c.id)));
      // ADD COLUMN no acepta llave, único, CURRENT_* ni expresiones, y un NOT NULL necesita valor.
      const agregable = (c: Columna) => {
        const def = defectoSql(c, d);
        return !c.pk && !c.unico && (def === undefined || !/^(CURRENT_|\()/i.test(def)) && (c.nulo || def !== undefined);
      };
      const fks = dif.relacionesNuevas.some((x) => x.tabla.id === ct.despues.id) || dif.relacionesQuitadas.some((x) => x.tabla.id === ct.antes.id);
      if (ct.pk || fks || ct.cambiadas.some((c) => c.cambios.length) || ct.quitadas.some(usada) || ct.nuevas.some((c) => !agregable(c))) reconstruir.add(ct.despues.id);
    }
  }

  // 1. Relaciones que se van (antes de tocar las tablas a las que apuntan).
  for (const { r, tabla } of dif.relacionesQuitadas) {
    if (quitadas.has(tabla.id)) continue;
    if (d === 'sqlite') continue; // va dentro de la reconstrucción
    // Sin nombre en el SQL, cada motor pone el suyo: PostgreSQL tabla_columna_fkey y MySQL tabla_ibfk_N.
    const cols = r.columnas.map((c) => tabla.columnas.find((x) => x.id === c)?.nombre ?? '').join('_');
    const nombre = r.nombre || (d === 'mysql' ? `${tabla.nombre}_ibfk_1` : `${tabla.nombre}_${cols}_fkey`.slice(0, 63));
    pasos.push({
      nivel: 'seguro',
      tabla: tabla.nombre,
      titulo: `Quitar la relación ${nombre}`,
      sentencias: [d === 'mysql' ? `ALTER TABLE ${n(tabla.nombre)} DROP FOREIGN KEY ${n(nombre)};` : `ALTER TABLE ${n(tabla.nombre)} DROP CONSTRAINT ${n(nombre)};`],
      motivo: r.nombre
        ? undefined
        : d === 'mysql'
          ? 'La relación no tenía nombre en el SQL: MySQL las numera (tabla_ibfk_1, _2…). Confirma el nombre con SHOW CREATE TABLE.'
          : 'La relación no tenía nombre en el SQL; se usa el que PostgreSQL pone por omisión (tabla_columna_fkey). Confírmalo con \\d tabla.',
    });
  }

  // 2. Índices que se van.
  for (const { i, tabla } of dif.indicesQuitados) {
    if (quitadas.has(tabla.id)) continue;
    const cambio = dif.cambiadas.find((c) => c.antes.id === tabla.id);
    if (cambio && reconstruir.has(cambio.despues.id)) continue;
    const nombre = nombreIndice(i, tabla);
    pasos.push({
      nivel: 'seguro',
      tabla: tabla.nombre,
      titulo: `Quitar el índice ${nombre}`,
      sentencias: [d === 'mysql' ? `DROP INDEX ${n(nombre)} ON ${n(tabla.nombre)};` : `DROP INDEX ${n(nombre)};`],
      motivo: i.nombre ? undefined : 'El índice no tenía nombre en el SQL; se usa el que se deduce.',
    });
  }

  // 3. Tablas con nombre nuevo.
  for (const ct of dif.cambiadas.filter((c) => c.renombrada)) {
    pasos.push({
      nivel: 'seguro',
      tabla: ct.despues.nombre,
      titulo: `Cambiar el nombre de ${ct.antes.nombre} a ${ct.despues.nombre}`,
      sentencias: [d === 'mysql' ? `RENAME TABLE ${n(ct.antes.nombre)} TO ${n(ct.despues.nombre)};` : `ALTER TABLE ${n(ct.antes.nombre)} RENAME TO ${n(ct.despues.nombre)};`],
    });
  }

  // 4. Tablas nuevas, en orden de dependencia.
  const nuevasIds = new Set(dif.nuevas.map((t) => t.id));
  const orden = ordenar(B).orden.filter((t) => nuevasIds.has(t.id));
  for (const t of orden) {
    const rels = d === 'sqlite' ? B.relaciones.filter((r) => r.desde === t.id) : [];
    pasos.push({ nivel: 'seguro', tabla: t.nombre, titulo: `Crear la tabla ${t.nombre}`, sentencias: [crearTabla(B, t, d, rels)] });
  }

  // 5. Columnas de las tablas que cambian.
  const indicesHechos = new Set<string>();
  for (const ct of dif.cambiadas) {
    if (reconstruir.has(ct.despues.id)) {
      // Con lo destructivo comentado, las columnas que se van se conservan en la reconstrucción y su
      // borrado queda aparte: así lo seguro se aplica y lo que borra datos espera revisión.
      const conservar = op.comentarDestructivos && ct.quitadas.length > 0;
      pasos.push(reconstruccion(B, ct, d, dif, conservar));
      if (conservar) {
        for (const c of ct.quitadas) {
          pasos.push({
            nivel: 'destructivo',
            tabla: ct.despues.nombre,
            titulo: `Borrar la columna ${ct.despues.nombre}.${c.nombre}`,
            sentencias: [`ALTER TABLE ${nombreSql(ct.despues.nombre, d)} DROP COLUMN ${nombreSql(c.nombre, d)};`],
            motivo: 'Se pierden los datos de esa columna. La reconstrucción de arriba la conserva; bórrala cuando estés seguro (SQLite 3.35 o más reciente).',
          });
        }
      }
      for (const i of B.indices.filter((x) => x.tabla === ct.despues.id)) indicesHechos.add(i.id);
      continue;
    }
    pasos.push(...columnas(ct, d));
  }

  // 6. Índices nuevos.
  for (const { i, tabla } of dif.indicesNuevos) {
    if (indicesHechos.has(i.id)) continue;
    const nombre = nombreIndice(i, tabla);
    pasos.push({
      nivel: i.unico && !nuevasIds.has(tabla.id) ? 'cuidado' : 'seguro',
      tabla: tabla.nombre,
      titulo: `Crear el índice ${nombre}`,
      sentencias: [`CREATE ${i.unico ? 'UNIQUE ' : ''}INDEX ${n(nombre)} ON ${n(tabla.nombre)} (${columnasIdx(i, tabla)});`],
      motivo: i.unico && !nuevasIds.has(tabla.id) ? 'Falla si ya hay valores repetidos en esas columnas. Búscalos antes con GROUP BY … HAVING COUNT(*) > 1.' : undefined,
    });
  }

  // 7. Relaciones nuevas (en SQLite ya van dentro de CREATE TABLE o de la reconstrucción).
  if (d !== 'sqlite') {
    for (const { r, tabla } of dif.relacionesNuevas) {
      const nueva = nuevasIds.has(tabla.id);
      pasos.push({
        nivel: nueva ? 'seguro' : 'cuidado',
        tabla: tabla.nombre,
        titulo: `Agregar la relación ${nombreRelacion(B, r)}`,
        sentencias: [`ALTER TABLE ${n(tabla.nombre)} ADD ${llaveForanea(B, r, d)};`],
        motivo: nueva ? undefined : 'Falla si hay filas que apuntan a registros que no existen. Revisa los huérfanos antes con un LEFT JOIN.',
      });
    }
  }

  // 8. Tablas que se borran: al final, y primero las que apuntan a otras.
  const subA: Esquema = { tablas: dif.quitadas, relaciones: A.relaciones.filter((r) => quitadas.has(r.desde) && quitadas.has(r.hacia)), indices: [] };
  for (const t of ordenar(subA).orden.reverse()) {
    pasos.push({
      nivel: 'destructivo',
      tabla: t.nombre,
      titulo: `Borrar la tabla ${t.nombre}`,
      sentencias: [`DROP TABLE ${n(t.nombre)};`],
      motivo: 'Se pierden todas sus filas. Si solo cambió de nombre, márcalo como cambio de nombre.',
    });
  }

  const cuenta: Record<Nivel, number> = { seguro: 0, cuidado: 0, destructivo: 0 };
  for (const p of pasos) cuenta[p.nivel]++;
  return { pasos, cuenta, sql: escribir(pasos, d, op, reconstruir.size > 0) };
}

function columnas(ct: CambioTabla, d: Dialecto): Paso[] {
  const n = (x: string) => nombreSql(x, d);
  const t = n(ct.despues.nombre);
  const pasos: Paso[] = [];
  const existentes = ct.antes.columnas.length - ct.quitadas.length > 0;

  for (const c of ct.cambiadas.filter((x) => x.renombrada)) {
    pasos.push({ nivel: 'seguro', tabla: ct.despues.nombre, titulo: `Cambiar el nombre de ${ct.despues.nombre}.${c.antes.nombre} a ${c.despues.nombre}`, sentencias: [`ALTER TABLE ${t} RENAME COLUMN ${n(c.antes.nombre)} TO ${n(c.despues.nombre)};`] });
  }

  for (const c of ct.nuevas) {
    const def = definicion(ct.despues, sinLlave(c), d) + (c.unico && !c.pk ? ' UNIQUE' : '');
    const sinValor = !c.nulo && !c.pk && defectoSql(c, d) === undefined && !c.autoinc;
    pasos.push({
      nivel: sinValor && existentes ? 'cuidado' : c.unico ? 'cuidado' : 'seguro',
      tabla: ct.despues.nombre,
      titulo: `Agregar la columna ${ct.despues.nombre}.${c.nombre}`,
      sentencias: [`ALTER TABLE ${t} ADD COLUMN ${def};`],
      motivo: sinValor
        ? d === 'mysql'
          ? 'Es NOT NULL sin valor por omisión: MySQL llenará las filas que ya existen con 0, texto vacío o la fecha cero. Pon un DEFAULT si eso no te sirve.'
          : 'Es NOT NULL sin valor por omisión: falla si la tabla ya tiene filas. Agrégala con DEFAULT, o primero como nula, llénala y luego ponle NOT NULL.'
        : c.unico ? 'Es única: si le pones un valor por omisión y la tabla ya tiene varias filas, falla por repetidos.' : undefined,
    });
  }

  for (const c of ct.cambiadas.filter((x) => x.cambios.length)) {
    const col = n(c.despues.nombre);
    const donde = `${ct.despues.nombre}.${c.despues.nombre}`;
    const s: string[] = [];
    let nivel: Nivel = 'seguro';
    const motivos: string[] = [];
    if (c.cambios.includes('tipo')) {
      const ancho = ensancha(c.antes, c.despues);
      if (!ancho) {
        nivel = 'destructivo';
        motivos.push(`El tipo cambia de ${tipoSql({ ...c.antes, autoinc: false }, d)} a ${tipoSql({ ...c.despues, autoinc: false }, d)}: los valores que no quepan se pierden o hacen fallar la sentencia. Revisa los datos antes.`);
      }
    }
    if (c.cambios.includes('nulo') && !c.despues.nulo) {
      if (nivel === 'seguro') nivel = 'cuidado';
      motivos.push('Pasa a NOT NULL: falla si hay filas con nulo en esa columna.');
    }
    if (c.cambios.includes('unico') && c.despues.unico) {
      if (nivel === 'seguro') nivel = 'cuidado';
      motivos.push('Pasa a ser única: falla si ya hay valores repetidos.');
    }

    if (d === 'mysql') {
      const resto = c.cambios.filter((x) => x !== 'unico');
      if (resto.length) s.push(`ALTER TABLE ${t} MODIFY COLUMN ${definicion(ct.despues, sinLlave(c.despues), d)};`);
      if (c.cambios.includes('unico')) s.push(c.despues.unico ? `ALTER TABLE ${t} ADD UNIQUE (${col});` : `ALTER TABLE ${t} DROP INDEX ${col};`);
      if (c.cambios.includes('unico') && !c.despues.unico) motivos.push('Se supone que el índice único se llama como la columna, que es lo que MySQL pone por omisión.');
      if (c.cambios.includes('nulo') && !c.despues.nulo && defectoSql(c.despues, d) !== undefined) s.unshift(`UPDATE ${t} SET ${col} = ${defectoSql(c.despues, d)} WHERE ${col} IS NULL;`);
    } else {
      // PostgreSQL
      if (c.cambios.includes('tipo')) {
        const tipo = tipoSql({ ...c.despues, autoinc: false }, d);
        s.push(`ALTER TABLE ${t} ALTER COLUMN ${col} TYPE ${tipo}${ensancha(c.antes, c.despues) ? '' : ` USING ${col}::${tipo}`};`);
      }
      if (c.cambios.includes('defecto') && !c.despues.autoinc) {
        const def = defectoSql(c.despues, d);
        s.push(def === undefined ? `ALTER TABLE ${t} ALTER COLUMN ${col} DROP DEFAULT;` : `ALTER TABLE ${t} ALTER COLUMN ${col} SET DEFAULT ${def};`);
      }
      if (c.cambios.includes('nulo')) {
        if (!c.despues.nulo && defectoSql(c.despues, d) !== undefined) s.push(`UPDATE ${t} SET ${col} = ${defectoSql(c.despues, d)} WHERE ${col} IS NULL;`);
        s.push(`ALTER TABLE ${t} ALTER COLUMN ${col} ${c.despues.nulo ? 'DROP' : 'SET'} NOT NULL;`);
      }
      if (c.cambios.includes('unico')) {
        const nombre = n(`${ct.despues.nombre}_${c.despues.nombre}_key`);
        s.push(c.despues.unico ? `ALTER TABLE ${t} ADD CONSTRAINT ${nombre} UNIQUE (${col});` : `ALTER TABLE ${t} DROP CONSTRAINT ${nombre};`);
        if (!c.despues.unico) motivos.push('Se supone el nombre que PostgreSQL pone por omisión (tabla_columna_key).');
      }
      if (c.cambios.includes('autoinc')) {
        if (c.despues.autoinc) {
          s.push(`ALTER TABLE ${t} ALTER COLUMN ${col} ADD GENERATED BY DEFAULT AS IDENTITY;`);
          motivos.push('Si ya hay filas, ajusta el siguiente valor con ALTER COLUMN … RESTART WITH (el máximo actual + 1).');
        } else {
          s.push(`ALTER TABLE ${t} ALTER COLUMN ${col} DROP DEFAULT;`);
          motivos.push('Si la columna es IDENTITY y no SERIAL, usa ALTER COLUMN … DROP IDENTITY en su lugar.');
        }
        if (nivel === 'seguro') nivel = 'cuidado';
      }
    }
    if (s.length) pasos.push({ nivel, tabla: ct.despues.nombre, titulo: `Cambiar ${donde} (${c.cambios.map((x) => NOMBRES[x]).join(', ')})`, sentencias: s, motivo: motivos.join(' ') || undefined });
  }

  if (ct.pk) {
    const s: string[] = [];
    const cols = ct.pk.despues.map(n).join(', ');
    if (d === 'mysql') {
      const partes = [ct.pk.antes.length ? 'DROP PRIMARY KEY' : '', ct.pk.despues.length ? `ADD PRIMARY KEY (${cols})` : ''].filter(Boolean);
      s.push(`ALTER TABLE ${t} ${partes.join(', ')};`);
    } else {
      if (ct.pk.antes.length) s.push(`ALTER TABLE ${t} DROP CONSTRAINT ${n(`${ct.antes.nombre}_pkey`)};`);
      if (ct.pk.despues.length) s.push(`ALTER TABLE ${t} ADD PRIMARY KEY (${cols});`);
    }
    pasos.push({
      nivel: 'cuidado',
      tabla: ct.despues.nombre,
      titulo: `Cambiar la llave primaria de ${ct.despues.nombre}`,
      sentencias: s,
      motivo: `Falla si la llave nueva tiene valores repetidos o nulos, y las relaciones que apuntan a la llave anterior deben quitarse primero.${d === 'postgres' && ct.pk.antes.length ? ' Se supone el nombre por omisión (tabla_pkey).' : ''}`,
    });
  }

  for (const c of ct.quitadas) {
    pasos.push({
      nivel: 'destructivo',
      tabla: ct.despues.nombre,
      titulo: `Borrar la columna ${ct.despues.nombre}.${c.nombre}`,
      sentencias: [`ALTER TABLE ${t} DROP COLUMN ${n(c.nombre)};`],
      motivo: 'Se pierden los datos de esa columna. Si solo cambió de nombre, márcalo como cambio de nombre.',
    });
  }
  return pasos;
}

const NOMBRES: Record<string, string> = { tipo: 'tipo', nulo: 'nulos', defecto: 'valor por omisión', unico: 'único', autoinc: 'autoincremental' };

/**
 * SQLite no cambia tipos, nulos, valores por omisión ni llaves con ALTER TABLE. El procedimiento
 * que recomienda su documentación: crear la tabla nueva, copiar las filas, borrar la anterior y
 * renombrar la nueva, con las llaves foráneas apagadas.
 */
function reconstruccion(B: Esquema, ct: CambioTabla, d: Dialecto, dif: Diferencias, conservar: boolean): Paso {
  const n = (x: string) => nombreSql(x, d);
  const temporal = `_migra_${ct.despues.nombre}`;
  const rels = B.relaciones.filter((r) => r.desde === ct.despues.id);
  const extra = conservar ? ct.quitadas.map((c) => ({ ...sinLlave(c), nulo: true })) : [];
  const tabla: Tabla = { ...ct.despues, columnas: [...ct.despues.columnas, ...extra] };
  const comunes = [...ct.despues.columnas.filter((c) => !ct.nuevas.includes(c)), ...extra];
  const origen = (c: Columna) => {
    const cambio = ct.cambiadas.find((x) => x.despues === c);
    return cambio ? cambio.antes.nombre : c.nombre;
  };
  const indices = B.indices.filter((i) => i.tabla === ct.despues.id);
  const sentencias = [
    crearTabla(B, tabla, d, rels, temporal),
    `INSERT INTO ${n(temporal)} (${comunes.map((c) => n(c.nombre)).join(', ')})\n  SELECT ${comunes.map((c) => n(origen(c))).join(', ')} FROM ${n(ct.despues.nombre)};`,
    `DROP TABLE ${n(ct.despues.nombre)};`,
    `ALTER TABLE ${n(temporal)} RENAME TO ${n(ct.despues.nombre)};`,
    ...indices.map((i) => `CREATE ${i.unico ? 'UNIQUE ' : ''}INDEX ${n(i.nombre || `idx_${ct.despues.nombre}`)} ON ${n(ct.despues.nombre)} (${lista(i.columnas, ct.despues, d)});`),
  ];
  const estrecha = ct.cambiadas.some((c) => c.cambios.includes('tipo') && !ensancha(c.antes, c.despues));
  // SQLite no impone el largo ni el tipo, así que un tipo más chico no borra datos aquí.
  const destructivo = ct.quitadas.length > 0 && !conservar;
  const que: string[] = [];
  if (ct.quitadas.length) que.push(conservar ? `se conservan por ahora ${ct.quitadas.map((c) => c.nombre).join(', ')}` : `se borran ${ct.quitadas.map((c) => c.nombre).join(', ')}`);
  if (ct.nuevas.length) que.push(`se agregan ${ct.nuevas.map((c) => c.nombre).join(', ')}`);
  if (ct.cambiadas.some((c) => c.cambios.length)) que.push(`cambian ${ct.cambiadas.filter((c) => c.cambios.length).map((c) => c.despues.nombre).join(', ')}`);
  if (ct.pk) que.push('cambia la llave primaria');
  if (dif.relacionesNuevas.some((x) => x.tabla.id === ct.despues.id) || dif.relacionesQuitadas.some((x) => x.tabla.id === ct.antes.id)) que.push('cambian sus relaciones');
  return {
    nivel: destructivo ? 'destructivo' : 'cuidado',
    tabla: ct.despues.nombre,
    titulo: `Reconstruir la tabla ${ct.despues.nombre} (${que.join('; ')})`,
    sentencias,
    motivo: `SQLite no puede hacer estos cambios con ALTER TABLE, así que se crea la tabla de nuevo y se copian las filas. Los disparadores y vistas que la usen hay que volver a crearlos.${estrecha ? ' Hay tipos más chicos: SQLite no los impone, pero tu aplicación podría.' : ''}${!ct.despues.columnas.every((c) => c.nulo || c.pk || defectoSql(c, d) !== undefined || !ct.nuevas.includes(c)) ? ' Una columna nueva NOT NULL sin valor por omisión hará fallar el INSERT si la tabla tiene filas.' : ''}`,
  };
}

function escribir(pasos: Paso[], d: Dialecto, op: Opciones, reconstruye: boolean): string {
  const motor = DIALECTOS.find((x) => x.id === d)!.nombre;
  const partes: string[] = [];
  if (!pasos.length) return `-- Los dos esquemas son iguales para ${motor}: no hay nada que migrar.\n`;
  const cuenta = (nivel: Nivel) => pasos.filter((p) => p.nivel === nivel).length;
  partes.push(`-- Migración para ${motor}: ${pasos.length} ${pasos.length === 1 ? 'paso' : 'pasos'} (${cuenta('seguro')} seguros, ${cuenta('cuidado')} con cuidado, ${cuenta('destructivo')} destructivos).\n-- Pruébala primero en una copia de la base.`);
  if (d === 'mysql') partes.push('-- MySQL confirma cada cambio de estructura en el momento: si una sentencia falla, las anteriores ya quedaron hechas.');
  if (d === 'sqlite' && reconstruye) partes.push('PRAGMA foreign_keys = OFF;');
  if (d !== 'mysql') partes.push('BEGIN;');
  for (const p of pasos) {
    // Un nombre entre comillas puede traer saltos de línea: en un comentario dejarían SQL suelto.
    const linea = (t: string) => t.replace(/[\r\n\u2028\u2029]+/g, ' ');
    const cabeza = [`-- ${linea(p.titulo)}${p.nivel === 'seguro' ? '' : ` [${p.nivel === 'cuidado' ? 'cuidado' : 'destructivo'}]`}`];
    if (p.motivo) cabeza.push(`-- ${linea(p.motivo)}`);
    const comentar = p.nivel === 'destructivo' && op.comentarDestructivos;
    if (comentar) cabeza.push('-- Está comentado para que no se corra sin revisarlo. Quita los «-- » de abajo cuando estés seguro.');
    const cuerpo = p.sentencias.join('\n');
    partes.push([...cabeza, comentar ? cuerpo.split('\n').map((l) => `-- ${l}`).join('\n') : cuerpo].join('\n'));
  }
  if (d === 'sqlite' && reconstruye) partes.push('PRAGMA foreign_key_check;');
  if (d !== 'mysql') partes.push('COMMIT;');
  if (d === 'sqlite' && reconstruye) partes.push('PRAGMA foreign_keys = ON;');
  return partes.join('\n\n') + '\n';
}


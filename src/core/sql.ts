import { buscarColumna, buscarTabla, TIPO, type Columna, type Dialecto, type Esquema, type Relacion, type Tabla } from './modelo';

/**
 * Palabras reservadas comunes a PostgreSQL, MySQL y SQLite (o a dos de ellas). Un nombre que
 * coincide se escribe entre comillas para que la sentencia no falle.
 */
export const RESERVADAS = new Set(
  `ADD ALL ALTER AND ANY AS ASC BETWEEN BOTH BY CASCADE CASE CAST CHECK COLLATE COLUMN CONSTRAINT CREATE CROSS
  CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER DATABASE DEFAULT DELETE DESC DISTINCT DROP ELSE END
  EXCEPT EXISTS FALSE FETCH FOR FOREIGN FROM FULL GRANT GROUP HAVING IF IN INDEX INNER INSERT INTERSECT INTO IS
  JOIN KEY KEYS LEADING LEFT LIKE LIMIT LOCK NATURAL NOT NULL OFFSET ON OR ORDER OUTER PRIMARY RANGE REFERENCES
  RENAME REPLACE RIGHT ROW ROWS SELECT SET TABLE THEN TO TRAILING TRUE UNION UNIQUE UPDATE USER USING VALUES
  WHEN WHERE WINDOW WITH`.split(/\s+/),
);

export const LARGO_MAXIMO: Record<Dialecto, number> = { postgres: 63, mysql: 64, sqlite: 1000 };

/** PostgreSQL convierte a minúsculas los nombres sin comillas; MySQL y SQLite no distinguen. */
export function necesitaComillas(nombre: string, d: Dialecto): boolean {
  const simple = d === 'postgres' ? /^[a-z_][a-z0-9_$]*$/ : /^[A-Za-z_][A-Za-z0-9_]*$/;
  return !simple.test(nombre) || RESERVADAS.has(nombre.toUpperCase());
}

export function nombreSql(nombre: string, d: Dialecto): string {
  if (!necesitaComillas(nombre, d)) return nombre;
  return d === 'mysql' ? `\`${nombre.replace(/`/g, '``')}\`` : `"${nombre.replace(/"/g, '""')}"`;
}

const ENTEROS_SQLITE = new Set(['entero', 'entero_grande', 'entero_chico']);

/** Una sola columna de llave primaria entera: en SQLite es el rowid y puede llevar AUTOINCREMENT. */
export function esRowid(t: Tabla, c: Columna): boolean {
  const pks = t.columnas.filter((x) => x.pk);
  return pks.length === 1 && pks[0] === c && ENTEROS_SQLITE.has(c.tipo);
}

export function tipoSql(c: Columna, d: Dialecto, t?: Tabla): string {
  const largo = c.largo ?? 255;
  const p = c.precision ?? 12;
  const s = c.escala ?? 2;
  if (d === 'postgres') {
    if (c.autoinc && TIPO.get(c.tipo)!.entero) return { entero: 'SERIAL', entero_grande: 'BIGSERIAL', entero_chico: 'SMALLSERIAL' }[c.tipo as 'entero'];
    return {
      entero: 'INTEGER', entero_grande: 'BIGINT', entero_chico: 'SMALLINT', decimal: `NUMERIC(${p}, ${s})`, real: 'DOUBLE PRECISION',
      varchar: `VARCHAR(${largo})`, char: `CHAR(${largo})`, texto: 'TEXT', booleano: 'BOOLEAN', fecha: 'DATE', hora: 'TIME',
      fecha_hora: 'TIMESTAMP', marca_tiempo: 'TIMESTAMPTZ', uuid: 'UUID', json: 'JSONB', binario: 'BYTEA',
    }[c.tipo];
  }
  if (d === 'mysql') {
    return {
      entero: 'INT', entero_grande: 'BIGINT', entero_chico: 'SMALLINT', decimal: `DECIMAL(${p}, ${s})`, real: 'DOUBLE',
      varchar: `VARCHAR(${largo})`, char: `CHAR(${largo})`, texto: 'TEXT', booleano: 'BOOLEAN', fecha: 'DATE', hora: 'TIME',
      fecha_hora: 'DATETIME', marca_tiempo: 'TIMESTAMP', uuid: 'CHAR(36)', json: 'JSON', binario: 'BLOB',
    }[c.tipo];
  }
  // SQLite tiene cinco afinidades; el nombre se conserva legible y la afinidad sale de él.
  if (t && esRowid(t, c)) return 'INTEGER';
  return {
    entero: 'INTEGER', entero_grande: 'BIGINT', entero_chico: 'SMALLINT', decimal: `NUMERIC(${p}, ${s})`, real: 'REAL',
    varchar: `VARCHAR(${largo})`, char: `CHAR(${largo})`, texto: 'TEXT', booleano: 'BOOLEAN', fecha: 'DATE', hora: 'TIME',
    fecha_hora: 'DATETIME', marca_tiempo: 'TIMESTAMP', uuid: 'TEXT', json: 'TEXT', binario: 'BLOB',
  }[c.tipo];
}

/** Traduce los valores por omisión que cambian de un motor a otro. */
export function defectoSql(c: Columna, d: Dialecto): string | undefined {
  const v = c.defecto?.trim();
  if (!v) return undefined;
  const u = v.toUpperCase();
  if (u === 'NOW()' || u === 'CURRENT_TIMESTAMP' || u === 'CURRENT_TIMESTAMP()' || u === 'LOCALTIMESTAMP') return 'CURRENT_TIMESTAMP';
  if (c.tipo === 'booleano' && d === 'sqlite') {
    if (u === 'TRUE') return '1';
    if (u === 'FALSE') return '0';
  }
  if (c.tipo === 'booleano' && (d === 'postgres' || d === 'mysql')) {
    if (u === '1') return 'TRUE';
    if (u === '0') return 'FALSE';
  }
  return v;
}

export const lista = (ids: string[], t: Tabla | undefined, d: Dialecto) => ids.map((id) => nombreSql(buscarColumna(t, id)?.nombre ?? '?', d)).join(', ');

export function nombreRelacion(e: Esquema, r: Relacion): string {
  if (r.nombre) return r.nombre;
  const t = buscarTabla(e, r.desde);
  const cols = r.columnas.map((id) => buscarColumna(t, id)?.nombre ?? '').join('_');
  return `fk_${t?.nombre ?? ''}_${cols}`.slice(0, 63);
}

export function llaveForanea(e: Esquema, r: Relacion, d: Dialecto): string {
  const desde = buscarTabla(e, r.desde);
  const hacia = buscarTabla(e, r.hacia);
  let s = `CONSTRAINT ${nombreSql(nombreRelacion(e, r), d)} FOREIGN KEY (${lista(r.columnas, desde, d)}) REFERENCES ${nombreSql(hacia?.nombre ?? '?', d)} (${lista(r.referidas, hacia, d)})`;
  if (r.alBorrar !== 'NO ACTION') s += ` ON DELETE ${r.alBorrar}`;
  if (r.alActualizar !== 'NO ACTION') s += ` ON UPDATE ${r.alActualizar}`;
  return s;
}

/**
 * Orden de creación: primero las tablas a las que otras apuntan. Las relaciones que forman un ciclo
 * no caben en ningún orden; en PostgreSQL y MySQL se agregan al final con ALTER TABLE. SQLite no
 * revisa la tabla referida al crear, así que ahí todas van dentro de su CREATE TABLE.
 */
export function ordenar(e: Esquema): { orden: Tabla[]; diferidas: Set<string> } {
  const orden: Tabla[] = [];
  const diferidas = new Set<string>();
  const estado = new Map<string, 'visitando' | 'lista'>();
  const visitar = (t: Tabla) => {
    estado.set(t.id, 'visitando');
    for (const r of e.relaciones.filter((x) => x.desde === t.id && x.hacia !== t.id)) {
      const padre = buscarTabla(e, r.hacia);
      if (!padre) continue;
      const s = estado.get(padre.id);
      if (s === 'visitando') diferidas.add(r.id);
      else if (!s) visitar(padre);
    }
    estado.set(t.id, 'lista');
    orden.push(t);
  };
  for (const t of e.tablas) if (!estado.has(t.id)) visitar(t);
  return { orden, diferidas };
}

export function aSql(e: Esquema, d: Dialecto): string {
  const nombre = { postgres: 'PostgreSQL', mysql: 'MySQL', sqlite: 'SQLite' }[d];
  const partes: string[] = [];
  partes.push(`-- ${e.tablas.length} ${e.tablas.length === 1 ? 'tabla' : 'tablas'} para ${nombre}`);
  if (d === 'sqlite') partes.push('-- SQLite solo revisa las llaves foráneas con PRAGMA foreign_keys = ON en cada conexión.\nPRAGMA foreign_keys = ON;');
  const { orden, diferidas } = ordenar(e);

  for (const t of orden) {
    const lineas: string[] = [];
    const pks = t.columnas.filter((c) => c.pk);
    for (const c of t.columnas) {
      let s = `${nombreSql(c.nombre, d)} ${tipoSql(c, d, t)}`;
      const sola = pks.length === 1 && c.pk;
      if (d === 'sqlite' && sola) {
        s += ' PRIMARY KEY';
        if (c.autoinc && esRowid(t, c)) s += ' AUTOINCREMENT';
      } else if (sola) s += ' PRIMARY KEY';
      if (!c.pk && !c.nulo) s += ' NOT NULL';
      if (c.unico && !sola) s += ' UNIQUE';
      if (d === 'mysql' && c.autoinc) s += ' AUTO_INCREMENT';
      const def = defectoSql(c, d);
      if (def !== undefined && !(c.autoinc && d === 'postgres')) s += ` DEFAULT ${def}`;
      lineas.push(s);
    }
    if (pks.length > 1) lineas.push(`PRIMARY KEY (${pks.map((c) => nombreSql(c.nombre, d)).join(', ')})`);
    for (const r of e.relaciones.filter((x) => x.desde === t.id && (d === 'sqlite' || !diferidas.has(x.id)))) lineas.push(llaveForanea(e, r, d));
    const cola = d === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : '';
    partes.push(`CREATE TABLE ${nombreSql(t.nombre, d)} (\n${lineas.map((l) => `  ${l}`).join(',\n')}\n)${cola};`);
  }

  if (d !== 'sqlite') {
    const alter = e.relaciones.filter((r) => diferidas.has(r.id));
    if (alter.length) {
      partes.push(
        '-- Estas relaciones forman un ciclo: se agregan cuando ya existen todas las tablas.\n' +
          alter.map((r) => `ALTER TABLE ${nombreSql(buscarTabla(e, r.desde)?.nombre ?? '?', d)} ADD ${llaveForanea(e, r, d)};`).join('\n'),
      );
    }
  }

  const indices = e.indices.filter((i) => buscarTabla(e, i.tabla) && i.columnas.length);
  if (indices.length) {
    partes.push(
      indices
        .map((i) => {
          const t = buscarTabla(e, i.tabla)!;
          return `CREATE ${i.unico ? 'UNIQUE ' : ''}INDEX ${nombreSql(i.nombre, d)} ON ${nombreSql(t.nombre, d)} (${lista(i.columnas, t, d)});`;
        })
        .join('\n'),
    );
  }
  return partes.join('\n\n') + '\n';
}

/** La definición de una columna, como va dentro de CREATE TABLE o en ADD COLUMN y MODIFY. */
export function definicion(t: Tabla, c: Columna, d: Dialecto): string {
  const pks = t.columnas.filter((x) => x.pk);
  const sola = pks.length === 1 && c.pk;
  let s = `${nombreSql(c.nombre, d)} ${tipoSql(c, d, t)}`;
  if (sola) {
    s += ' PRIMARY KEY';
    if (d === 'sqlite' && c.autoinc && esRowid(t, c)) s += ' AUTOINCREMENT';
  }
  if (!c.pk && !c.nulo) s += ' NOT NULL';
  if (c.unico && !sola) s += ' UNIQUE';
  if (d === 'mysql' && c.autoinc) s += ' AUTO_INCREMENT';
  const def = defectoSql(c, d);
  if (def !== undefined && !(c.autoinc && d === 'postgres')) s += ` DEFAULT ${def}`;
  return s;
}

/** CREATE TABLE de una sola tabla, con las relaciones que se le pidan dentro. */
export function crearTabla(e: Esquema, t: Tabla, d: Dialecto, relaciones: Relacion[], nombre = t.nombre): string {
  const lineas = t.columnas.map((c) => definicion(t, c, d));
  const pks = t.columnas.filter((c) => c.pk);
  if (pks.length > 1) lineas.push(`PRIMARY KEY (${pks.map((c) => nombreSql(c.nombre, d)).join(', ')})`);
  for (const r of relaciones) lineas.push(llaveForanea(e, r, d));
  const cola = d === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : '';
  return `CREATE TABLE ${nombreSql(nombre, d)} (\n${lineas.map((l) => `  ${l}`).join(',\n')}\n)${cola};`;
}

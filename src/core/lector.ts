import { columna, nuevoId, type Accion, type Columna, type Dialecto, type Esquema, type Indice, type Relacion, type Tabla, type TipoBase } from './modelo';
import { acomodar } from './acomodo';

/**
 * Lee CREATE TABLE, CREATE INDEX y ALTER TABLE … ADD de PostgreSQL, MySQL y SQLite, incluidos los
 * respaldos de pg_dump y mysqldump. Lo demás (INSERT, SET, vistas, funciones) se cuenta y se ignora.
 */

export const LIMITE_SQL = 2 * 1024 * 1024;
export const MAX_TABLAS = 300;
export const MAX_COLUMNAS = 300;

type Clase = 'pal' | 'nom' | 'cad' | 'num' | 'sim';
interface Ficha {
  c: Clase;
  v: string;
}

export interface Lectura {
  esquema: Esquema;
  avisos: string[];
  ignoradas: Map<string, number>;
  dialecto?: Dialecto;
}

function fichas(sql: string): { lista: Ficha[]; pistas: Record<Dialecto, number> } {
  const lista: Ficha[] = [];
  const pistas: Record<Dialecto, number> = { postgres: 0, mysql: 0, sqlite: 0 };
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i];
    if (/\s/.test(ch)) {
      i++;
    } else if (ch === '-' && sql[i + 1] === '-') {
      while (i < n && sql[i] !== '\n') i++;
    } else if (ch === '#') {
      pistas.mysql++;
      while (i < n && sql[i] !== '\n') i++;
    } else if (ch === '/' && sql[i + 1] === '*') {
      if (sql[i + 2] === '!') pistas.mysql += 3;
      const fin = sql.indexOf('*/', i + 2);
      i = fin < 0 ? n : fin + 2;
    } else if (ch === "'" || (ch === 'E' && sql[i + 1] === "'")) {
      if (ch === 'E') i++;
      let v = '';
      i++;
      while (i < n) {
        if (sql[i] === '\\' && i + 1 < n) {
          v += sql[i] + sql[i + 1];
          i += 2;
        } else if (sql[i] === "'" && sql[i + 1] === "'") {
          v += "''";
          i += 2;
        } else if (sql[i] === "'") {
          i++;
          break;
        } else v += sql[i++];
      }
      lista.push({ c: 'cad', v });
    } else if (ch === '"' || ch === '`' || (ch === '[' && /^\[[A-Za-z_][^\]\n]*\]/.test(sql.slice(i, i + 130)))) {
      const cierre = ch === '[' ? ']' : ch;
      if (ch === '`') pistas.mysql += 2;
      let v = '';
      i++;
      while (i < n) {
        if (sql[i] === cierre && sql[i + 1] === cierre && cierre !== ']') {
          v += cierre;
          i += 2;
        } else if (sql[i] === cierre) {
          i++;
          break;
        } else v += sql[i++];
      }
      lista.push({ c: 'nom', v });
    } else if (ch === '$') {
      // Cadenas de PostgreSQL entre $$ o $etiqueta$
      const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i, i + 40));
      if (m) {
        pistas.postgres += 2;
        const fin = sql.indexOf(m[0], i + m[0].length);
        lista.push({ c: 'cad', v: sql.slice(i + m[0].length, fin < 0 ? n : fin) });
        i = fin < 0 ? n : fin + m[0].length;
      } else {
        lista.push({ c: 'sim', v: ch });
        i++;
      }
    } else if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(sql[i + 1] ?? ''))) {
      const m = /^[0-9]*\.?[0-9]+(e[+-]?[0-9]+)?/i.exec(sql.slice(i, i + 64))!;
      lista.push({ c: 'num', v: m[0] });
      i += m[0].length;
    } else if (/[A-Za-z_\u00C0-\uFFFF]/.test(ch)) {
      const m = /^[A-Za-z0-9_$\u00C0-\uFFFF]+/.exec(sql.slice(i, i + 256))!;
      lista.push({ c: 'pal', v: m[0] });
      i += m[0].length;
    } else if (ch === ':' && sql[i + 1] === ':') {
      pistas.postgres++;
      lista.push({ c: 'sim', v: '::' });
      i += 2;
    } else {
      lista.push({ c: 'sim', v: ch });
      i++;
    }
  }
  return { lista, pistas };
}

const ACCION: Record<string, Accion> = { CASCADE: 'CASCADE', RESTRICT: 'RESTRICT', 'SET NULL': 'SET NULL', 'SET DEFAULT': 'SET DEFAULT', 'NO ACTION': 'NO ACTION' };

interface RelacionLeida {
  nombre?: string;
  desde: string;
  columnas: string[];
  hacia: string;
  referidas: string[];
  alBorrar: Accion;
  alActualizar: Accion;
}
interface IndiceLeido {
  tabla: string;
  nombre?: string;
  columnas: string[];
  unico: boolean;
}

/** Cursor sobre las fichas de una sentencia. */
class Cursor {
  i = 0;
  readonly f: Ficha[];
  constructor(f: Ficha[]) {
    this.f = f;
  }
  get fin() {
    return this.i >= this.f.length;
  }
  ver(k = 0): Ficha | undefined {
    return this.f[this.i + k];
  }
  es(...palabras: string[]): boolean {
    return palabras.every((p, k) => {
      const x = this.f[this.i + k];
      return x && (x.c === 'pal' ? x.v.toUpperCase() === p : x.c === 'sim' && x.v === p);
    });
  }
  tomar(...palabras: string[]): boolean {
    if (!this.es(...palabras)) return false;
    this.i += palabras.length;
    return true;
  }
  sig(): Ficha | undefined {
    return this.f[this.i++];
  }
  /** Nombre posiblemente calificado (esquema.tabla); se queda con la última parte. */
  nombre(): string | undefined {
    const x = this.ver();
    if (!x || (x.c !== 'pal' && x.c !== 'nom')) return undefined;
    this.i++;
    let v = x.v;
    while (this.es('.') && (this.ver(1)?.c === 'pal' || this.ver(1)?.c === 'nom')) {
      this.i++;
      v = this.sig()!.v;
    }
    return v;
  }
  /** Salta un grupo entre paréntesis si lo hay y devuelve su texto. */
  grupo(): Ficha[] | undefined {
    if (!this.es('(')) return undefined;
    const ini = ++this.i;
    let prof = 1;
    while (!this.fin) {
      const x = this.sig()!;
      if (x.c === 'sim' && x.v === '(') prof++;
      else if (x.c === 'sim' && x.v === ')' && --prof === 0) return this.f.slice(ini, this.i - 1);
    }
    return this.f.slice(ini);
  }
  /** Lista de nombres entre paréntesis: (a, b DESC, c(10)) */
  nombres(): string[] | undefined {
    const g = this.grupo();
    if (!g) return undefined;
    const partes = dividir(g);
    const out: string[] = [];
    for (const p of partes) {
      if (!p.length || (p[0].c !== 'pal' && p[0].c !== 'nom')) return undefined;
      // Un paréntesis justo después del nombre es una función (lower(email)), salvo el prefijo de MySQL: nombre(10)
      const parentesis = p.length > 1 && p[1].c === 'sim' && p[1].v === '(';
      if (parentesis && !(p[2]?.c === 'num' && p[3]?.v === ')')) return undefined;
      out.push(p[0].v);
    }
    return out;
  }
}

/** Divide por comas al nivel cero de paréntesis. */
function dividir(f: Ficha[]): Ficha[][] {
  const out: Ficha[][] = [[]];
  let prof = 0;
  for (const x of f) {
    if (x.c === 'sim' && x.v === '(') prof++;
    if (x.c === 'sim' && x.v === ')') prof--;
    if (x.c === 'sim' && x.v === ',' && prof === 0) out.push([]);
    else out[out.length - 1].push(x);
  }
  return out.filter((p) => p.length);
}

const texto = (f: Ficha[]): string =>
  f
    .map((x) => (x.c === 'cad' ? `'${x.v}'` : x.c === 'nom' ? `"${x.v}"` : x.v))
    .join(' ')
    .replace(/ \( /g, '(')
    .replace(/ \(/g, '(')
    .replace(/\( /g, '(')
    .replace(/ \)/g, ')')
    .replace(/ , /g, ', ')
    .replace(/ :: /g, '::')
    .replace(/- (\d)/g, '-$1');

/** Tipo de la columna: nombre, palabras extra (DOUBLE PRECISION, WITH TIME ZONE), parámetros y []. */
function leerTipo(c: Cursor): { nombre: string; args: number[]; arreglo: boolean; sinSigno: boolean; valores?: string[] } {
  const partes: string[] = [];
  const x = c.sig();
  partes.push((x?.v ?? '').toUpperCase());
  const compuestos: Record<string, string[][]> = {
    DOUBLE: [['PRECISION']],
    CHARACTER: [['VARYING']],
    TIMESTAMP: [['WITH', 'TIME', 'ZONE'], ['WITHOUT', 'TIME', 'ZONE']],
    TIME: [['WITH', 'TIME', 'ZONE'], ['WITHOUT', 'TIME', 'ZONE']],
    NATIONAL: [['CHARACTER', 'VARYING'], ['CHARACTER'], ['CHAR'], ['VARCHAR']],
    BIT: [['VARYING']],
  };
  const extra = compuestos[partes[0]]?.find((ps) => c.es(...ps));
  if (extra) {
    c.i += extra.length;
    partes.push(...extra);
  }
  let args: number[] = [];
  let valores: string[] | undefined;
  const g = c.grupo();
  if (g) {
    if (g.some((y) => y.c === 'cad')) valores = g.filter((y) => y.c === 'cad').map((y) => y.v);
    else args = g.filter((y) => y.c === 'num').map((y) => Number(y.v));
    // TIMESTAMP(3) WITH TIME ZONE
    const despues = compuestos[partes[0]]?.find((ps) => c.es(...ps));
    if (despues) {
      c.i += despues.length;
      partes.push(...despues);
    }
  }
  let arreglo = false;
  while (c.es('[')) {
    arreglo = true;
    c.i++;
    if (c.ver()?.c === 'num') c.i++;
    c.tomar(']');
  }
  if (c.tomar('ARRAY')) arreglo = true;
  let sinSigno = false;
  while (c.es('UNSIGNED') || c.es('SIGNED') || c.es('ZEROFILL')) {
    if (c.es('UNSIGNED')) sinSigno = true;
    c.i++;
  }
  return { nombre: partes.join(' '), args, arreglo, sinSigno, valores };
}

function tipoBase(t: ReturnType<typeof leerTipo>, avisos: string[], donde: string): Partial<Columna> & { tipo: TipoBase } {
  const n = t.nombre;
  if (t.arreglo) {
    avisos.push(`${donde}: el arreglo ${n}[] se leyó como JSON.`);
    return { tipo: 'json' };
  }
  if (t.valores) {
    avisos.push(`${donde}: ${n}(${t.valores.map((v) => `'${v}'`).join(', ')}) se leyó como texto con límite; los valores permitidos no se conservan.`);
    return { tipo: 'varchar', largo: Math.max(1, ...t.valores.map((v) => v.length)) };
  }
  const a = t.args;
  if (n === 'TINYINT' && a[0] === 1) return { tipo: 'booleano' };
  if (n === 'BIT' && (a[0] ?? 1) === 1) return { tipo: 'booleano' };
  const mapa: Record<string, TipoBase> = {
    INT: 'entero', INTEGER: 'entero', INT4: 'entero', MEDIUMINT: 'entero', SERIAL: 'entero', SERIAL4: 'entero',
    BIGINT: 'entero_grande', INT8: 'entero_grande', BIGSERIAL: 'entero_grande', SERIAL8: 'entero_grande',
    SMALLINT: 'entero_chico', INT2: 'entero_chico', TINYINT: 'entero_chico', SMALLSERIAL: 'entero_chico', SERIAL2: 'entero_chico',
    DECIMAL: 'decimal', NUMERIC: 'decimal', DEC: 'decimal', FIXED: 'decimal', MONEY: 'decimal',
    REAL: 'real', FLOAT: 'real', FLOAT4: 'real', FLOAT8: 'real', DOUBLE: 'real', 'DOUBLE PRECISION': 'real',
    VARCHAR: 'varchar', 'CHARACTER VARYING': 'varchar', NVARCHAR: 'varchar', VARCHAR2: 'varchar', 'NATIONAL CHARACTER VARYING': 'varchar', 'NATIONAL VARCHAR': 'varchar', VARBIT: 'varchar',
    CHAR: 'char', CHARACTER: 'char', NCHAR: 'char', BPCHAR: 'char', 'NATIONAL CHARACTER': 'char', 'NATIONAL CHAR': 'char',
    TEXT: 'texto', TINYTEXT: 'texto', MEDIUMTEXT: 'texto', LONGTEXT: 'texto', CLOB: 'texto', CITEXT: 'texto', NTEXT: 'texto', STRING: 'texto',
    BOOLEAN: 'booleano', BOOL: 'booleano',
    DATE: 'fecha', TIME: 'hora', TIMETZ: 'hora', 'TIME WITH TIME ZONE': 'hora', 'TIME WITHOUT TIME ZONE': 'hora',
    DATETIME: 'fecha_hora', TIMESTAMP: 'fecha_hora', 'TIMESTAMP WITHOUT TIME ZONE': 'fecha_hora', DATETIME2: 'fecha_hora', SMALLDATETIME: 'fecha_hora',
    TIMESTAMPTZ: 'marca_tiempo', 'TIMESTAMP WITH TIME ZONE': 'marca_tiempo', DATETIMEOFFSET: 'marca_tiempo',
    UUID: 'uuid', UNIQUEIDENTIFIER: 'uuid',
    JSON: 'json', JSONB: 'json',
    BYTEA: 'binario', BLOB: 'binario', TINYBLOB: 'binario', MEDIUMBLOB: 'binario', LONGBLOB: 'binario', BINARY: 'binario', VARBINARY: 'binario', IMAGE: 'binario',
  };
  const tipo = mapa[n];
  if (!tipo) {
    avisos.push(`${donde}: el tipo ${n || '(sin tipo)'} no se reconoce; se leyó como texto libre.`);
    return { tipo: 'texto' };
  }
  const r: Partial<Columna> & { tipo: TipoBase } = { tipo };
  if (/SERIAL/.test(n)) r.autoinc = true;
  if (tipo === 'varchar' || tipo === 'char') r.largo = a[0] ?? (tipo === 'char' ? 1 : undefined);
  if (tipo === 'decimal') {
    if (n === 'MONEY') Object.assign(r, { precision: 19, escala: 2 });
    else if (a.length) Object.assign(r, { precision: a[0], escala: a[1] ?? 0 });
  }
  if (t.sinSigno) avisos.push(`${donde}: UNSIGNED no se conserva.`);
  return r;
}

function leerAcciones(c: Cursor, r: { alBorrar: Accion; alActualizar: Accion }) {
  for (;;) {
    if (c.tomar('ON', 'DELETE')) r.alBorrar = leerAccion(c);
    else if (c.tomar('ON', 'UPDATE')) r.alActualizar = leerAccion(c);
    else if (c.tomar('MATCH')) c.sig();
    else if (c.tomar('NOT', 'DEFERRABLE') || c.tomar('DEFERRABLE') || c.tomar('INITIALLY', 'DEFERRED') || c.tomar('INITIALLY', 'IMMEDIATE')) continue;
    else break;
  }
}
function leerAccion(c: Cursor): Accion {
  for (const k of ['SET NULL', 'SET DEFAULT', 'NO ACTION', 'CASCADE', 'RESTRICT']) if (c.tomar(...k.split(' '))) return ACCION[k];
  c.sig();
  return 'NO ACTION';
}

/** Valor de DEFAULT: un literal, una función con su grupo, una expresión entre paréntesis y un ::tipo opcional. */
function leerDefecto(c: Cursor): string {
  const ini = c.i;
  if (c.es('(')) c.grupo();
  else {
    if (c.es('-') || c.es('+')) c.i++;
    const x = c.sig();
    if (x && x.c === 'pal' && c.es('(')) c.grupo();
    // CURRENT_TIMESTAMP ON UPDATE se trata aparte; TIMESTAMP '2020-01-01' lleva su cadena
    if (x && x.c === 'pal' && c.ver()?.c === 'cad') c.i++;
  }
  while (c.es('::')) {
    c.i++;
    leerTipo(c);
  }
  return texto(c.f.slice(ini, c.i));
}

/** Quita los ::tipo de los valores de pg_dump: 'activo'::character varying → 'activo'. */
const limpiarDefecto = (v: string) => v.replace(/::[A-Za-z_ ]+(\(\d+(,\s*\d+)?\))?(\[\])?/g, '').trim();

interface TablaLeida {
  t: Tabla;
  relaciones: RelacionLeida[];
  indices: IndiceLeido[];
  pk?: string[];
  unicos: string[][];
}

function leerCrearTabla(c: Cursor, avisos: string[]): TablaLeida | 'como' | undefined {
  c.tomar('IF', 'NOT', 'EXISTS');
  const nombre = c.nombre();
  if (!nombre) return undefined;
  if (c.es('AS') || c.es('LIKE')) return 'como';
  const g = c.grupo();
  if (!g) return c.es('AS') ? 'como' : undefined;
  const t: Tabla = { id: nuevoId('t'), nombre, x: 0, y: 0, columnas: [] };
  const lt: TablaLeida = { t, relaciones: [], indices: [], unicos: [] };
  for (const parte of dividir(g)) {
    const p = new Cursor(parte);
    let nombreRestriccion: string | undefined;
    if (p.tomar('CONSTRAINT')) nombreRestriccion = p.nombre();
    if (p.tomar('PRIMARY', 'KEY')) {
      while (!p.es('(') && !p.fin) p.i++;
      lt.pk = p.nombres();
    } else if (p.es('UNIQUE') && (p.ver(1)?.c === 'sim' || ['KEY', 'INDEX'].includes(p.ver(1)?.v.toUpperCase() ?? '') || p.ver(2)?.v === '(')) {
      p.i++;
      if (!p.tomar('KEY')) p.tomar('INDEX');
      const n = p.es('(') ? undefined : p.nombre();
      const cols = p.nombres();
      if (cols) {
        if (cols.length === 1) lt.unicos.push(cols);
        else lt.indices.push({ tabla: t.id, nombre: n ?? nombreRestriccion, columnas: cols, unico: true });
      }
    } else if (p.tomar('FOREIGN', 'KEY')) {
      if (!p.es('(')) p.nombre();
      const cols = p.nombres();
      if (!p.tomar('REFERENCES')) continue;
      const hacia = p.nombre();
      const ref = p.nombres() ?? [];
      if (!cols || !hacia) continue;
      const r: RelacionLeida = { nombre: nombreRestriccion, desde: t.id, columnas: cols, hacia, referidas: ref, alBorrar: 'NO ACTION', alActualizar: 'NO ACTION' };
      leerAcciones(p, r);
      lt.relaciones.push(r);
    } else if (p.es('CHECK') || p.es('EXCLUDE')) {
      continue;
    } else if ((p.es('KEY') || p.es('INDEX')) && p.ver(1)) {
      p.i++;
      const n = p.es('(') ? undefined : p.nombre();
      if (p.tomar('USING')) p.sig();
      const cols = p.nombres();
      if (cols) lt.indices.push({ tabla: t.id, nombre: n, columnas: cols, unico: false });
    } else if (p.es('FULLTEXT') || p.es('SPATIAL')) {
      avisos.push(`${nombre}: los índices FULLTEXT y SPATIAL no se conservan.`);
    } else {
      const col = p.nombre();
      if (!col) continue;
      if (t.columnas.length >= MAX_COLUMNAS) continue;
      const donde = `${nombre}.${col}`;
      const tipo = p.fin || p.es('NOT') || p.es('NULL') || p.es('PRIMARY') || p.es('REFERENCES') ? { nombre: '', args: [], arreglo: false, sinSigno: false } : leerTipo(p);
      const base = tipo.nombre ? tipoBase(tipo, avisos, donde) : { tipo: 'texto' as TipoBase };
      const k: Columna = columna(col, base.tipo, base);
      while (!p.fin) {
        if (p.tomar('CONSTRAINT')) p.nombre();
        else if (p.tomar('NOT', 'NULL')) k.nulo = false;
        else if (p.tomar('NULL')) k.nulo = true;
        else if (p.tomar('PRIMARY', 'KEY')) {
          k.pk = true;
          k.nulo = false;
          p.tomar('ASC') || p.tomar('DESC');
        } else if (p.tomar('UNIQUE')) {
          k.unico = true;
          p.tomar('KEY');
        } else if (p.tomar('AUTO_INCREMENT') || p.tomar('AUTOINCREMENT') || p.tomar('IDENTITY')) {
          k.autoinc = true;
          p.grupo();
        } else if (p.tomar('DEFAULT')) {
          const v = limpiarDefecto(leerDefecto(p));
          if (/^nextval\(/i.test(v)) k.autoinc = true;
          else if (v.toUpperCase() !== 'NULL') k.defecto = v;
        } else if (p.tomar('REFERENCES')) {
          const hacia = p.nombre();
          const ref = p.nombres() ?? [];
          if (hacia) {
            const r: RelacionLeida = { desde: t.id, columnas: [col], hacia, referidas: ref, alBorrar: 'NO ACTION', alActualizar: 'NO ACTION' };
            leerAcciones(p, r);
            lt.relaciones.push(r);
          }
        } else if (p.tomar('CHECK')) p.grupo();
        else if (p.tomar('COLLATE') || p.tomar('COMMENT') || p.tomar('CHARACTER', 'SET') || p.tomar('CHARSET')) p.sig();
        else if (p.tomar('ON', 'UPDATE')) leerDefecto(p);
        else if (p.tomar('AS')) {
          p.grupo();
          avisos.push(`${donde}: es una columna calculada; se conserva sin su fórmula.`);
        } else {
          p.sig();
          p.grupo();
        }
      }
      if (k.autoinc && !['entero', 'entero_grande', 'entero_chico'].includes(k.tipo)) k.autoinc = false;
      t.columnas.push(k);
    }
  }
  return lt;
}

/** Une todo: resuelve los nombres en ids y deja fuera lo que apunta a algo que no existe. */
export function leerSql(sql: string): Lectura {
  const avisos: string[] = [];
  const ignoradas = new Map<string, number>();
  const ignorar = (k: string) => ignoradas.set(k, (ignoradas.get(k) ?? 0) + 1);
  if (sql.length > LIMITE_SQL) return { esquema: { tablas: [], relaciones: [], indices: [] }, avisos: ['El texto pasa de 2 MB.'], ignoradas };

  const { lista, pistas } = fichas(sql);
  const PISTAS: Record<string, Dialecto> = { AUTO_INCREMENT: 'mysql', ENGINE: 'mysql', UNSIGNED: 'mysql', AUTOINCREMENT: 'sqlite', WITHOUT: 'sqlite', SERIAL: 'postgres', BIGSERIAL: 'postgres', JSONB: 'postgres', TIMESTAMPTZ: 'postgres', BYTEA: 'postgres', NEXTVAL: 'postgres' };
  for (const x of lista) if (x.c === 'pal' && PISTAS[x.v.toUpperCase()]) pistas[PISTAS[x.v.toUpperCase()]] += 2;
  const sentencias: Ficha[][] = [[]];
  for (const x of lista) {
    if (x.c === 'sim' && x.v === ';') sentencias.push([]);
    else sentencias[sentencias.length - 1].push(x);
  }

  const tablas: TablaLeida[] = [];
  const porNombre = new Map<string, TablaLeida>();
  const sueltas: (RelacionLeida & { tablaNombre: string })[] = [];
  const indicesSueltos: (IndiceLeido & { tablaNombre: string })[] = [];
  const pksSueltas: { tabla: string; cols: string[] }[] = [];
  const unicosSueltos: { tabla: string; cols: string[]; nombre?: string }[] = [];

  for (const s of sentencias) {
    if (!s.length) continue;
    const c = new Cursor(s);
    const clave = (s[0].v ?? '').toUpperCase();
    if (c.tomar('CREATE')) {
      c.tomar('OR', 'REPLACE');
      c.tomar('GLOBAL') || c.tomar('LOCAL');
      if (!c.tomar('TEMPORARY')) c.tomar('TEMP');
      c.tomar('UNLOGGED');
      if (c.tomar('TABLE')) {
        const lt = leerCrearTabla(c, avisos);
        if (lt === 'como') {
          ignorar('CREATE TABLE … AS');
          continue;
        }
        if (!lt) continue;
        if (porNombre.has(lt.t.nombre.toLowerCase())) {
          avisos.push(`La tabla ${lt.t.nombre} aparece dos veces; se quedó la primera.`);
          continue;
        }
        if (tablas.length >= MAX_TABLAS) {
          avisos.push(`Solo se leen ${MAX_TABLAS} tablas.`);
          break;
        }
        tablas.push(lt);
        porNombre.set(lt.t.nombre.toLowerCase(), lt);
        continue;
      }
      const unico = c.tomar('UNIQUE');
      c.tomar('CLUSTERED') || c.tomar('NONCLUSTERED');
      if (c.tomar('INDEX')) {
        c.tomar('CONCURRENTLY');
        c.tomar('IF', 'NOT', 'EXISTS');
        const nombre = c.es('ON') ? undefined : c.nombre();
        if (!c.tomar('ON')) continue;
        c.tomar('ONLY');
        const tabla = c.nombre();
        if (c.tomar('USING')) c.sig();
        const cols = c.nombres();
        if (!tabla) continue;
        if (!cols) {
          avisos.push(`El índice ${nombre ?? 'sin nombre'} usa expresiones; no se conserva.`);
          continue;
        }
        if (c.tomar('WHERE')) avisos.push(`El índice ${nombre ?? 'sin nombre'} es parcial (WHERE); se conserva sin la condición.`);
        indicesSueltos.push({ tabla: '', tablaNombre: tabla, nombre, columnas: cols, unico });
        continue;
      }
      ignorar(`CREATE ${(c.ver()?.v ?? '').toUpperCase()}`);
      continue;
    }
    if (c.tomar('ALTER', 'TABLE')) {
      c.tomar('IF', 'EXISTS');
      c.tomar('ONLY');
      const tabla = c.nombre();
      if (!tabla) continue;
      let entendida = false;
      for (const accion of dividir(c.f.slice(c.i))) {
        const a = new Cursor(accion);
        if (!a.tomar('ADD')) continue;
        let nombre: string | undefined;
        if (a.tomar('CONSTRAINT')) nombre = a.nombre();
        if (a.tomar('FOREIGN', 'KEY')) {
          if (!a.es('(')) a.nombre();
          const cols = a.nombres();
          if (!a.tomar('REFERENCES')) continue;
          const hacia = a.nombre();
          const ref = a.nombres() ?? [];
          if (!cols || !hacia) continue;
          const r = { nombre, desde: '', tablaNombre: tabla, columnas: cols, hacia, referidas: ref, alBorrar: 'NO ACTION' as Accion, alActualizar: 'NO ACTION' as Accion };
          leerAcciones(a, r);
          sueltas.push(r);
          entendida = true;
        } else if (a.tomar('PRIMARY', 'KEY')) {
          const cols = a.nombres();
          if (cols) pksSueltas.push({ tabla, cols });
          entendida = true;
        } else if (a.tomar('UNIQUE')) {
          a.tomar('KEY') || a.tomar('INDEX');
          const cols = a.nombres();
          if (cols) unicosSueltos.push({ tabla, cols, nombre });
          entendida = true;
        }
      }
      if (!entendida) ignorar('ALTER TABLE');
      continue;
    }
    if (clave === 'PRAGMA') pistas.sqlite += 2;
    ignorar(clave || '?');
  }

  // Llaves primarias y únicas que llegaron por ALTER TABLE (pg_dump las pone así)
  for (const { tabla, cols } of pksSueltas) {
    const lt = porNombre.get(tabla.toLowerCase());
    if (lt) lt.pk = cols;
  }
  for (const u of unicosSueltos) {
    const lt = porNombre.get(u.tabla.toLowerCase());
    if (!lt) continue;
    if (u.cols.length === 1) lt.unicos.push(u.cols);
    else lt.indices.push({ tabla: lt.t.id, nombre: u.nombre, columnas: u.cols, unico: true });
  }

  const colId = (lt: TablaLeida, nombre: string) => lt.t.columnas.find((k) => k.nombre.toLowerCase() === nombre.toLowerCase())?.id;
  for (const lt of tablas) {
    if (lt.pk) {
      for (const n of lt.pk) {
        const k = lt.t.columnas.find((x) => x.nombre.toLowerCase() === n.toLowerCase());
        if (k) {
          k.pk = true;
          k.nulo = false;
        }
      }
    }
    for (const [n] of lt.unicos) {
      const k = lt.t.columnas.find((x) => x.nombre.toLowerCase() === n.toLowerCase());
      if (k && !k.pk) k.unico = true;
    }
    // Una sola llave primaria con UNIQUE adicional no aporta nada
    for (const k of lt.t.columnas) if (k.pk && lt.t.columnas.filter((x) => x.pk).length === 1) k.unico = false;
  }

  const relaciones: Relacion[] = [];
  const todas = [...tablas.flatMap((lt) => lt.relaciones.map((r) => ({ ...r, tablaNombre: lt.t.nombre }))), ...sueltas];
  for (const r of todas) {
    const de = porNombre.get(r.tablaNombre.toLowerCase());
    const a = porNombre.get(r.hacia.toLowerCase());
    if (!de) continue;
    if (!a) {
      avisos.push(`${r.tablaNombre}: la relación hacia ${r.hacia} se omitió porque esa tabla no está en el texto.`);
      continue;
    }
    const referidas = r.referidas.length ? r.referidas : a.t.columnas.filter((k) => k.pk).map((k) => k.nombre);
    const cols = r.columnas.map((n) => colId(de, n));
    const refs = referidas.map((n) => colId(a, n));
    if (cols.some((x) => !x) || refs.some((x) => !x) || cols.length !== refs.length) {
      avisos.push(`${r.tablaNombre}: la relación hacia ${r.hacia} nombra columnas que no existen; se omitió.`);
      continue;
    }
    relaciones.push({ id: nuevoId('r'), nombre: r.nombre, desde: de.t.id, columnas: cols as string[], hacia: a.t.id, referidas: refs as string[], alBorrar: r.alBorrar, alActualizar: r.alActualizar });
  }

  const indices: Indice[] = [];
  const todosIndices = [...tablas.flatMap((lt) => lt.indices.map((i) => ({ ...i, tablaNombre: lt.t.nombre }))), ...indicesSueltos];
  for (const i of todosIndices) {
    const lt = porNombre.get(i.tablaNombre.toLowerCase());
    if (!lt) continue;
    const cols = i.columnas.map((n) => colId(lt, n));
    if (cols.some((x) => !x)) continue;
    indices.push({ id: nuevoId('i'), tabla: lt.t.id, nombre: i.nombre ?? `idx_${lt.t.nombre}_${i.columnas.join('_')}`.slice(0, 63), columnas: cols as string[], unico: i.unico });
  }

  const esquema = acomodar({ tablas: tablas.map((lt) => lt.t), relaciones, indices });
  const max = Math.max(pistas.postgres, pistas.mysql, pistas.sqlite);
  const dialecto = max === 0 ? undefined : (Object.keys(pistas) as Dialecto[]).find((k) => pistas[k] === max);
  return { esquema, avisos, ignoradas, dialecto };
}

/** Modelo del diagrama. Todo se refiere por id, así que renombrar una tabla o columna no rompe nada. */

export type Dialecto = 'postgres' | 'mysql' | 'sqlite';
export const DIALECTOS: { id: Dialecto; nombre: string }[] = [
  { id: 'postgres', nombre: 'PostgreSQL' },
  { id: 'mysql', nombre: 'MySQL' },
  { id: 'sqlite', nombre: 'SQLite' },
];

export type TipoBase =
  | 'entero'
  | 'entero_grande'
  | 'entero_chico'
  | 'decimal'
  | 'real'
  | 'varchar'
  | 'char'
  | 'texto'
  | 'booleano'
  | 'fecha'
  | 'hora'
  | 'fecha_hora'
  | 'marca_tiempo'
  | 'uuid'
  | 'json'
  | 'binario';

export interface Columna {
  id: string;
  nombre: string;
  tipo: TipoBase;
  /** varchar y char */
  largo?: number;
  /** decimal */
  precision?: number;
  escala?: number;
  nulo: boolean;
  pk: boolean;
  unico: boolean;
  autoinc: boolean;
  /** Expresión SQL tal cual: 0, 'pendiente', CURRENT_TIMESTAMP */
  defecto?: string;
}

export interface Tabla {
  id: string;
  nombre: string;
  x: number;
  y: number;
  columnas: Columna[];
}

export type Accion = 'NO ACTION' | 'RESTRICT' | 'CASCADE' | 'SET NULL' | 'SET DEFAULT';
export const ACCIONES: { id: Accion; nombre: string }[] = [
  { id: 'NO ACTION', nombre: 'No hacer nada (falla)' },
  { id: 'RESTRICT', nombre: 'Impedir' },
  { id: 'CASCADE', nombre: 'En cascada' },
  { id: 'SET NULL', nombre: 'Dejar en nulo' },
  { id: 'SET DEFAULT', nombre: 'Poner el valor por omisión' },
];

/** Llave foránea: columnas de `desde` que apuntan a columnas de `hacia`. */
export interface Relacion {
  id: string;
  nombre?: string;
  desde: string;
  columnas: string[];
  hacia: string;
  referidas: string[];
  alBorrar: Accion;
  alActualizar: Accion;
}

export interface Indice {
  id: string;
  tabla: string;
  nombre: string;
  columnas: string[];
  unico: boolean;
}

export interface Esquema {
  tablas: Tabla[];
  relaciones: Relacion[];
  indices: Indice[];
}

export const vacio = (): Esquema => ({ tablas: [], relaciones: [], indices: [] });

interface InfoTipo {
  id: TipoBase;
  nombre: string;
  /** Qué parámetros pide */
  args?: 'largo' | 'precision';
  entero?: boolean;
}

export const TIPOS: InfoTipo[] = [
  { id: 'entero', nombre: 'Entero', entero: true },
  { id: 'entero_grande', nombre: 'Entero grande', entero: true },
  { id: 'entero_chico', nombre: 'Entero chico', entero: true },
  { id: 'decimal', nombre: 'Decimal exacto', args: 'precision' },
  { id: 'real', nombre: 'Real (doble)' },
  { id: 'varchar', nombre: 'Texto con límite', args: 'largo' },
  { id: 'char', nombre: 'Texto de largo fijo', args: 'largo' },
  { id: 'texto', nombre: 'Texto libre' },
  { id: 'booleano', nombre: 'Sí o no' },
  { id: 'fecha', nombre: 'Fecha' },
  { id: 'hora', nombre: 'Hora' },
  { id: 'fecha_hora', nombre: 'Fecha y hora' },
  { id: 'marca_tiempo', nombre: 'Fecha y hora con zona' },
  { id: 'uuid', nombre: 'UUID' },
  { id: 'json', nombre: 'JSON' },
  { id: 'binario', nombre: 'Binario' },
];
export const TIPO = new Map(TIPOS.map((t) => [t.id, t]));

let contador = 0;
export const nuevoId = (prefijo: string) => `${prefijo}${(++contador).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function columna(nombre: string, tipo: TipoBase, extra: Partial<Columna> = {}): Columna {
  return { id: nuevoId('c'), nombre, tipo, nulo: true, pk: false, unico: false, autoinc: false, ...extra };
}

/** Tipo con sus parámetros, en lenguaje del diagrama: Texto con límite (80) */
export function tipoCorto(c: Columna): string {
  const t = TIPO.get(c.tipo)!;
  if (t.args === 'largo') return `${c.tipo}(${c.largo ?? 255})`;
  if (t.args === 'precision') return `decimal(${c.precision ?? 12},${c.escala ?? 2})`;
  return c.tipo.replace('_', ' ');
}

export const buscarTabla = (e: Esquema, id: string) => e.tablas.find((t) => t.id === id);
export const buscarColumna = (t: Tabla | undefined, id: string) => t?.columnas.find((c) => c.id === id);

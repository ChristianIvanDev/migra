import { DatabaseSync } from 'node:sqlite';
import { describe, expect, test } from 'vitest';
import { aplicar, comparar, invertir, sinCambios, sinRenombres, sugerencias, type Renombres } from '../diferencias';
import { ANTES, DESPUES } from '../ejemplo';
import { leerSql } from '../lector';
import { ensancha, migrar } from '../migracion';
import { columna, type Dialecto } from '../modelo';
import { aSql } from '../sql';

const A = leerSql(ANTES).esquema;
const B = leerSql(DESPUES).esquema;
const conNombres = (d: Dialecto): Renombres => sugerencias(comparar(A, B, d)).reduce(aplicar, sinRenombres());

describe('diferencias', () => {
  test('el ejemplo: una tabla nueva, una que se va y dos que cambian', () => {
    const dif = comparar(A, B, 'postgres');
    expect(dif.nuevas.map((t) => t.nombre)).toEqual(['envios']);
    expect(dif.quitadas.map((t) => t.nombre)).toEqual(['cupones']);
    const clientes = dif.cambiadas.find((c) => c.despues.nombre === 'clientes')!;
    expect(clientes.nuevas.map((c) => c.nombre)).toEqual(['email', 'creado']);
    expect(clientes.quitadas.map((c) => c.nombre)).toEqual(['correo', 'telefono']);
    expect(clientes.cambiadas.map((c) => [c.despues.nombre, c.cambios])).toEqual([['nombre', ['tipo']]]);
    expect(dif.relacionesNuevas).toHaveLength(2);
    expect(dif.relacionesQuitadas).toHaveLength(1);
    expect(dif.indicesNuevos.map((x) => x.i.nombre)).toEqual(['idx_pedidos_estado']);
  });
  test('sugiere el cambio de nombre de correo a email', () => {
    expect(sugerencias(comparar(A, B, 'postgres'))).toEqual([{ tipo: 'columna', tabla: 'clientes', antes: 'correo', despues: 'email' }]);
    const dif = comparar(A, B, 'postgres', conNombres('postgres'));
    const clientes = dif.cambiadas.find((c) => c.despues.nombre === 'clientes')!;
    expect(clientes.quitadas.map((c) => c.nombre)).toEqual(['telefono']);
    expect(clientes.cambiadas.find((c) => c.renombrada)).toMatchObject({ cambios: ['nulo', 'unico'] });
  });
  test('una tabla con las mismas columnas y otro nombre', () => {
    const b = leerSql(ANTES.replace('CREATE TABLE cupones', 'CREATE TABLE descuentos')).esquema;
    expect(sugerencias(comparar(A, b, 'postgres'))).toEqual([{ tipo: 'tabla', antes: 'cupones', despues: 'descuentos' }]);
    const dif = comparar(A, b, 'postgres', { tablas: { descuentos: 'cupones' }, columnas: {} });
    expect(dif.cambiadas).toHaveLength(1);
    expect(migrar(A, b, dif, 'postgres').sql).toContain('ALTER TABLE cupones RENAME TO descuentos;');
  });
  test('sin cambios', () => {
    expect(sinCambios(comparar(A, leerSql(ANTES).esquema, 'mysql'))).toBe(true);
    expect(migrar(A, A, comparar(A, A, 'mysql'), 'mysql').sql).toMatch(/no hay nada que migrar/);
  });
});

describe('tipos que ensanchan', () => {
  const c = (tipo: Parameters<typeof columna>[1], extra = {}) => columna('x', tipo, extra);
  test.each([
    [c('varchar', { largo: 80 }), c('varchar', { largo: 120 }), true],
    [c('varchar', { largo: 120 }), c('varchar', { largo: 80 }), false],
    [c('entero'), c('entero_grande'), true],
    [c('entero_grande'), c('entero'), false],
    [c('decimal', { precision: 10, escala: 2 }), c('decimal', { precision: 12, escala: 2 }), true],
    [c('decimal', { precision: 10, escala: 2 }), c('decimal', { precision: 10, escala: 3 }), false],
    [c('fecha'), c('fecha_hora'), true],
    [c('texto'), c('entero'), false],
    [c('entero'), c('texto'), true],
  ])('%#', (a, b, sale) => expect(ensancha(a, b)).toBe(sale));
});

describe('PostgreSQL', () => {
  const m = migrar(A, B, comparar(A, B, 'postgres', conNombres('postgres')), 'postgres');
  test('en una transacción y en orden', () => {
    const s = m.sql;
    expect(s).toMatch(/^-- Migración para PostgreSQL/);
    expect(s.indexOf('BEGIN;')).toBeLessThan(s.indexOf('DROP CONSTRAINT pedidos_cliente_id_fkey'));
    expect(s.indexOf('DROP CONSTRAINT pedidos_cliente_id_fkey')).toBeLessThan(s.indexOf('CREATE TABLE envios'));
    expect(s.indexOf('CREATE TABLE envios')).toBeLessThan(s.indexOf('ADD CONSTRAINT fk_envios_pedido_id'));
    expect(s.trim().endsWith('COMMIT;')).toBe(true);
  });
  test('cambios de columna', () => {
    expect(m.sql).toContain('ALTER TABLE clientes RENAME COLUMN correo TO email;');
    expect(m.sql).toContain('ALTER TABLE clientes ALTER COLUMN email SET NOT NULL;');
    expect(m.sql).toContain('ALTER TABLE clientes ADD CONSTRAINT clientes_email_key UNIQUE (email);');
    expect(m.sql).toContain('ALTER TABLE clientes ALTER COLUMN nombre TYPE VARCHAR(120);');
    expect(m.sql).toContain('ALTER TABLE clientes ADD COLUMN creado TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP;');
    expect(m.sql).toContain("ALTER TABLE pedidos ADD COLUMN estado VARCHAR(20) NOT NULL DEFAULT 'nuevo';");
    expect(m.sql).toContain('ADD CONSTRAINT fk_pedidos_cliente_id FOREIGN KEY (cliente_id) REFERENCES clientes (id) ON DELETE CASCADE;');
  });
  test('lo destructivo va comentado', () => {
    expect(m.sql).toContain('-- ALTER TABLE clientes DROP COLUMN telefono;');
    expect(m.sql).toContain('-- DROP TABLE cupones;');
    expect(m.cuenta.destructivo).toBe(3);
    const sin = migrar(A, B, comparar(A, B, 'postgres', conNombres('postgres')), 'postgres', { comentarDestructivos: false });
    expect(sin.sql).toMatch(/^DROP TABLE cupones;$/m);
  });
  test('un tipo más chico es destructivo y usa USING', () => {
    const b = leerSql(ANTES.replace('nombre VARCHAR(80)', 'nombre VARCHAR(40)').replace('notas TEXT', 'notas INTEGER')).esquema;
    const x = migrar(A, b, comparar(A, b, 'postgres'), 'postgres', { comentarDestructivos: false });
    expect(x.sql).toContain('ALTER TABLE pedidos ALTER COLUMN notas TYPE INTEGER USING notas::INTEGER;');
    expect(x.pasos.filter((p) => p.nivel === 'destructivo')).toHaveLength(2);
  });
  test('NOT NULL sin valor por omisión en una tabla con filas', () => {
    const b = leerSql(ANTES.replace('telefono VARCHAR(20)', 'telefono VARCHAR(20),\n  rfc CHAR(13) NOT NULL')).esquema;
    const p = migrar(A, b, comparar(A, b, 'postgres'), 'postgres').pasos.find((x) => x.titulo.includes('rfc'))!;
    expect(p.nivel).toBe('cuidado');
    expect(p.motivo).toMatch(/falla si la tabla ya tiene filas/);
  });
});

describe('MySQL', () => {
  const m = migrar(A, B, comparar(A, B, 'mysql', conNombres('mysql')), 'mysql');
  test('MODIFY, DROP FOREIGN KEY y sin transacción', () => {
    expect(m.sql).not.toContain('BEGIN;');
    expect(m.sql).toMatch(/confirma cada cambio/);
    expect(m.sql).toContain('ALTER TABLE clientes MODIFY COLUMN nombre VARCHAR(120) NOT NULL;');
    expect(m.sql).toContain('ALTER TABLE pedidos DROP FOREIGN KEY pedidos_ibfk_1;');
    expect(m.sql).toContain('ALTER TABLE clientes ADD UNIQUE (email);');
  });
});

describe('SQLite, aplicada a una base real', () => {
  const crear = (sql: string) => {
    const db = new DatabaseSync(':memory:');
    db.exec(sql);
    return db;
  };
  const esquemaDe = (db: DatabaseSync) =>
    leerSql((db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type DESC, name").all() as { sql: string }[]).map((r) => r.sql + ';').join('\n')).esquema;

  test('reconstruye las tablas, conserva los datos y deja el esquema nuevo', () => {
    const db = crear(aSql(A, 'sqlite'));
    db.exec("INSERT INTO clientes (id, nombre, correo, telefono) VALUES (1, 'Ana', 'ana@ejemplo.mx', '555'), (2, 'Luis', 'luis@ejemplo.mx', NULL);");
    db.exec("INSERT INTO pedidos (id, cliente_id, total, notas) VALUES (10, 1, 99.5, 'x'), (11, 2, 10, NULL);");
    const m = migrar(A, B, comparar(A, B, 'sqlite', conNombres('sqlite')), 'sqlite', { comentarDestructivos: false });
    expect(m.sql).toMatch(/^PRAGMA foreign_keys = OFF;$/m);
    expect(m.pasos.filter((p) => p.titulo.startsWith('Reconstruir')).map((p) => p.tabla)).toEqual(['clientes', 'pedidos']);
    db.exec(m.sql);
    expect(db.prepare('SELECT id, nombre, email FROM clientes ORDER BY id').all().map((r) => ({ ...r }))).toEqual([
      { id: 1, nombre: 'Ana', email: 'ana@ejemplo.mx' },
      { id: 2, nombre: 'Luis', email: 'luis@ejemplo.mx' },
    ]);
    expect((db.prepare("SELECT estado FROM pedidos WHERE id = 10").get() as { estado: string }).estado).toBe('nuevo');
    expect(sinCambios(comparar(esquemaDe(db), B, 'sqlite'))).toBe(true);
  });

  test('con lo destructivo comentado, la reconstrucción corre y conserva las columnas que se van', () => {
    const db = crear(aSql(A, 'sqlite'));
    db.exec("INSERT INTO clientes (id, nombre, correo, telefono) VALUES (1, 'Ana', 'ana@ejemplo.mx', '555');");
    const m = migrar(A, B, comparar(A, B, 'sqlite', conNombres('sqlite')), 'sqlite');
    expect(m.pasos.filter((p) => p.titulo.startsWith('Reconstruir')).every((p) => p.nivel === 'cuidado')).toBe(true);
    expect(m.sql).toContain('-- ALTER TABLE clientes DROP COLUMN telefono;');
    db.exec(m.sql);
    expect({ ...(db.prepare('SELECT email, telefono FROM clientes').get() as object) }).toEqual({ email: 'ana@ejemplo.mx', telefono: '555' });
    // Quitando los comentarios de los borrados, queda el esquema nuevo.
    db.exec('ALTER TABLE clientes DROP COLUMN telefono; ALTER TABLE pedidos DROP COLUMN notas; DROP TABLE cupones;');
    expect(sinCambios(comparar(esquemaDe(db), B, 'sqlite'))).toBe(true);
  });

  test('la migración de vuelta regresa al esquema anterior', () => {
    const db = crear(aSql(B, 'sqlite'));
    const ren = conNombres('sqlite');
    const m = migrar(B, A, comparar(B, A, 'sqlite', invertir(ren, A, B)), 'sqlite', { comentarDestructivos: false });
    expect(m.sql).toContain('email');
    db.exec(m.sql);
    expect(sinCambios(comparar(esquemaDe(db), A, 'sqlite'))).toBe(true);
  });

  test('una columna con CURRENT_TIMESTAMP obliga a reconstruir, aunque sea nula', () => {
    const b = leerSql(ANTES.replace('telefono VARCHAR(20)', 'telefono VARCHAR(20),\n  visto TIMESTAMP DEFAULT CURRENT_TIMESTAMP')).esquema;
    const m = migrar(A, b, comparar(A, b, 'sqlite'), 'sqlite');
    expect(m.pasos[0].titulo).toMatch(/^Reconstruir la tabla clientes/);
    const db = crear(aSql(A, 'sqlite'));
    db.exec("INSERT INTO clientes (id, nombre) VALUES (1, 'Ana');");
    db.exec(m.sql);
    expect(sinCambios(comparar(esquemaDe(db), b, 'sqlite'))).toBe(true);
  });

  test('agregar una columna nula no reconstruye', () => {
    const b = leerSql(ANTES.replace('telefono VARCHAR(20)', 'telefono VARCHAR(20),\n  ciudad VARCHAR(60)')).esquema;
    const m = migrar(A, b, comparar(A, b, 'sqlite'), 'sqlite');
    expect(m.sql).toContain('ALTER TABLE clientes ADD COLUMN ciudad VARCHAR(60);');
    expect(m.sql).not.toContain('PRAGMA foreign_keys = OFF');
    const db = crear(aSql(A, 'sqlite'));
    db.exec(m.sql);
    expect(sinCambios(comparar(esquemaDe(db), b, 'sqlite'))).toBe(true);
  });
});

describe('entradas raras', () => {
  test('un nombre con salto de línea no deja SQL suelto en los comentarios', () => {
    const a = leerSql('CREATE TABLE t (id INTEGER PRIMARY KEY);').esquema;
    const b = leerSql('CREATE TABLE t (id INTEGER PRIMARY KEY);\nCREATE TABLE "x\nDROP TABLE t;--" (id INTEGER);').esquema;
    const m = migrar(a, b, comparar(a, b, 'postgres'), 'postgres');
    // El título del paso queda en una sola línea de comentario; el nombre solo aparece partido dentro de sus comillas.
    expect(m.sql).toContain('-- Crear la tabla x DROP TABLE t;--\n');
    expect(m.sql).toContain('CREATE TABLE "x\nDROP TABLE t;--" (');
  });
});

# Fuentes

Migra sigue la documentación oficial de cada motor. Estas son las páginas que respaldan cada regla.

## PostgreSQL 17

- [ALTER TABLE](https://www.postgresql.org/docs/17/sql-altertable.html):
  - `RENAME TO` y `RENAME COLUMN`;
  - `ALTER COLUMN … TYPE … USING`, para convertir los valores que no se convierten solos;
  - `SET`/`DROP NOT NULL` y `SET`/`DROP DEFAULT`;
  - `ADD`/`DROP CONSTRAINT` y las columnas `IDENTITY`.
- [Modificar tablas](https://www.postgresql.org/docs/17/ddl-alter.html): agregar una columna `NOT NULL` sin valor por omisión falla si la tabla ya tiene filas.
- [CREATE TABLE](https://www.postgresql.org/docs/17/sql-createtable.html): los nombres por omisión de las restricciones (`tabla_columna_key`, `tabla_pkey`, `tabla_columna_fkey`).
- En PostgreSQL, los cambios de estructura sí entran en una transacción. Por eso la migración va entre `BEGIN` y `COMMIT`.

## MySQL 8.4

- [ALTER TABLE](https://dev.mysql.com/doc/refman/8.4/en/alter-table.html):
  - `MODIFY COLUMN` pide la definición completa de la columna;
  - `RENAME COLUMN`, `DROP PRIMARY KEY` y `ADD PRIMARY KEY`.
- [Llaves foráneas](https://dev.mysql.com/doc/refman/8.4/en/create-table-foreign-keys.html): sin nombre, MySQL las llama `tabla_ibfk_1`, `_2`… y se quitan con `DROP FOREIGN KEY`. El nombre se confirma con `SHOW CREATE TABLE`.
- [Sentencias con confirmación implícita](https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html): `ALTER TABLE`, `CREATE TABLE` y `DROP TABLE` confirman en el momento, así que una migración a medias no se deshace sola.
- [Valores por omisión](https://dev.mysql.com/doc/refman/8.4/en/data-type-defaults.html): al agregar una columna `NOT NULL` sin valor, las filas que ya existen toman el valor implícito del tipo (0, texto vacío o la fecha cero).

## SQLite

- [ALTER TABLE](https://www.sqlite.org/lang_altertable.html):
  - `ADD COLUMN` no acepta `PRIMARY KEY`, `UNIQUE`, `CURRENT_TIMESTAMP` ni expresiones como valor por omisión, y un `NOT NULL` necesita un valor que no sea nulo;
  - `DROP COLUMN` (desde la 3.35) falla si la columna es llave, única, tiene índice o está en una relación;
  - los demás cambios siguen el procedimiento de 12 pasos de la sección «Making Other Kinds Of Table Schema Changes».
- [PRAGMA](https://www.sqlite.org/pragma.html): `foreign_keys` y `foreign_key_check`.
- [Tipos](https://www.sqlite.org/datatype3.html): SQLite no impone el largo de `VARCHAR`. Por eso, en SQLite, un tipo más chico no se marca como destructivo.

## Decisiones propias

- **Cambios de nombre.** Migra nunca supone un cambio de nombre: lo propone y la persona lo confirma. Equivocarse al revés (renombrar algo que sí se borró) es más difícil de notar.
- **Qué tipo «ensancha».** Un `VARCHAR` más largo, un entero más grande, un decimal con más dígitos o una fecha que pasa a fecha y hora no pierden datos. Cualquier otro cambio de tipo se marca como destructivo, aunque con tus datos podría no serlo.
- **Restricciones sin nombre.** Se usa el nombre que pone cada motor por omisión, y el paso lo avisa.

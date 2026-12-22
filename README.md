<img src="public/favicon.svg" width="72" height="72" alt="">

# Migra

**De un esquema a otro sin perder datos por sorpresa.** Pegas el SQL de la versión que tienes y el de la que quieres, y Migra escribe la migración para PostgreSQL, MySQL o SQLite. Cada paso dice si es seguro, si puede fallar con tus datos o si borra información. Lo destructivo queda comentado hasta que lo revises.

Todo pasa en tu navegador: el SQL no sale de tu equipo.

**Pruébalo:** https://christianivandev.github.io/migra/

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/principal-oscuro.png">
  <img alt="Migra con dos versiones del esquema de una tienda, el motor PostgreSQL detectado y la pregunta de si la columna correo ahora se llama email" src="docs/principal-claro.png">
</picture>

## Qué hace

- **Compara las dos versiones:**
  - tablas y columnas que llegan, que se van o que cambian;
  - tipo, nulos, valor por omisión, único, autoincremental y llave primaria;
  - relaciones e índices.
- **Pregunta por los cambios de nombre.** Una columna renombrada parece una que se borra y otra que se crea. Migra propone los posibles cambios de nombre:
  - una columna que se va y otra que llega con el mismo tipo;
  - una tabla que se va y otra que llega con las mismas columnas.

  Al confirmarlos, usa `RENAME` y los datos se quedan.
- **Escribe el SQL de cada motor:**
  - **PostgreSQL:** todo en una transacción, `ALTER COLUMN … TYPE … USING`, `SET`/`DROP NOT NULL` y los nombres que el motor pone por omisión (`tabla_columna_key`, `tabla_pkey`, `tabla_columna_fkey`);
  - **MySQL:** `MODIFY COLUMN` con la definición completa, `DROP FOREIGN KEY` y `DROP INDEX … ON`. Avisa que cada cambio de estructura se confirma solo y no se puede deshacer con `ROLLBACK`;
  - **SQLite:** usa `ALTER TABLE` cuando el motor lo permite. Si no, reconstruye la tabla con el procedimiento de su documentación: llaves foráneas apagadas, tabla nueva, copia de filas, cambio de nombre, índices y `PRAGMA foreign_key_check`.
- **Ordena los pasos** para que no choquen: primero quita relaciones e índices, después crea tablas y cambia columnas, y al final agrega relaciones y borra tablas.
- **Marca el riesgo de cada paso:**
  - **seguro:** no toca datos;
  - **con cuidado:** puede fallar por nulos, repetidos o filas huérfanas, y dice qué revisar antes;
  - **destructivo:** borra columnas o tablas, o reduce un tipo.
- **Deja comentado lo destructivo** (se puede apagar). En SQLite, la reconstrucción conserva las columnas que se van y su borrado queda aparte.
- **Migración de vuelta:** el SQL para regresar al esquema anterior, con los mismos cambios de nombre al revés.
- Copia el resultado o descárgalo como `.sql`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/migracion-oscuro.png">
  <img alt="Lista de 14 pasos con su nivel de riesgo: 9 seguros, 2 con cuidado y 3 destructivos, junto al SQL de PostgreSQL con BEGIN, RENAME COLUMN y los borrados comentados" src="docs/migracion-claro.png">
</picture>

## Qué no hace

- No ve tus datos. No sabe si hay nulos, repetidos o filas huérfanas: solo avisa dónde podrían estar.
- No compara vistas, disparadores, funciones, secuencias sueltas ni restricciones `CHECK`.
- Cuando una restricción no tiene nombre en el SQL, supone el que pone el motor. Si tu base usa otro, hay que cambiarlo a mano.
- Lee `CREATE TABLE`, `CREATE INDEX` y `ALTER TABLE … ADD`. Ignora las demás sentencias y lo dice.

## Descargo de responsabilidad

Al abrir Migra por primera vez hay que aceptar un descargo:

- el SQL puede tener errores;
- prueba la migración en una copia de tu base y ten un respaldo antes de correrla en producción.

## Pruebas

Las pruebas de SQLite no solo comparan texto. Crean una base de verdad con `node:sqlite`, le meten filas, corren la migración y revisan que los datos sigan ahí y que el esquema final sea el de la versión nueva. Lo mismo con la migración de vuelta.

## Fuentes

Las páginas de la documentación de cada motor están en [FUENTES.md](FUENTES.md).

## Desarrollo

```sh
npm install
npm run dev        # http://localhost:5173
npm test           # necesita Node 22.5 o más reciente, por node:sqlite
npm run build
npm run capturas   # con el servidor de desarrollo abierto
```

React, TypeScript y Vite, sin librerías de SQL. La lectura del SQL viene de [Esquema](https://github.com/ChristianIvanDev/esquema).

## Licencia

MIT

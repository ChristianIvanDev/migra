import { useDeferredValue, useMemo, useState } from 'react';
import { aplicar, comparar, invertir, NOMBRE_ATRIBUTO, sinRenombres, sugerencias, type Sugerencia } from './core/diferencias';
import { ANTES, DESPUES } from './core/ejemplo';
import { leerSql, LIMITE_SQL, type Lectura } from './core/lector';
import { migrar, type Nivel } from './core/migracion';
import { DIALECTOS, type Dialecto } from './core/modelo';
import { plural } from './formato';
import { Codigo } from './components/Codigo';
import { Aviso, abrirDescargo } from './components/Aviso';

const claveSug = (s: Sugerencia) => `${s.tipo}:${s.tabla ?? ''}:${s.antes}>${s.despues}`.toLowerCase();
const NIVEL: Record<Nivel, string> = { seguro: 'Seguro', cuidado: 'Con cuidado', destructivo: 'Destructivo' };

export function App() {
  const [antes, setAntes] = useState(ANTES);
  const [despues, setDespues] = useState(DESPUES);
  const [elegido, setElegido] = useState<Dialecto | null>(null);
  const [comentar, setComentar] = useState(true);
  const [vuelta, setVuelta] = useState(false);
  const [aceptadas, setAceptadas] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const textoA = useDeferredValue(antes);
  const textoB = useDeferredValue(despues);

  const la = useMemo(() => leerSql(textoA), [textoA]);
  const lb = useMemo(() => leerSql(textoB), [textoB]);
  const d: Dialecto = elegido ?? la.dialecto ?? lb.dialecto ?? 'postgres';
  const A = la.esquema;
  const B = lb.esquema;

  const base = useMemo(() => comparar(A, B, d), [A, B, d]);
  const sug = useMemo(() => sugerencias(base), [base]);
  const ren = useMemo(() => sug.filter((s) => aceptadas.has(claveSug(s))).reduce(aplicar, sinRenombres()), [sug, aceptadas]);
  const m = useMemo(() => {
    const op = { comentarDestructivos: comentar };
    if (vuelta) return migrar(B, A, comparar(B, A, d, invertir(ren, A, B)), d, op);
    return migrar(A, B, comparar(A, B, d, ren), d, op);
  }, [A, B, d, ren, comentar, vuelta]);
  const cambiosColumna = useMemo(() => comparar(A, B, d, ren), [A, B, d, ren]);
  const vacios = !A.tablas.length && !B.tablas.length;

  const abrir = async (f: File | undefined, poner: (t: string) => void) => {
    if (!f) return;
    if (f.size > LIMITE_SQL) return setError(`${f.name} pasa de 2 MB.`);
    setError('');
    poner(await f.text());
  };
  const alternar = (s: Sugerencia) => {
    const k = claveSug(s);
    const n = new Set(aceptadas);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    setAceptadas(n);
  };

  return (
    <div className="app">
      <header className="cabecera">
        <a className="marca" href="./">
          <img className="marca__logo" src="favicon.svg" alt="" width="34" height="34" />
          <span>Migra</span>
        </a>
        <div className="cabecera__acciones">
          <button type="button" className="boton boton--quieto" onClick={() => { setAntes(ANTES); setDespues(DESPUES); setAceptadas(new Set()); setElegido(null); }}>Ejemplo</button>
          <button type="button" className="boton boton--quieto" onClick={() => { setAntes(''); setDespues(''); setAceptadas(new Set()); setElegido(null); }}>Vaciar</button>
        </div>
      </header>

      <main className="contenido">
        <div className="intro">
          <h1>De un esquema a otro, sin perder datos por sorpresa</h1>
          <p>Pega el SQL de la versión que tienes y el de la que quieres. Migra escribe los ALTER TABLE para PostgreSQL, MySQL o SQLite, marca lo que puede fallar o borrar datos y deja comentado lo destructivo.</p>
        </div>
        {error && <p className="alerta alerta--error" role="alert">{error}</p>}

        <div className="versiones">
          <Version titulo="Antes" ayuda="Lo que está en tu base hoy." texto={antes} poner={setAntes} lectura={la} abrir={(f) => void abrir(f, setAntes)} />
          <Version titulo="Después" ayuda="Lo que quieres tener." texto={despues} poner={setDespues} lectura={lb} abrir={(f) => void abrir(f, setDespues)} />
        </div>

        <section className="opciones" aria-label="Opciones">
          <div className="segmentos" role="radiogroup" aria-label="Motor de base de datos">
            {DIALECTOS.map((x) => (
              <label key={x.id} className={x.id === d ? 'segmento segmento--activo' : 'segmento'}>
                <input type="radio" name="motor" checked={x.id === d} onChange={() => setElegido(x.id)} />
                {x.nombre}
              </label>
            ))}
          </div>
          <div className="segmentos" role="radiogroup" aria-label="Dirección">
            {([[false, 'Ida'], [true, 'Vuelta']] as const).map(([v, t]) => (
              <label key={t} className={vuelta === v ? 'segmento segmento--activo' : 'segmento'}>
                <input type="radio" name="direccion" checked={vuelta === v} onChange={() => setVuelta(v)} />
                {t}
              </label>
            ))}
          </div>
          <label className="casilla">
            <input type="checkbox" checked={comentar} onChange={(e) => setComentar(e.target.checked)} />
            Dejar comentado lo que borra datos
          </label>
          {!elegido && (la.dialecto || lb.dialecto) && <span className="tenue">Motor detectado en el SQL.</span>}
        </section>

        {sug.length > 0 && (
          <section className="bloque renombres">
            <h2>¿Cambió de nombre?</h2>
            <p className="bloque__nota">Sin marcarlo, Migra borra lo anterior y crea lo nuevo, y los datos se pierden. Marca los que solo cambiaron de nombre.</p>
            <ul>
              {sug.map((s) => (
                <li key={claveSug(s)}>
                  <label className="casilla">
                    <input type="checkbox" checked={aceptadas.has(claveSug(s))} onChange={() => alternar(s)} />
                    <span>{s.tipo === 'tabla' ? 'La tabla' : 'La columna'} <code>{s.tabla ? `${s.tabla}.` : ''}{s.antes}</code> ahora se llama <code>{s.despues}</code></span>
                  </label>
                </li>
              ))}
            </ul>
          </section>
        )}

        {vacios ? (
          <p className="vacio">Pega el SQL de las dos versiones para ver la migración.</p>
        ) : (
          <div className="salida">
            <section className="bloque">
              <h2>{vuelta ? 'Pasos para regresar' : 'Pasos'}</h2>
              <div className="cifras cifras--tres">
                {(['seguro', 'cuidado', 'destructivo'] as Nivel[]).map((n) => (
                  <div key={n} className={`cifra cifra--${n}`}>
                    <span className="cifra__nombre">{NIVEL[n]}</span>
                    <span className="cifra__valor">{m.cuenta[n]}</span>
                  </div>
                ))}
              </div>
              {m.pasos.length === 0 ? (
                <p className="vacio">Los dos esquemas son iguales para {DIALECTOS.find((x) => x.id === d)!.nombre}.</p>
              ) : (
                <ol className="pasos">
                  {m.pasos.map((p, i) => (
                    <li key={i} className={`paso paso--${p.nivel}`}>
                      <span className={`insignia insignia--${p.nivel}`}>{NIVEL[p.nivel]}</span>
                      <span className="paso__titulo">{p.titulo}</span>
                      {p.motivo && <span className="paso__motivo">{p.motivo}</span>}
                    </li>
                  ))}
                </ol>
              )}
              {!vuelta && cambiosColumna.cambiadas.some((c) => c.cambiadas.some((x) => x.cambios.length)) && (
                <details className="detalle-cambios">
                  <summary>Qué cambió en cada columna</summary>
                  <ul>
                    {cambiosColumna.cambiadas.flatMap((t) =>
                      t.cambiadas.filter((c) => c.cambios.length).map((c) => (
                        <li key={`${t.despues.nombre}.${c.despues.nombre}`}><code>{t.despues.nombre}.{c.despues.nombre}</code>: {c.cambios.map((x) => NOMBRE_ATRIBUTO[x]).join(', ')}</li>
                      )),
                    )}
                  </ul>
                </details>
              )}
            </section>
            <section className="bloque">
              <h2>SQL</h2>
              <Codigo sql={m.sql} archivo={`migracion-${vuelta ? 'vuelta' : 'ida'}-${d}.sql`} etiqueta={`Migración para ${d}`} />
            </section>
          </div>
        )}
      </main>

      <Aviso
        clave="migra:descargo:v1"
        nombre="Migra"
        fuenteOficial="la documentación de tu motor de base de datos y una prueba en una copia de tu base"
        especificos={[
          <><strong>Prueba la migración en una copia de tu base antes de correrla en producción, y ten un respaldo.</strong> Migra no ve tus datos: no sabe si hay nulos, repetidos o filas huérfanas.</>,
          <><strong>La lectura de SQL es parcial y los nombres de restricciones a veces se deducen.</strong> Vistas, disparadores, funciones y CHECK no se comparan.</>,
        ]}
      />

      <footer className="pie">
        <p>Migra trabaja en este navegador: tu SQL no se envía a ningún servidor ni se guarda.</p>
        <p>El SQL puede tener errores: <button type="button" className="enlace-descargo" onClick={abrirDescargo}>descargo de responsabilidad</button>. <a href="https://github.com/ChristianIvanDev/migra" rel="noopener" target="_blank">Código en GitHub</a></p>
      </footer>
    </div>
  );
}

function Version({ titulo, ayuda, texto, poner, lectura, abrir }: { titulo: string; ayuda: string; texto: string; poner: (t: string) => void; lectura: Lectura; abrir: (f: File | undefined) => void }) {
  const ignoradas = [...lectura.ignoradas.values()].reduce((a, b) => a + b, 0);
  return (
    <section className="version">
      <div className="version__cabeza">
        <label htmlFor={`sql-${titulo}`}><strong>{titulo}</strong> <span className="tenue">{ayuda}</span></label>
        <label className="boton boton--quieto">
          Abrir .sql
          <input type="file" accept=".sql,text/plain" hidden onChange={(e) => { abrir(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
      </div>
      <textarea id={`sql-${titulo}`} className="version__sql" spellCheck={false} value={texto} maxLength={LIMITE_SQL} onChange={(e) => poner(e.target.value)} placeholder="CREATE TABLE …" />
      <p className="version__nota">
        {plural(lectura.esquema.tablas.length, 'tabla', 'tablas')}
        {lectura.esquema.indices.length ? ` · ${plural(lectura.esquema.indices.length, 'índice', 'índices')}` : ''}
        {ignoradas ? ` · ${plural(ignoradas, 'sentencia ignorada', 'sentencias ignoradas')}` : ''}
      </p>
      {lectura.avisos.length > 0 && (
        <details className="version__avisos">
          <summary>{plural(lectura.avisos.length, 'aviso de lectura', 'avisos de lectura')}</summary>
          <ul>{lectura.avisos.slice(0, 30).map((a, i) => <li key={i}>{a}</li>)}</ul>
        </details>
      )}
    </section>
  );
}

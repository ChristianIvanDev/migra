import { useState, type ReactNode } from 'react';
import { descargar } from '../formato';

const CLAVES = /^(CREATE|TABLE|INDEX|UNIQUE|PRIMARY|KEY|FOREIGN|REFERENCES|CONSTRAINT|NOT|NULL|DEFAULT|ON|DELETE|UPDATE|CASCADE|RESTRICT|SET|NO|ACTION|ALTER|ADD|DROP|COLUMN|MODIFY|RENAME|TO|TYPE|USING|BEGIN|COMMIT|INSERT|INTO|SELECT|FROM|WHERE|IS|PRAGMA|AUTOINCREMENT|AUTO_INCREMENT|ENGINE|CHARSET|GENERATED|BY|AS|IDENTITY)$/;

/** Colorea el SQL con elementos de React, sin insertar HTML. */
function colorear(sql: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(--[^\n]*)|('(?:[^']|'')*')|("(?:[^"]|"")*"|`[^`]*`)|(\b\d+\b)|([A-Za-z_][A-Za-z0-9_]*)|([^A-Za-z0-9_'"`-]+|-)/g;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(sql))) {
    const [t, com, cad, nom, num, pal] = m;
    if (com) out.push(<span key={k++} className="s-com">{t}</span>);
    else if (cad) out.push(<span key={k++} className="s-cad">{t}</span>);
    else if (nom) out.push(<span key={k++} className="s-nom">{t}</span>);
    else if (num) out.push(<span key={k++} className="s-num">{t}</span>);
    else if (pal && CLAVES.test(pal)) out.push(<span key={k++} className="s-pal">{t}</span>);
    else if (pal && /^[A-Z][A-Z0-9_]*$/.test(pal)) out.push(<span key={k++} className="s-tipo">{t}</span>);
    else out.push(t);
  }
  return out;
}

export function Codigo({ sql, archivo, etiqueta }: { sql: string; archivo: string; etiqueta: string }) {
  const [copiado, setCopiado] = useState(false);
  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(sql);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 1600);
    } catch {
      setCopiado(false);
    }
  };
  return (
    <div className="codigo">
      <div className="codigo__acciones">
        <button type="button" className="boton" onClick={copiar}>{copiado ? 'Copiado' : 'Copiar'}</button>
        <button type="button" className="boton boton--quieto" onClick={() => descargar(archivo, sql, 'application/sql')}>Descargar .sql</button>
      </div>
      <pre className="codigo__sql" tabIndex={0} aria-label={etiqueta}>
        <code>{colorear(sql)}</code>
      </pre>
    </div>
  );
}

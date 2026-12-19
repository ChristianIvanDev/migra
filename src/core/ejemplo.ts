/** Dos versiones de una tienda en línea: la que está en producción y la que sigue. */
export const ANTES = `-- Versión actual (en producción)
CREATE TABLE clientes (
  id SERIAL PRIMARY KEY,
  nombre VARCHAR(80) NOT NULL,
  correo VARCHAR(120),
  telefono VARCHAR(20)
);

CREATE TABLE pedidos (
  id SERIAL PRIMARY KEY,
  cliente_id INTEGER NOT NULL REFERENCES clientes (id),
  total NUMERIC(10, 2) NOT NULL DEFAULT 0,
  notas TEXT
);

CREATE TABLE cupones (
  codigo VARCHAR(20) PRIMARY KEY,
  descuento NUMERIC(5, 2)
);

CREATE INDEX idx_pedidos_cliente ON pedidos (cliente_id);
`;

export const DESPUES = `-- Versión nueva
CREATE TABLE clientes (
  id SERIAL PRIMARY KEY,
  nombre VARCHAR(120) NOT NULL,
  email VARCHAR(120) NOT NULL UNIQUE,
  creado TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE pedidos (
  id SERIAL PRIMARY KEY,
  cliente_id INTEGER NOT NULL REFERENCES clientes (id) ON DELETE CASCADE,
  total NUMERIC(12, 2) NOT NULL DEFAULT 0,
  estado VARCHAR(20) NOT NULL DEFAULT 'nuevo'
);

CREATE TABLE envios (
  id SERIAL PRIMARY KEY,
  pedido_id INTEGER NOT NULL REFERENCES pedidos (id),
  guia VARCHAR(40)
);

CREATE INDEX idx_pedidos_cliente ON pedidos (cliente_id);
CREATE INDEX idx_pedidos_estado ON pedidos (estado);
`;

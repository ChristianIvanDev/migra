export const pesos = (x: number) => x.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', minimumFractionDigits: 2 });
export const numero = (x: number) => x.toLocaleString('es-MX', { maximumFractionDigits: 6 });
export const entero = (x: number) => x.toLocaleString('es-MX');

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
export function nombreMes(aaaamm: string): string {
  const [a, m] = aaaamm.split('-');
  const i = Number(m) - 1;
  return MESES[i] ? `${MESES[i]} ${a}` : aaaamm;
}

export function fecha(iso: string): string {
  if (!iso) return '';
  const [d, h] = iso.split('T');
  const [a, m, dia] = d.split('-');
  return `${Number(dia)} ${MESES[Number(m) - 1]?.slice(0, 3) ?? m} ${a}${h ? `, ${h.slice(0, 5)}` : ''}`;
}

export function descargar(nombre: string, datos: Uint8Array | string, tipo: string) {
  const blob = new Blob([typeof datos === 'string' ? datos : new Uint8Array(datos)], { type: tipo });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombre;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const plural = (n: number, uno: string, varios: string) => `${entero(n)} ${n === 1 ? uno : varios}`;

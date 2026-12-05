// CSV para abrir en Excel (configuración regional de Colombia): separador «;», UTF-8 con BOM.
// Inyección de fórmulas: una celda que empiece por = + - @ (también en ancho completo, o con tabulador / salto de línea)
// se antepone con «'», y todos los campos van entre comillas con las comillas internas duplicadas.
const BOM = String.fromCharCode(0xfeff);
const TRIGGERS = ['=', '+', '-', '@', ...[0xff1d, 0xff0b, 0xff0d, 0xff20].map((c) => String.fromCharCode(c))];

const looksLikeFormula = (text) => /^[\t\r\n]/.test(text) || TRIGGERS.includes(text.trimStart().charAt(0));

export function csvCell(value) {
  const text = value == null ? '' : String(value);
  return `"${(looksLikeFormula(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
}

export function toCsv(header, rows) {
  return `${BOM}${[header, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n')}\r\n`;
}

// CSV para abrir en Excel (configuración regional de Colombia): separador «;», UTF-8 con BOM.
// Inyección de fórmulas: una celda que empiece por = + - @ (o tabulador / salto de línea) se antepone con «'»,
// y todos los campos van entre comillas con las comillas internas duplicadas.
const FORMULA = /^[\s]*[=+\-@＝＋－＠]|^[\t\r\n]/;

export function csvCell(value) {
  const text = value == null ? '' : String(value);
  return `"${(FORMULA.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
}

export function toCsv(header, rows) {
  return `﻿${[header, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n')}\r\n`;
}

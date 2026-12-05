import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, toCsv } from '../../src/lib/csv.js';

test('las celdas que parecen fórmulas quedan neutralizadas', () => {
  for (const bad of ['=1+1', '+57300', '-2', '@SUM(A1)', '\t=1', '\r=1', '\n=1', '  =1', '＝1']) {
    assert.ok(csvCell(bad).startsWith(`"'`), JSON.stringify(bad));
  }
  assert.equal(csvCell('Ana = bien'), '"Ana = bien"');
});

test('comillas, separadores, saltos de línea y vacíos no rompen la fila', () => {
  assert.equal(csvCell('di "hola";\nadiós'), '"di ""hola"";\nadiós"');
  assert.equal(csvCell(null), '""');
  assert.equal(toCsv(['a', 'b'], [[1, 'x;y']]), '﻿"a";"b"\r\n"1";"x;y"\r\n');
});

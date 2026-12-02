import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  codificarPeriodo,
  contenidoCanonico,
  generarCodigo,
  informeRefDe,
} from "../src/lib/declaraciones.js";

// Funciones puras de las declaraciones: no tocan la base.

describe("codificarPeriodo", () => {
  it("codifica cada tipo como AAAA*100+NN", () => {
    assert.deepEqual(codificarPeriodo("anual", 2026, 0), { periodo: 202600, texto: "Año 2026" });
    assert.deepEqual(codificarPeriodo("mensual", 2026, 9), { periodo: 202609, texto: "Setiembre 2026" });
    assert.deepEqual(codificarPeriodo("trimestral", 2026, 4), { periodo: 202624, texto: "4.º trimestre 2026" });
    assert.deepEqual(codificarPeriodo("semestral", 2027, 1), { periodo: 202731, texto: "1.er semestre 2027" });
  });

  it("los periodos de un mismo anio quedan ordenados y no chocan entre tipos", () => {
    const todos = [
      codificarPeriodo("anual", 2026, 0).periodo,
      ...Array.from({ length: 12 }, (_, i) => codificarPeriodo("mensual", 2026, i + 1).periodo),
      ...Array.from({ length: 4 }, (_, i) => codificarPeriodo("trimestral", 2026, i + 1).periodo),
      ...Array.from({ length: 2 }, (_, i) => codificarPeriodo("semestral", 2026, i + 1).periodo),
    ];
    assert.equal(new Set(todos).size, todos.length);
    assert.ok(todos.every((p) => p >= 202600 && p < 202700));
  });

  it("rechaza numeros fuera de rango y anios absurdos", () => {
    assert.throws(() => codificarPeriodo("mensual", 2026, 13), /Mes/);
    assert.throws(() => codificarPeriodo("mensual", 2026, 0), /Mes/);
    assert.throws(() => codificarPeriodo("trimestral", 2026, 5), /Trimestre/);
    assert.throws(() => codificarPeriodo("semestral", 2026, 3), /Semestre/);
    assert.throws(() => codificarPeriodo("anual", 1999, 0), /Año/);
    assert.throws(() => codificarPeriodo("anual", 2026.5, 0), /Año/);
  });
});

describe("generarCodigo", () => {
  it("tiene la forma VV-XXXX-XXXX que acepta /verificar", () => {
    for (let i = 0; i < 500; i++) {
      assert.match(generarCodigo(), /^VV-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    }
  });

  it("no usa caracteres que se confunden al copiar a mano (0, O, 1, I, L)", () => {
    const cuerpo = Array.from({ length: 500 }, () => generarCodigo().slice(3)).join("");
    assert.doesNotMatch(cuerpo, /[01OIL]/);
  });
});

describe("contenidoCanonico e informeRefDe", () => {
  const datos = {
    codigo: "VV-ABCD-EFGH",
    wallet: "0x2D7aEF7feAF64de2290bd75bf1Be0E2f8E4B9485",
    razonSocial: "Empresa S.A.",
    cedulaJuridica: "3-101-000000",
    material: "Plastico" as const,
    cantidadKg: "9506",
    periodo: 202600,
    periodoTexto: "Año 2026",
    entidadDestino: "Ministerio de Salud",
    referencia: "INF-1",
    descripcion: null,
    creadaEn: "2026-11-25T03:00:00.000Z",
  };

  // Formato publico: cualquiera que tenga una constancia reconstruye este texto byte a byte y
  // compara su keccak256 con el informeRef grabado on-chain. Si este test falla, se rompio la
  // verificacion independiente de las constancias futuras: no "arreglar" el valor esperado sin
  // subir la version del formato.
  it("produce exactamente el JSON documentado (orden de claves fijo, version 1)", () => {
    assert.equal(
      contenidoCanonico(datos),
      '{"version":1,"plataforma":"valorverde.org","codigo":"VV-ABCD-EFGH",' +
        '"wallet":"0x2D7aEF7feAF64de2290bd75bf1Be0E2f8E4B9485","razonSocial":"Empresa S.A.",' +
        '"cedulaJuridica":"3-101-000000","material":"Plastico","cantidadKg":"9506","periodo":202600,' +
        '"periodoTexto":"Año 2026","entidadDestino":"Ministerio de Salud","referencia":"INF-1",' +
        '"descripcion":null,"creadaEn":"2026-11-25T03:00:00.000Z"}',
    );
  });

  it("la huella es keccak256 del texto en UTF-8", () => {
    assert.equal(
      informeRefDe(contenidoCanonico(datos)),
      "0xeeef725a03e4b8163e14761878121aeec4c3efcbe3794c1774ce98d910a67c58",
    );
  });

  it("no depende del orden en que llegan los datos, y cualquier cambio cambia la huella", () => {
    const desordenado = Object.fromEntries(Object.entries(datos).reverse()) as typeof datos;
    assert.equal(contenidoCanonico(desordenado), contenidoCanonico(datos));
    assert.notEqual(
      informeRefDe(contenidoCanonico({ ...datos, cantidadKg: "9507" })),
      informeRefDe(contenidoCanonico(datos)),
    );
  });
});

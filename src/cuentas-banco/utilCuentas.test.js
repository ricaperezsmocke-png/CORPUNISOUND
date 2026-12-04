import { test } from "node:test";
import assert from "node:assert/strict";
import * as util from "./utilCuentas.js";

const cuenta = { nombre: "BBVA Ocosingo", banco: "BBVA", ultimos4: "1234", nota: "" };
const leer = (tipo, descripcion, origen = "cuenta") => util.descripcionLegible({ origen, tipo, descripcion });
const editar = (antes, despues) => leer("edicion", `${JSON.stringify(antes)} → ${JSON.stringify(despues)}`);

test("edición de activa muestra sí y no, solo el campo cambiado", () => {
  assert.equal(editar({ ...cuenta, activa: true }, { ...cuenta, activa: false }), "Activa: sí → no");
});

test("edición de nombre y nota vacía conserva acentos", () => {
  const antes = { ...cuenta, nota: "Uso de sucursal", activa: true };
  const despues = { ...cuenta, nombre: "BBVA Centro", activa: true };
  assert.equal(editar(antes, despues), "Nombre: BBVA Ocosingo → BBVA Centro; Nota: Uso de sucursal → (vacío)");
});

test("creación sin nota", () => {
  assert.equal(leer("creacion", `Cuenta creada: ${JSON.stringify(cuenta)}`), "Cuenta creada: BBVA Ocosingo, BBVA •• 1234");
});

test("creación con nota", () => {
  const descripcion = `Cuenta creada: ${JSON.stringify({ ...cuenta, nota: "Sólo depósitos" })}`;
  assert.equal(leer("creacion", descripcion), "Cuenta creada: BBVA Ocosingo, BBVA •• 1234 — Nota: Sólo depósitos");
});

test("JSON roto devuelve exactamente el original", () => {
  for (const [tipo, descripcion] of [["creacion", 'Cuenta creada: {"nombre":'], ["edicion", '{"activa":true} → {roto}']]) {
    assert.equal(leer(tipo, descripcion), descripcion);
  }
});

test("saldo inicial y demás orígenes se conservan", () => {
  const descripcion = "Saldo inicial: $1,000.00 al 2026-12-01";
  assert.equal(leer("saldo_inicial", descripcion), descripcion);
  for (const origen of ["movimiento", "deposito", "saldo_banco"]) {
    for (const tipo of ["creacion", "cancelacion", "folio_sin_usar", "cuenta"]) {
      const texto = `Cuenta creada: ${JSON.stringify(cuenta)}`;
      assert.equal(leer(tipo, texto, origen), texto);
    }
  }
});

test("formas inesperadas y campos desconocidos no esconden texto", () => {
  for (const texto of ["null", "[]", "{}", JSON.stringify({ ...cuenta, extra: "conservar" }), JSON.stringify({ ...cuenta, nota: null })]) {
    const descripcion = `Cuenta creada: ${texto}`;
    assert.equal(leer("creacion", descripcion), descripcion);
    const edicion = `${texto} → ${JSON.stringify({ ...cuenta, activa: false })}`;
    assert.equal(leer("edicion", edicion), edicion);
  }
});

test("banco, terminación y texto vacío se etiquetan", () => {
  assert.equal(editar(cuenta, { ...cuenta, banco: "", ultimos4: "9876" }), "Banco: BBVA → (vacío); Últimos 4 dígitos: 1234 → 9876");
});

test("sin cambios conserva el original y una flecha dentro de la nota se respeta", () => {
  const descripcion = `${JSON.stringify(cuenta)} → ${JSON.stringify(cuenta)}`;
  assert.equal(leer("edicion", descripcion), descripcion);
  assert.equal(editar(cuenta, { ...cuenta, nota: "Caja → banco" }), "Nota: (vacío) → Caja → banco");
});

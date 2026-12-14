/**
 * roles.js — Roles del sistema: cada uno es un nombre + una lista de
 * permisos (claves de permisosCatalogo.js) + una lista de módulos
 * habilitados (los "puntos verdes" en la pantalla de SICAR).
 */

const { PERMISOS, MODULOS_SISTEMA, PERMISOS_SIN_ALTA_AUTOMATICA } = require("./permisosCatalogo");

function siguienteId(lista) {
  return lista.length ? Math.max(...lista.map((x) => x.id)) + 1 : 1;
}

function listarRoles(DB) {
  return DB.admin.roles;
}

function obtenerRol(DB, id) {
  const rol = DB.admin.roles.find((r) => r.id === Number(id));
  if (!rol) throw new Error("Rol no encontrado");
  return rol;
}

function permisosDeRol(DB, rolId) {
  const rol = DB.admin.roles.find((r) => r.id === Number(rolId));
  return rol ? rol.permisos : [];
}

function crearRol(DB, datos) {
  if (!datos.nombre || !datos.nombre.trim()) throw new Error("El nombre del rol es obligatorio");
  const nuevo = {
    id: siguienteId(DB.admin.roles),
    nombre: datos.nombre.trim(),
    permisos: Array.isArray(datos.permisos) ? datos.permisos : [],
    modulos: Array.isArray(datos.modulos) ? datos.modulos : [],
  };
  DB.admin.roles.push(nuevo);
  return nuevo;
}

function actualizarRol(DB, id, datos) {
  const idx = DB.admin.roles.findIndex((r) => r.id === Number(id));
  if (idx === -1) throw new Error("Rol no encontrado");
  DB.admin.roles[idx] = {
    ...DB.admin.roles[idx],
    nombre: datos.nombre ?? DB.admin.roles[idx].nombre,
    permisos: Array.isArray(datos.permisos) ? datos.permisos : DB.admin.roles[idx].permisos,
    modulos: Array.isArray(datos.modulos) ? datos.modulos : DB.admin.roles[idx].modulos,
  };
  return DB.admin.roles[idx];
}

function eliminarRol(DB, id) {
  const enUso = DB.admin.usuarios.some((u) => u.rol_id === Number(id));
  if (enUso) throw new Error("No se puede eliminar: hay personal asignado a este rol");
  DB.admin.roles = DB.admin.roles.filter((r) => r.id !== Number(id));
}

function clonarRol(DB, id, nuevoNombre) {
  const original = obtenerRol(DB, id);
  return crearRol(DB, { nombre: nuevoNombre || `${original.nombre} (copia)`, permisos: original.permisos, modulos: original.modulos });
}

function sembrarRolesIniciales(DB) {
  if (DB.admin.roles.length > 0) return;
  const todasLasClaves = PERMISOS.map((p) => p.clave).filter((clave) => !PERMISOS_SIN_ALTA_AUTOMATICA.includes(clave));
  const todosLosModulos = MODULOS_SISTEMA.map((m) => m.id);
  crearRol(DB, { nombre: "Administrador", permisos: todasLasClaves, modulos: todosLosModulos });
  crearRol(DB, {
    nombre: "Gerente de sucursal",
    // Los módulos nuevos no deben llegar al Gerente por el patrón histórico
    // de "todos menos cuatro". Radar se concede después, explícitamente, desde
    // Roles y Personal. El Administrador sí se reconcilia contra el catálogo.
    permisos: todasLasClaves.filter((c) =>
      !c.endsWith("_sicar") &&
      c !== "eliminar_producto" &&
      c !== "administrar_roles" &&
      c !== "dar_alta_personal" &&
      c !== "ver_todas_las_sucursales" &&
      // Abrir tiendas es solo del Administrador (decision de Victor, 2026-09-28).
      c !== "administrar_sucursales" &&
      // Quien fija la meta no puede ser quien declara si se cumplio: el cierre
      // del mes de objetivos se concede aparte (decision de Victor, 2026-09-13).
      c !== "cerrar_mes_objetivos" &&
      // Las metas personalizadas las crea y sella solo el Administrador (decision de Victor, 2026-10-08).
      c !== "administrar_metas_personalizadas" &&
      // Gastar monedero ajeno se concede a mano, nunca por el patrón "todos menos" (2026-10-27).
      c !== "aplicar_monedero" &&
      c !== "autorizar_monedero" &&
      !["ver_radar_demanda", "registrar_demanda", "dar_seguimiento_demanda", "cerrar_demanda", "ver_resumen_demanda"].includes(c)
    ),
    modulos: ["pos", "corte", "inventario", "crm"],
  });
  crearRol(DB, {
    nombre: "Cajero",
    permisos: [
      "buscar_articulos", "cambiar_cliente", "cambiar_vendedor", "cambiar_tipo_documento",
      "cerrar_venta", "cargar_cotizacion", "poner_ticket_en_espera", "imprimir_ultimo_documento",
      "crear_cliente", "cambiar_estado_cliente", "registrar_contacto_cliente",
      "ver_lista_ventas", "mostrar_detalle_venta", "usar_asistente_ia",
      "realizar_corte_caja",
      // Ver SU objetivo de venta y SUS tareas. Mismo criterio que
      // usar_asistente_ia: es una herramienta de su propio trabajo diario.
      // NO se incluye editar_objetivos_venta: nadie se fija su propia meta.
      "usar_gerente_ventas",
    ],
    modulos: ["pos", "corte", "crm"],
  });
}

/**
 * Reconciliación del rol "Administrador" contra el catálogo actual.
 *
 * sembrarRolesIniciales solo corre cuando DB.admin.roles está vacío; en
 * cualquier instancia con datos ya persistidos en SQLite (como producción),
 * los roles restaurados son un snapshot congelado del catálogo de cuando se
 * sembraron. Al agregar un módulo nuevo (ej. "ml") o un permiso nuevo (ej.
 * realizar_traspasos, recibir_compra), ni siquiera el Administrador los
 * recibía, y los botones desaparecían para todos.
 *
 * Esta función se aplica siempre, después de la restauración, para garantizar
 * que el Administrador tenga TODOS los módulos y los permisos de alta automática
 * del catálogo (unión, sin duplicar, sin quitar nada, incluidos los asignados a mano).
 * Los demás roles (Gerente, Cajero,
 * personalizados) NO se tocan: agregarles permisos nuevos automáticamente
 * sería una escalación de privilegio silenciosa — el admin los ajusta a mano
 * desde Roles y Personal. Es idempotente: correrla varias veces da lo mismo.
 */
function reconciliarRoles(DB) {
  const admin = DB.admin.roles.find((r) => r.nombre === "Administrador");
  if (!admin) return;
  const automaticos = PERMISOS.map((p) => p.clave).filter((clave) => !PERMISOS_SIN_ALTA_AUTOMATICA.includes(clave));
  admin.permisos = [...new Set([...admin.permisos, ...automaticos])];
  admin.modulos = [...new Set([...admin.modulos, ...MODULOS_SISTEMA.map((m) => m.id)])];
}

module.exports = { listarRoles, obtenerRol, permisosDeRol, crearRol, actualizarRol, eliminarRol, clonarRol, sembrarRolesIniciales, reconciliarRoles };

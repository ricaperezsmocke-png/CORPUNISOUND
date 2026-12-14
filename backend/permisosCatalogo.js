/**
 * permisosCatalogo.js — Catálogo fijo de permisos disponibles en el sistema.
 *
 * Las etiquetas están tomadas directamente de la pantalla de Roles de SICAR
 * que compartiste, para que el personal que ya conoce SICAR no tenga que
 * aprender nombres nuevos.
 *
 * `implementado: true` = el Punto de Venta ya respeta este permiso de verdad
 * (oculta/deshabilita el botón correspondiente).
 * `implementado: false` = el permiso existe y se puede asignar, pero el
 * módulo correspondiente todavía no está construido — se deja aquí para que
 * la pantalla de Roles ya esté completa y no haya que rediseñarla después.
 */

const PERMISOS = [
  { clave: "administrar_llaves_sicar", etiqueta: "Administrar llaves SICAR", modulo: "sicar", implementado: true },
  { clave: "ver_sincronizacion_sicar", etiqueta: "Ver sincronización SICAR", modulo: "sicar", implementado: true },
  { clave: "resolver_vinculos_sicar", etiqueta: "Resolver vínculos SICAR", modulo: "sicar", implementado: true },
  { clave: "ver_clientes_sicar", etiqueta: "Ver clientes SICAR", modulo: "sicar", implementado: true },
  { clave: "autorizar_cancelaciones", etiqueta: "Autorizar cancelaciones de venta", modulo: "pos", implementado: true },
  // Gastar el saldo de monedero de un cliente: quien cobra necesita el primero
  // y OTRA persona teclea su contraseña con el segundo (decisión de Victor, 2026-10-27).
  { clave: "aplicar_monedero", etiqueta: "Aplicar monedero de un cliente", modulo: "pos", implementado: true },
  { clave: "autorizar_monedero", etiqueta: "Autorizar uso de monedero", modulo: "pos", implementado: true },
  // ---- Punto de Venta ----
  { clave: "abrir_cajon_dinero", etiqueta: "Abrir Cajón de Dinero", modulo: "pos", implementado: true },
  { clave: "agregar_articulo_rapido", etiqueta: "Agregar Artículo Rápido", modulo: "pos", implementado: true },
  { clave: "agregar_nota_credito_venta", etiqueta: "Agregar Nota de Crédito a la Venta", modulo: "pos", implementado: true },
  { clave: "aplicar_abonos_clientes", etiqueta: "Aplicar Abonos a Clientes", modulo: "pos", implementado: false },
  { clave: "aplicar_descuentos_articulos_venta", etiqueta: "Aplicar Descuentos a Artículos de la Venta", modulo: "pos", implementado: true },
  { clave: "buscar_articulos", etiqueta: "Buscar Artículos", modulo: "pos", implementado: true },
  { clave: "cambiar_cliente", etiqueta: "Cambiar Cliente", modulo: "pos", implementado: true },
  { clave: "cambiar_moneda_venta", etiqueta: "Cambiar Moneda en Venta", modulo: "pos", implementado: false },
  { clave: "cambiar_numero_precio", etiqueta: "Cambiar Número de Precio", modulo: "pos", implementado: true },
  { clave: "cambiar_tipo_documento", etiqueta: "Cambiar Tipo de Documento", modulo: "pos", implementado: true },
  { clave: "cambiar_vendedor", etiqueta: "Cambiar Vendedor", modulo: "pos", implementado: true },
  { clave: "cargar_cotizacion", etiqueta: "Cargar Cotización", modulo: "pos", implementado: true },
  { clave: "cerrar_venta", etiqueta: "Cerrar Venta", modulo: "pos", implementado: true },
  { clave: "cerrar_venta_masiva_credito", etiqueta: "Cerrar Venta Masiva a Crédito", modulo: "pos", implementado: false },
  { clave: "checador_precios", etiqueta: "Checador de Precios", modulo: "pos", implementado: false },
  { clave: "editar_caracteristicas_articulo_venta", etiqueta: "Editar Características en Venta", modulo: "pos", implementado: false },
  { clave: "editar_descripcion_venta", etiqueta: "Editar Descripción en Venta", modulo: "pos", implementado: false },
  { clave: "imprimir_ultimo_documento", etiqueta: "Imprimir Último Documento", modulo: "pos", implementado: false },
  { clave: "modificar_fecha_venta", etiqueta: "Modificar Fecha de Venta", modulo: "pos", implementado: false },
  { clave: "poner_ticket_en_espera", etiqueta: "Poner Ticket en Espera", modulo: "pos", implementado: true },
  { clave: "cancelar_ticket", etiqueta: "Cancelar Ticket", modulo: "pos", implementado: true },

  // ---- Consultas de Ventas (calcado de la pantalla de Roles de SICAR) ----
  { clave: "ver_lista_ventas", etiqueta: "Recargar/Ver Lista de Ventas", modulo: "pos", implementado: true },
  { clave: "mostrar_detalle_venta", etiqueta: "Mostrar el Detalle de la Venta", modulo: "pos", implementado: true },
  { clave: "cancelar_ventas", etiqueta: "Cancelar Ventas", modulo: "pos", implementado: true },
  { clave: "cambiar_caja_venta", etiqueta: "Cambiar Caja de una Venta", modulo: "pos", implementado: true },
  { clave: "exportar_ventas", etiqueta: "Exportar Factura(s)", modulo: "pos", implementado: true },
  { clave: "imprimir_ventas", etiqueta: "Imprimir Ventas", modulo: "pos", implementado: true },
  { clave: "aplicar_abonos_clientes_venta", etiqueta: "Aplicar Abonos a Clientes", modulo: "pos", implementado: false },
  { clave: "consultar_estado_cfdi", etiqueta: "Consultar Estado de Facturas CFDI", modulo: "pos", implementado: false },
  { clave: "editar_parametros_cancelacion", etiqueta: "Editar Parámetros de Cancelación de Documentos", modulo: "pos", implementado: false },
  { clave: "enviar_factura_email", etiqueta: "Enviar Factura por eMail", modulo: "pos", implementado: false },
  { clave: "liberar_sicar_pago", etiqueta: "Liberar SICAR Pago", modulo: "pos", implementado: false },
  { clave: "modificar_comentario_venta", etiqueta: "Modificar Comentario de Venta", modulo: "pos", implementado: false },
  { clave: "modificar_vendedor_venta", etiqueta: "Modificar Vendedor (de una venta ya cerrada)", modulo: "pos", implementado: false },
  { clave: "mostrar_ventas_todos_vendedores", etiqueta: "Mostrar Ventas de todos los Usuarios/Vendedores", modulo: "pos", implementado: false },
  { clave: "mostrar_acuse_cancelacion_cfdi", etiqueta: "Mostrar el Acuse de Cancelación de la Factura CFDI", modulo: "pos", implementado: false },
  { clave: "mostrar_documentos_origen_factura", etiqueta: "Mostrar los Documentos a partir de los cuales se Generó la Factura", modulo: "pos", implementado: false },
  { clave: "cancelar_sin_autenticacion", etiqueta: "Permitir Cancelar Ventas sin Autenticación de Usuario con Privilegios", modulo: "pos", implementado: false },
  { clave: "ver_xml_cfdi", etiqueta: "Ver XML del CFDI", modulo: "pos", implementado: false },
  { clave: "editar_configuracion_pos", etiqueta: "Editar Configuración del Punto de Venta", modulo: "pos", implementado: true },
  { clave: "gestionar_apartados", etiqueta: "Gestionar Apartados", modulo: "pos", implementado: true },

  // ---- Corte de Caja ----
  { clave: "realizar_corte_caja", etiqueta: "Realizar Corte de Caja", modulo: "corte", implementado: true },
  { clave: "ver_historial_cortes", etiqueta: "Ver Historial de Cortes de Caja", modulo: "corte", implementado: true },
  { clave: "ver_montos_corte", etiqueta: "Ver Montos Calculados en el Corte de Caja", modulo: "corte", implementado: true },
  { clave: "registrar_propina", etiqueta: "Registrar Propina (restaurante)", modulo: "pos", implementado: false },

  // ---- Inventario y Productos ----
  { clave: "ver_resurtido", etiqueta: "Ver Resurtido", modulo: "inventario", implementado: true },
  { clave: "corregir_minimos_resurtido", etiqueta: "Corregir Mínimos de Resurtido", modulo: "inventario", implementado: true },
  { clave: "configurar_resurtido", etiqueta: "Configurar Resurtido", modulo: "inventario", implementado: true },
  { clave: "dar_visto_bueno_resurtido", etiqueta: "Dar Visto Bueno a Resurtido", modulo: "inventario", implementado: true },
  { clave: "aprobar_pedido_resurtido", etiqueta: "Aprobar Pedido de Resurtido", modulo: "inventario", implementado: true },
  { clave: "crear_producto", etiqueta: "Agregar Artículo", modulo: "inventario", implementado: true },
  { clave: "editar_producto", etiqueta: "Editar Artículo", modulo: "inventario", implementado: true },
  { clave: "eliminar_producto", etiqueta: "Eliminar Artículo", modulo: "inventario", implementado: true },
  { clave: "clonar_producto", etiqueta: "Clonar Artículo", modulo: "inventario", implementado: true },
  { clave: "ajustar_existencia", etiqueta: "Ajustar Inventario", modulo: "inventario", implementado: true },
  { clave: "ver_existencias_sicar", etiqueta: "Ver Existencias SICAR", modulo: "inventario", implementado: true },
  { clave: "realizar_traspasos", etiqueta: "Realizar Traspasos entre Sucursales", modulo: "inventario", implementado: true },
  { clave: "recibir_compra", etiqueta: "Recibir Compras a Proveedor", modulo: "inventario", implementado: true },
  { clave: "ver_traspasos_sicar", etiqueta: "Ver Traspasos SICAR", modulo: "inventario", implementado: true },
  { clave: "ver_facturas_por_llegar", etiqueta: "Ver Facturas por Llegar", modulo: "inventario", implementado: true },
  { clave: "registrar_facturas_por_llegar", etiqueta: "Registrar Facturas por Llegar", modulo: "inventario", implementado: true },
  { clave: "conciliar_facturas", etiqueta: "Conciliar Facturas con Compras", modulo: "inventario", implementado: true },
  { clave: "ver_seguimiento_facturas", etiqueta: "Ver Seguimiento de Facturas CEDIS", modulo: "inventario", implementado: true },
  { clave: "gestionar_seguimiento_facturas", etiqueta: "Gestionar Seguimiento de Facturas CEDIS", modulo: "inventario", implementado: true },
  { clave: "gestionar_garantias", etiqueta: "Gestionar Garantías", modulo: "inventario", implementado: true },
  { clave: "migrar_datos", etiqueta: "Migrar Datos (Importar/Exportar)", modulo: "inventario", implementado: true },
  { clave: "ver_predicciones", etiqueta: "Ver Predicciones de Demanda", modulo: "inventario", implementado: true },

  // ---- Clientes (dentro de CRM / catálogo de clientes) ----
  { clave: "crear_cliente", etiqueta: "Agregar Cliente", modulo: "crm", implementado: true },
  { clave: "editar_cliente", etiqueta: "Editar Cliente", modulo: "crm", implementado: false },
  { clave: "cambiar_estado_cliente", etiqueta: "Cambiar Estado de Pipeline", modulo: "crm", implementado: true },
  { clave: "marcar_cuenta_interna", etiqueta: "Marcar cuenta interna", modulo: "crm", implementado: true },
  { clave: "registrar_contacto_cliente", etiqueta: "Registrar Contacto con Cliente", modulo: "crm", implementado: true },
  { clave: "enviar_campana_masiva", etiqueta: "Enviar Campaña Masiva", modulo: "crm", implementado: true },
  // ---- Bandeja de clientes (WhatsApp, Messenger, Instagram): spec 2026-10-18 ----
  { clave: "ver_bandeja", etiqueta: "Ver bandeja de mensajes", modulo: "crm", implementado: true },
  { clave: "responder_mensajes", etiqueta: "Responder y tomar conversaciones", modulo: "crm", implementado: true },
  { clave: "ver_todas_conversaciones", etiqueta: "Ver conversaciones de todos los vendedores", modulo: "crm", implementado: true },
  { clave: "reasignar_conversaciones", etiqueta: "Cambiar el responsable de un cliente", modulo: "crm", implementado: true },
  { clave: "traspasar_cartera", etiqueta: "Traspasar la cartera de un vendedor", modulo: "crm", implementado: true },
  { clave: "ligar_identidades", etiqueta: "Identificar contactos de la bandeja", modulo: "crm", implementado: true },
  { clave: "conectar_canales_mensajes", etiqueta: "Conectar canales de mensajes", modulo: "crm", implementado: true },
  // Supervisión de tiendas (spec 2026-10-22 F2): visita mensual con checklist y fallas con paso a paso.
  { clave: "realizar_visitas_tienda", etiqueta: "Realizar visitas a tienda", modulo: "supervision", implementado: true },
  { clave: "administrar_checklist_visitas", etiqueta: "Editar el checklist de visitas", modulo: "supervision", implementado: true },
  { clave: "atender_fallas_visita", etiqueta: "Atender fallas de la visita", modulo: "supervision", implementado: true },
  { clave: "ver_supervision", etiqueta: "Ver visitas y fallas de tiendas", modulo: "supervision", implementado: true },

  // ---- Gerencia de Ventas (objetivos y tareas del vendedor) ----
  // Van en el módulo `pos` a propósito: es la misma pantalla de trabajo de la
  // cajera/vendedora, no un módulo administrativo aparte.
  { clave: "usar_gerente_ventas", etiqueta: "Ver Mi Objetivo de Venta", modulo: "pos", implementado: true },
  // Fijar metas y ligar cuentas a vendedores es una decisión de jefatura: no la
  // toma quien va a ser medido por ella.
  { clave: "editar_objetivos_venta", etiqueta: "Fijar Objetivos de Venta del Personal", modulo: "pos", implementado: true },
  { clave: "cerrar_mes_objetivos", etiqueta: "Cerrar y Rectificar el Mes de Objetivos", modulo: "pos", implementado: true },
  // Metas personalizadas (KPIs/OKRs). Crearlas es solo del Administrador (decisión de Victor 2026-10-08);
  // anular capturas ajenas es revisión de jefatura y queda a nombre de quien anula.
  { clave: "administrar_metas_personalizadas", etiqueta: "Crear y Sellar Metas Personalizadas (KPIs/OKRs)", modulo: "pos", implementado: true },
  { clave: "anular_capturas_metas", etiqueta: "Anular Capturas de Metas del Personal", modulo: "pos", implementado: true },
  // Cinco caminos (spec 2026-10-24): ver el tablero semanal de la tienda es aparte de cambiar qué categorías
  // son instrumento o accesorio (y el manual de tácticas), porque eso mueve un número del tablero.
  { clave: "ver_cinco_caminos", etiqueta: "Ver Tablero de los Cinco Caminos", modulo: "pos", implementado: true },
  { clave: "administrar_manual_tacticas", etiqueta: "Administrar Manual de Tácticas y Categorías", modulo: "pos", implementado: true },
  // Junta del lunes: verla es ver_cinco_caminos; crear compromisos, marcarlos y dar la junta por hecha es de quien la dirige.
  { clave: "marcar_junta_cinco_caminos", etiqueta: "Registrar Compromisos y Junta del Lunes (Cinco Caminos)", modulo: "pos", implementado: true },
  // Dar de alta/editar el catalogo de quien vende. Permiso propio y no
  // prestado de dar_alta_personal: son cosas distintas -- un vendedor es un
  // renglon del catalogo de ventas, una cuenta es un acceso al sistema.
  { clave: "administrar_vendedores", etiqueta: "Administrar Catálogo de Vendedores", modulo: "pos", implementado: true },

  // ---- Administración ----
  { clave: "administrar_roles", etiqueta: "Administrar Roles y Personal", modulo: "admin", implementado: true },
  { clave: "administrar_sucursales", etiqueta: "Dar de Alta Tiendas", modulo: "admin", implementado: true },
  { clave: "dar_alta_personal", etiqueta: "Dar de Alta Personal", modulo: "admin", implementado: true },
  { clave: "activar_pantallas_caja", etiqueta: "Encender y Apagar Pantallas de Caja", modulo: "admin", implementado: true },
  { clave: "usar_asistente_ia", etiqueta: "Usar el Asistente de IA del Inicio", modulo: "admin", implementado: true },
  { clave: "ver_todas_las_sucursales", etiqueta: "Ver Todas las Sucursales", modulo: "admin", implementado: true },
  { clave: "conectar_cuenta_drive", etiqueta: "Conectar / Desconectar Google Drive", modulo: "admin", implementado: true },
  { clave: "gestionar_expedientes", etiqueta: "Gestionar Expedientes de Personal (Google Drive)", modulo: "admin", implementado: true },
  // Auditoría de los cortes que cerró SICAR. Ver no da para cambiar a quién se le atribuye una diferencia:
  // asignar el nombre de un usuario SICAR va con permiso propio y deja historial.
  { clave: "ver_cortes_sicar", etiqueta: "Ver Cortes de Caja SICAR", modulo: "admin", implementado: true },
  { clave: "asignar_cajeros_sicar", etiqueta: "Asignar Nombres al Personal de SICAR", modulo: "admin", implementado: true },

  // ---- MercadoLibre ----
  { clave: "gestionar_publicaciones_ml", etiqueta: "Publicar y Editar en MercadoLibre", modulo: "ml", implementado: true },
  { clave: "importar_ordenes_ml",        etiqueta: "Importar Órdenes de MercadoLibre",  modulo: "ml", implementado: true },
  { clave: "conectar_cuenta_ml",         etiqueta: "Conectar / Desconectar Cuenta ML",  modulo: "ml", implementado: true },

  // ---- Reportes ----
  { clave: "ver_reportes", etiqueta: "Ver Reportes de Sistema", modulo: "reportes", implementado: true },

  // ---- Gastos ----
  { clave: "registrar_gasto_fuera_de_caja", etiqueta: "Registrar Gasto Fuera de Caja (otra tienda o fecha pasada)", modulo: "gastos", implementado: true },
  { clave: "ver_gastos", etiqueta: "Ver Gastos", modulo: "gastos", implementado: true },
  { clave: "registrar_gastos", etiqueta: "Registrar Gasto", modulo: "gastos", implementado: true },
  { clave: "cancelar_gastos", etiqueta: "Cancelar Gastos", modulo: "gastos", implementado: true },
  { clave: "registrar_gasto_caja_fuerte", etiqueta: "Registrar Gasto Pagado desde la Caja Fuerte", modulo: "gastos", implementado: true },
  { clave: "administrar_categorias_gastos", etiqueta: "Administrar Categorías de Gastos", modulo: "gastos", implementado: true },

  // ---- Estado de Cuenta (cuenta común entre sucursales) ----
  { clave: "ver_estado_cuenta", etiqueta: "Ver Estado de Cuenta", modulo: "cuenta_comun", implementado: true },
  { clave: "registrar_depositos", etiqueta: "Registrar Depósito", modulo: "cuenta_comun", implementado: true },
  { clave: "cancelar_depositos", etiqueta: "Cancelar Depósito", modulo: "cuenta_comun", implementado: true },

  // ---- Tablero del Negocio y Cuentas ----
  { clave: "cerrar_gastos_mes", etiqueta: "Cerrar y Reabrir Gastos del Mes", modulo: "tablero_negocio", implementado: true },
  { clave: "ver_tablero_negocio", etiqueta: "Ver Tablero del Negocio", modulo: "tablero_negocio", implementado: true },
  { clave: "registrar_movimientos_cuenta", etiqueta: "Registrar Movimientos de Cuenta", modulo: "tablero_negocio", implementado: true },
  { clave: "cancelar_movimientos_cuenta", etiqueta: "Cancelar Movimientos de Cuenta", modulo: "tablero_negocio", implementado: true },
  { clave: "capturar_saldo_banco", etiqueta: "Capturar Saldo de Banco", modulo: "tablero_negocio", implementado: true },
  { clave: "administrar_cuentas", etiqueta: "Administrar Cuentas", modulo: "tablero_negocio", implementado: true },

  // ---- Respaldos y punto de restauración ----
  { clave: "ver_respaldos",      etiqueta: "Ver Respaldos",       modulo: "respaldos", implementado: true },
  // "Respaldar ahora" ESCRIBE (registra una copia y sube un archivo con toda la
  // empresa a Drive), así que no puede ir con el permiso de VER. Regla del
  // proyecto: cada botón con su permiso propio, nunca uno prestado.
  { clave: "crear_respaldo",     etiqueta: "Respaldar Ahora",     modulo: "respaldos", implementado: true },
  { clave: "restaurar_respaldo", etiqueta: "Restaurar Respaldo",  modulo: "respaldos", implementado: true },

  // ---- Radar de Demanda ----
  { clave: "ver_radar_demanda", etiqueta: "Ver Radar de Demanda", modulo: "radar_demanda", implementado: true },
  { clave: "registrar_demanda", etiqueta: "Registrar Demanda", modulo: "radar_demanda", implementado: true },
  { clave: "dar_seguimiento_demanda", etiqueta: "Dar Seguimiento a Demanda", modulo: "radar_demanda", implementado: true },
  { clave: "cerrar_demanda", etiqueta: "Cerrar Demanda", modulo: "radar_demanda", implementado: true },
  { clave: "ver_resumen_demanda", etiqueta: "Ver Resumen de Demanda", modulo: "radar_demanda", implementado: true },
  // Marcar una fila de Compras como "ya lo pedí" la silencia tres semanas. No
  // mueve dinero ni inventario, pero cambia lo que el sistema recomienda
  // comprar: va con permiso propio, no prestado de ver o registrar demanda.
  { clave: "marcar_pedido_proveedor", etiqueta: "Marcar Pedido al Proveedor", modulo: "radar_demanda", implementado: true },
  // ---- Venta en línea (Entrega 1, 2026-11-29) ----
  // Autorizar exige ADEMÁS ser la cuenta de Victor, verificada en el servidor: el rol Administrador recibe este permiso
  // solo, así que el permiso por sí mismo nunca basta (decisión de Victor).
  { clave: "ver_venta_en_linea", etiqueta: "Ver Catálogo de Venta en Línea", modulo: "venta_en_linea", implementado: true },
  { clave: "capturar_precio_web", etiqueta: "Capturar Precio Web", modulo: "venta_en_linea", implementado: true },
  { clave: "autorizar_venta_en_linea", etiqueta: "Autorizar Productos para Venta en Línea (solo Victor)", modulo: "venta_en_linea",
    implementado: true },
];

// Solo los asigna Victor en Roles y Personal; ni el Administrador los recibe solo (2026-12-11)
const PERMISOS_SIN_ALTA_AUTOMATICA = ["cerrar_gastos_mes", "registrar_gasto_fuera_de_caja"];

const MODULOS_SISTEMA = [
  { id: "sicar", nombre: "Integración SICAR" },
  { id: "pos",       nombre: "Punto de Venta" },
  { id: "corte",     nombre: "Corte de Caja" },
  { id: "inventario", nombre: "Inventario y Productos" },
  { id: "crm",       nombre: "Clientes" },
  { id: "admin",     nombre: "Roles y Personal" },
  { id: "ml",        nombre: "MercadoLibre" },
  { id: "reportes",  nombre: "Reportes" },
  { id: "gastos",    nombre: "Gastos" },
  { id: "cuenta_comun", nombre: "Estado de Cuenta" },
  { id: "tablero_negocio", nombre: "Tablero del Negocio y Cuentas" },
  { id: "respaldos", nombre: "Respaldos" },
  { id: "radar_demanda", nombre: "Radar de Demanda" },
  { id: "supervision", nombre: "Supervisión de tiendas" },
  { id: "venta_en_linea", nombre: "Venta en Línea" },
];

function listarPermisos() {
  return PERMISOS;
}

function listarModulosSistema() {
  return MODULOS_SISTEMA;
}

module.exports = { listarPermisos, listarModulosSistema, PERMISOS, MODULOS_SISTEMA, PERMISOS_SIN_ALTA_AUTOMATICA };

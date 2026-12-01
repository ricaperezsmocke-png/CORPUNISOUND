# Venta en línea — Entrega 2: alta y existencia en la página (decisiones de negocio)

**1 de diciembre de 2026.** Continúa `docs/superpowers/plans/2026-11-29-venta-en-linea-negocio-v3.md` (plan de negocio
vigente) y `docs/superpowers/plans/2026-11-29-venta-en-linea-e1.md` (Entrega 1, EN PRODUCCIÓN desde master 96bec5a).
Este documento congela lo que Victor decidió para la Entrega 2. El plan técnico se escribe aparte y no puede
re-decidir nada de aquí.

## Qué es la Entrega 2

CORPUNISOUND da de alta en **unisoundimusa.com** (PrestaShop 9.1.3, webservice) los productos que la Entrega 1
autorizó, **apagados**; los prende solo cuando cumplen todo, y cada 5 minutos pone en la página la existencia
publicable. Solo la página: **MercadoLibre queda fuera** (es la Entrega 3). **Nada escribe en SICAR.**

## Decisiones ya tomadas antes (v3 y E1) — vigentes

- CEDIS (sucursal 6) es la única fuente de existencia para internet. Las tiendas no cuentan.
- Solo se publica lo autorizado y vigente en la Entrega 1 (`efectiva` en `backend/ventaEnLinea/catalogo.js`).
- Sin foto no se prende. Sin precio web no se prende. Cantidades con decimales no se publican.
- Precio web con IVA, en centavos enteros, capturado solo por Victor y la lista de capturistas (E1).
- Colchón: 1 pieza en productos con precio web mayor a $5,000 (500000 centavos).
- Lo publicable = existencia CEDIS − piezas comprometidas en pedidos web abiertos − colchón; nunca negativo.
- La llave de escritura de PrestaShop vive en una variable de entorno de Render que pone Victor. Nunca en el repo,
  en el chat ni en la base.
- Las fotos las sube la administradora en el panel de PrestaShop. Nada de archivos en el disco de Render.
- Botón para pausar todo (permiso propio `pausar_venta_en_linea`) y bitácora de cada escritura a la página.

## Decisiones de Victor del 1 de diciembre

1. **Noche: la página sigue vendiendo.** La computadora de CEDIS puede apagarse a las 18:00. Si antes de apagarse
   llegó una lectura completa de CEDIS, esa existencia vale toda la noche (menos los pedidos web, que sí se restan).
   En horario de trabajo, **30 minutos sin aviso de CEDIS ponen todo en cero** en la página.
   - Requisito: el agente de CEDIS debe mandar un **aviso de vida en cada corrida** (cada 5 min) con la hora en que
     terminó de comparar **todas** las existencias, aunque no haya cambios. Hoy no lo hace: si no hay nada que
     mandar no envía nada (`agente-sicar/corrida.js:215`), y el servidor no distingue "sin cambios" de "apagada".
     Verificado en producción el 1-dic: CEDIS sin contacto de 12:31 a 15:26, las otras 5 tiendas cada ~5 min.
   - El plan técnico define qué cuenta como "horario de trabajo" y "lectura de cierre", y lo deja configurable.
2. **Categorías automáticas desde SICAR.** CORPUNISOUND crea en la página las secciones con el departamento y la
   categoría de SICAR (departamento > categoría) y pone cada producto en la suya. Si SICAR cambia la clasificación,
   la Entrega 1 ya lo manda a "nuevos por aprobar"; al reautorizarlo, el producto se mueve a su sección nueva.
3. **Nombre y descripción: se respeta lo de la administradora.** CORPUNISOUND pone el nombre (descripción de SICAR)
   **solo al dar de alta**. Después, nombre, descripción y fotos son de la administradora y CORPUNISOUND nunca los
   sobrescribe. CORPUNISOUND solo controla: **precio, existencia, prendido/apagado y sección**.
4. **Precio cambiado a mano en el panel: se regresa y se avisa.** En la siguiente vuelta CORPUNISOUND pone de nuevo
   el precio web autorizado y deja un aviso con la hora y el precio que encontró. El único camino para cambiar
   precio es CORPUNISOUND, con su bitácora.

## Cómo se puede perder algo y qué lo cierra

| Riesgo | Qué lo cierra |
|---|---|
| CEDIS se apaga en horario y la página sigue con números viejos. | Aviso de vida cada corrida; 30 min sin aviso en horario = todo a cero. |
| Se vende la última pieza y la página la sigue ofreciendo. | Se restan los pedidos web abiertos en cada vuelta; colchón en productos caros. |
| Alguien baja el precio en el panel de PrestaShop. | Se regresa al precio web en la siguiente vuelta y queda aviso. |
| Alguien prende en el panel un producto no autorizado o sin existencia. | CORPUNISOUND lo apaga en la siguiente vuelta y avisa. |
| Victor quita la autorización o excluye un producto. | Se apaga en la página en la siguiente vuelta. No se borra (conserva fotos). |
| La llave de escritura se filtra. | Solo en variable de entorno; permisos mínimos en el webservice; nunca en respuestas de error ni en Sentry. |
| Una escritura a la página falla a medias. | Fallo cerrado: si no se pudo confirmar existencia/precio, el producto queda apagado o en cero. |

## Partes (la v3 dijo "la Entrega 2 se parte en dos")

- **2a. Aviso de vida de CEDIS + alta apagada.** Cambio al agente y al servidor para el aviso de vida; secciones;
  alta de productos autorizados apagados con referencia = clave SICAR; pantalla con estado por producto
  (dado de alta, tiene foto, por qué no está prendido) y bitácora. Todavía no prende nada.
- **2b. Prender y existencia cada 5 minutos.** Prender/apagar, existencia publicable, precio que regresa, botón de
  pausa, avisos. Requiere que 2a esté en producción y el agente nuevo instalado en CEDIS.

## Lo que necesita Victor antes de producción

- Crear en el panel de PrestaShop una segunda llave con escritura, solo con los recursos que diga el plan técnico.
- Ponerla en Render como variable de entorno.
- Que se instale el agente nuevo en la computadora de CEDIS.
- Haber borrado los 33 productos, el producto demo activo y los 5 pedidos demo de la página.

## Lo que no entra

MercadoLibre (Entrega 3); pantalla de pedidos por surtir y conciliación con salidas de SICAR (Entrega 4); escribir
en SICAR; subir fotos desde CORPUNISOUND; descripciones largas.

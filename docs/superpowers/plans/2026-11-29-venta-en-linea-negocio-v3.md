# Venta en línea desde CEDIS: página y MercadoLibre

**29 de noviembre de 2026 · versión 3.** Reemplaza al plan v2 del 28 de noviembre. El v2 y el de Codex quedan en esta carpeta como antecedente.

---

## 1. Qué queremos

Que la página **unisoundimusa.com** y **MercadoLibre** vendan solo lo que hay de verdad en **CEDIS**, que CORPUNISOUND dé de alta los productos que tú autorices, y que ninguna pieza vendida en internet salga de la bodega sin quedar registrada.

## 2. Lo que decidiste (28 y 29 de noviembre)

| Decisión | Qué significa |
|---|---|
| **CEDIS es la bodega de toda la venta en línea.** | La página y MercadoLibre leen una sola existencia: la de CEDIS en SICAR. Las tiendas no se tocan. |
| **Solo se publica lo que tú autorices**, por departamento, línea o producto. | Nada sube solo. Lo que no autorizas no existe para internet. |
| **Sin foto no se publica.** | El producto puede estar dado de alta, pero apagado, hasta que tenga foto. |
| **Precio aparte para internet.** | Cada producto lleva su precio web. Sin precio web, no se publica. |
| **La administradora registra en SICAR** la salida de cada venta en línea. | CORPUNISOUND no escribe en SICAR. Solo vigila que se haya registrado. |
| Los 33 productos actuales de la página los borras tú. | Se empieza con la página limpia. |

## 3. Lo que verifiqué (29 de noviembre)

| Dato | Qué significa |
|---|---|
| La página es PrestaShop 9.1.3. La llave de solo lectura funciona. Webservice prendido y modo de depuración apagado. | Ya se puede conectar. |
| **CEDIS tiene solo 8 artículos con existencia en SICAR.** | Si se publica hoy, la página sale casi vacía. La mercancía tiene que llegar a CEDIS **con su traspaso en SICAR**. |
| SICAR trae clave, descripción, departamento y categoría. No trae fotos. | La "línea" que mencionas sería la categoría de SICAR. Los departamentos parecen proveedores o marcas (Roland, JR, Solcor). |
| **MercadoLibre hoy no depende de ninguna existencia real.** CORPUNISOUND copia como "existencia de la sucursal 5" lo que MercadoLibre dice que hay. Es al revés de lo que queremos. | Pasar MercadoLibre a CEDIS es un cambio de fondo, no un ajuste. Va en su propia entrega. |
| En la página quedan 1 producto de prueba **activo** ("Hummingbird - Vector graphics") y 5 pedidos de prueba del 31 de mayo. | Conviene borrarlos junto con los 33. |

## 4. Cómo funcionaría

1. **Autorizas en CORPUNISOUND** los departamentos, categorías o productos que van a internet, y se captura el **precio web** de cada uno.
2. **CORPUNISOUND da de alta el producto en la página, apagado**, con clave de SICAR como referencia, descripción y precio web.
3. **La administradora sube las fotos en el panel de PrestaShop.** Las fotos viven en la página, no en CORPUNISOUND ni en Render.
4. **CORPUNISOUND lo prende solo** cuando se cumplen las cuatro cosas: autorizado, con precio web, con al menos una foto y con existencia en CEDIS.
5. **Cada 5 minutos** pone en la página y en MercadoLibre la existencia de CEDIS **menos los pedidos abiertos de los dos canales**. Si llega a cero, el producto se esconde solo.
6. **Cuando se vende**, el pedido aparece en una pantalla de "por surtir". La administradora lo registra en SICAR de CEDIS. Si en 2 días la salida no aparece en SICAR, sale un aviso.

### Cómo se puede perder algo y qué lo cierra

| Riesgo | Qué lo cierra |
|---|---|
| Se vende en internet y nadie le da salida en SICAR: la pieza se va y el sistema sigue diciendo que está. | Aviso de pedido surtido sin salida en SICAR (punto 6), con nombre de quién lo marcó surtido. |
| La misma última pieza se vende en la página y en MercadoLibre en los mismos 5 minutos. | Se restan los pedidos de los dos canales. Lo que queda es esa ventana de minutos: lo cubre el colchón (decisión 1 abajo). |
| Alguien cambia el precio web a $1. | Permiso propio para capturar precio web y bitácora de cada cambio con nombre, antes y después. |
| CEDIS deja de mandar su lectura y la página sigue con números viejos. | Si la lectura de CEDIS se vence, todo se pone en cero en internet hasta que vuelva. |
| La mercancía llega a CEDIS sin traspaso en SICAR. | No es fuga (la página no la ofrece), pero no se vende. Es disciplina de la administradora. |
| El pago en línea entra al corte de una cajera. | No pasa: la venta en línea nunca toca la caja de una tienda. |

## 5. Las entregas

Después de cada una decides si se sigue.

| Entrega | Qué obtienes | Costo aproximado |
|---|---|---|
| **0. Conexión** | Llave de solo lectura, webservice y conteo. **HECHA 29-nov.** | — |
| **1. Catálogo autorizado** | Una pantalla en CORPUNISOUND para autorizar por departamento, categoría o producto, capturar el precio web y ver la existencia de CEDIS de cada uno. **No escribe nada en la página.** | ~1 semana |
| **2. Alta y existencia en la página** | CORPUNISOUND da de alta lo autorizado (apagado), lo prende cuando tiene foto y existencia, y actualiza la existencia cada 5 minutos. Bitácora y botón para pausar. Necesita una segunda llave con permiso de escritura. | 1 a 2 semanas |
| **3. MercadoLibre desde CEDIS** | Las publicaciones de MercadoLibre toman su existencia de CEDIS, ligadas por clave de SICAR. Deja de existir la "existencia de la sucursal 5" copiada de MercadoLibre. | 1 a 2 semanas |
| **4. Pedidos por surtir** | Pantalla única con los pedidos de la página y de MercadoLibre, y aviso de surtido sin salida en SICAR. | ~1 semana |

Mientras se construye la entrega 1, la administradora puede ir traspasando mercancía a CEDIS en SICAR y juntando fotos. Sin eso, las entregas 2 y 3 no tienen qué publicar.

## 6. Decisiones de Victor

**Aprobadas el 29 de noviembre: las tres recomendaciones de abajo tal cual.** Colchón de 1 pieza solo en productos de más de $5,000; MercadoLibre conserva su propio precio; autorizar productos solo Victor, precio web Victor y la administradora con bitácora.

1. **El colchón.** Cuántas piezas se guardan para no vender dos veces la última pieza entre la página y MercadoLibre.
   - Cero: se publica todo.
   - 1 pieza en todo.
   - 1 pieza solo en productos de más de cierto precio.

   **Mi recomendación:** 1 pieza en productos de más de $5,000.
2. **¿El precio web también vale para MercadoLibre?** MercadoLibre cobra comisión, así que muchas tiendas manejan ahí otro precio.

   **Mi recomendación:** que MercadoLibre conserve su propio precio, como hoy. Este proyecto solo le toca la existencia.
3. **Quién puede autorizar productos y quién puede capturar el precio web.**

   **Mi recomendación:** autorizar, solo tú. El precio web, tú y la administradora, con bitácora.

## 7. Lo que no entra

- Escribir en SICAR desde CORPUNISOUND.
- Fotos y descripciones largas: las pone la administradora en el panel de PrestaShop.
- Cambiar cómo MercadoLibre registra el cobro en CORPUNISOUND: se queda como está.
- La versión "a prueba de todo" contra dos ventas simultáneas: el colchón la cubre.

## 8. Notas técnicas para quien construya

- La existencia de CEDIS sale de `sicar_existencias` de la sucursal 6, con su vigencia (`backend/sicarExistencias.js`). Lectura vencida = cero en los dos canales.
- MercadoLibre hoy: `backend/mercadolibre.js` copia `available_quantity` a la existencia de la sucursal 5 (aprox. líneas 162-170) y ya tiene `actualizarStockML` (PUT a `/items/:id`). La entrega 3 invierte el sentido. La importación de órdenes descuenta de la sucursal 5 (aprox. líneas 404-415 y 553-561): hay que decidir en el plan técnico qué pasa con ese descuento **sin reabrir la fuga de septiembre** (ver `docs/superpowers/plans/2026-09-12-mercadolibre-inventario.md`).
- PrestaShop: `products` (referencia = clave SICAR), `stock_availables`, `images` para saber si tiene foto, `orders` para pedidos abiertos. La llave de escritura va en variable de entorno de Render, nunca en el repo ni en el chat.
- Permisos nuevos: `autorizar_venta_en_linea`, `capturar_precio_web`, `ver_venta_en_linea`, `pausar_venta_en_linea`, `ver_pedidos_en_linea`. No reutilizar permisos de MercadoLibre ni de SICAR.
- El precio web se guarda en centavos enteros, como los demás importes. Bitácora de cada cambio (quién, cuándo, antes y después).
- Cantidades con decimales (metros de cable) no se publican.
- Ninguna dependencia nueva: el backend ya lee XML.

---

## 9. Revisión de Codex (29 de noviembre) y lo que cambia

Veredicto de Codex: **listo con cambios para el plan técnico de la Entrega 1; las Entregas 2 a 4 tienen bloqueos.** Claude comprobó en el código los puntos marcados con ✔.

**Cambios al plan:**
- ✔ **"Solo Victor autoriza" no se puede hacer con un permiso normal**: el rol Administrador recibe solo todos los permisos nuevos (`backend/roles.js`). Se hace cumplir por cuenta de usuario en el servidor.
- **Autorizar un grupo no mete productos futuros solos.** Si alguien cambia en SICAR la categoría de una guitarra de $12,000, no debe entrar a internet sin que Victor la vea (pendiente de decisión, ver abajo).
- ✔ **El respaldo no recoge tablas nuevas solo** (`backend/respaldos.js` y `backend/sicarRespaldo.js` usan listas fijas). La Entrega 1 incluye respaldo y restauración en Drive de autorizaciones, precios y bitácora.
- ✔ La vigencia de existencias hoy es de 36 horas por renglón (`backend/sicarExistencias.js`). Para internet se define una vigencia propia; no se hereda la de la pantalla.
- ✔ **MercadoLibre tiene rutas manuales para poner existencia** (`/api/ml/publicaciones/:itemId/stock`). En la Entrega 3 quedan subordinadas a CEDIS o se cierran.
- El **compromiso de una pieza** dura hasta que su salida aparece en SICAR, no solo mientras el pedido está abierto (Entrega 2).
- La conciliación de la Entrega 4 asigna **cada salida de SICAR a un solo pedido**: una salida no puede cerrar dos pedidos.
- La venta web en SICAR de CEDIS **nunca con forma de pago efectivo**, o le aparece un faltante a quien corte esa caja (se define en la Entrega 4).
- Defecto viejo confirmado: un pendiente de MercadoLibre creado al fallar el descuento de un producto ya vinculado no se puede cerrar (`backend/mercadolibre.js`, el resolvedor exige producto sin vincular). Tarea aparte.

**Tiempos corregidos:** Entrega 1, 5 a 8 jornadas. Entrega 2 se parte en dos. Entregas 3 y 4 se estiman al escribir su plan técnico.

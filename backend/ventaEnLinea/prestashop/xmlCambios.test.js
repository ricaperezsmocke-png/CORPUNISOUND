const test = require('node:test');
const assert = require('node:assert/strict');
const { cambiarXml } = require('./xml');

// Revisión de Codex 3-dic, hallazgo 3 (M5): leer-modificar-escribir debe devolver EL MISMO documento de PrestaShop con
// solo nuestros campos cambiados. XML escrito a mano con la forma de PrestaShop 9 (no generado por nuestro conversor).
const PRODUCTO_PS9 = `<?xml version="1.0" encoding="UTF-8"?>
<prestashop xmlns:xlink="http://www.w3.org/1999/xlink">
<product>
<id><![CDATA[10]]></id>
<id_manufacturer xlink:href="https://t/api/manufacturers/3"><![CDATA[3]]></id_manufacturer>
<manufacturer_name not_filterable="true"><![CDATA[Roland]]></manufacturer_name>
<quantity not_filterable="true"><![CDATA[0]]></quantity>
<position_in_category not_filterable="true"><![CDATA[4]]></position_in_category>
<reference><![CDATA[OTRA]]></reference>
<active><![CDATA[1]]></active>
<name><language id="1" xlink:href="https://t/api/languages/1"><![CDATA[Guitarra & "roja" <de la administradora>]]></language></name>
<associations>
<categories nodeType="category" api="categories"><category xlink:href="https://t/api/categories/2"><id><![CDATA[2]]></id></category></categories>
<images nodeType="image" api="images"><image xlink:href="https://t/api/images/products/10/7"><id><![CDATA[7]]></id></image></images>
<accessories nodeType="product" api="products"><product xlink:href="https://t/api/products/4"><id><![CDATA[4]]></id></product>
<product xlink:href="https://t/api/products/6"><id><![CDATA[6]]></id></product></accessories>
<product_bundle nodeType="product" api="products"><product><id><![CDATA[5]]></id><id_product_attribute><![CDATA[0]]></id_product_attribute><quantity><![CDATA[1]]></quantity></product></product_bundle>
</associations>
</product>
</prestashop>`;

const sinEspacios = s => s.replace(/>\s+</g, '><');

test('cambiarXml conserva asociaciones, atributos e idiomas y solo cambia lo pedido', () => {
  const salida = sinEspacios(cambiarXml(PRODUCTO_PS9, { active: '0', reference: 'GA321' },
    { quitar: ['manufacturer_name', 'quantity', 'position_in_category'] }));
  const esperados = [
    '<accessories nodeType="product" api="products"><product xlink:href="https://t/api/products/4"><id><![CDATA[4]]></id></product>'
      + '<product xlink:href="https://t/api/products/6"><id><![CDATA[6]]></id></product></accessories>',
    '<product_bundle nodeType="product" api="products"><product><id><![CDATA[5]]></id>'
      + '<id_product_attribute><![CDATA[0]]></id_product_attribute><quantity><![CDATA[1]]></quantity></product></product_bundle>',
    '<categories nodeType="category" api="categories"><category xlink:href="https://t/api/categories/2">',
    '<image xlink:href="https://t/api/images/products/10/7"><id><![CDATA[7]]></id></image>',
    '<language id="1" xlink:href="https://t/api/languages/1"><![CDATA[Guitarra & "roja" <de la administradora>]]></language>',
    '<id_manufacturer xlink:href="https://t/api/manufacturers/3"><![CDATA[3]]></id_manufacturer>',
    '<active><![CDATA[0]]></active>', '<reference><![CDATA[GA321]]></reference>', '<id><![CDATA[10]]></id>',
    '<prestashop xmlns:xlink="http://www.w3.org/1999/xlink">',
  ];
  for (const e of esperados) assert.ok(salida.includes(e), `falta: ${e}\nsalida: ${salida}`);
  assert.ok(!salida.includes('manufacturer_name') && !salida.includes('position_in_category') && !salida.includes('not_filterable'));
  assert.ok(!salida.includes('<accessory') && !salida.includes('<product_bundle><product_bundle'));
});

test('cambiarXml falla cerrando: campo que no existe, valor no texto o documento raro', () => {
  assert.throws(() => cambiarXml(PRODUCTO_PS9, { no_existe: '1' }), /PS_CAMBIO/);
  assert.throws(() => cambiarXml(PRODUCTO_PS9, { active: 0 }), /PS_CAMBIO/);
  assert.throws(() => cambiarXml(PRODUCTO_PS9, { name: 'x' }), /PS_CAMBIO/, 'campo por idioma no se pisa con texto');
  assert.throws(() => cambiarXml('<otro/>', { active: '0' }), /PS_RESPUESTA/);
});

// Re-revisión de Codex 3-dic (tarde): XML incompleto, de otro recurso o con contenido mezclado no se escribe.
test('cambiarXml falla cerrando con XML incompleto, de otro recurso o con texto mezclado', () => {
  const p = '<prestashop><product><id><![CDATA[1]]></id><active><![CDATA[1]]></active></product></prestashop>';
  assert.match(cambiarXml(p, { active: '0' }, { recurso: 'product' }), /<active><!\[CDATA\[0\]\]><\/active>/);
  assert.throws(() => cambiarXml(p.replace('</prestashop>', ''), { active: '0' }, { recurso: 'product' }), /PS_RESPUESTA/);
  assert.throws(() => cambiarXml(`<prestashop><category><id>1</id></category>${p.slice(12)}`, { active: '0' }, { recurso: 'product' }),
    /PS_RESPUESTA/);
  assert.throws(() => cambiarXml(p, { active: '0' }, { recurso: 'category' }), /PS_RESPUESTA/);
  const mezclado = p.replace('</product>', '<name><language id="1">uno <![CDATA[& dos]]> tres</language></name></product>');
  assert.throws(() => cambiarXml(mezclado, { active: '0' }, { recurso: 'product' }), /PS_RESPUESTA/);
});

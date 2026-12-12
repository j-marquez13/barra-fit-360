// Leche a escoger al vender (matcha, lattes, frappés…): los productos cuya receta lleva la
// leche "base" (Leche Completa) dejan escoger otra leche al venderlos. La otra leche se
// descuenta del inventario en lugar de la base y puede cobrar un adicional (recargo, COP).
// Se guarda en `configuracion` con la clave 'opciones_leche'.
import * as db from '../db.js';

const CLAVE = 'opciones_leche';

// Valores de arranque si nunca se configuró: se buscan los insumos por nombre.
// recargo en COP · equivalencia = unidades de esta leche por 1 unidad de la leche base.
const POR_DEFECTO = [
  { buscar: 'leche completa', nombre: 'Leche entera', recargo: 0, base: true },
  { buscar: 'deslac', nombre: 'Deslactosada', recargo: 0 },
  { buscar: 'almendra', nombre: 'Almendra', recargo: 4000 },
  { buscar: 'leche de coco', nombre: 'Coco', recargo: 7000 }
];

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };

async function leerGuardadas() {
  const r = (await db.query('SELECT valor FROM configuracion WHERE clave = $1', [CLAVE]))[0];
  if (!r) return null;
  try { const v = JSON.parse(r.valor); return Array.isArray(v) ? v : null; } catch (e) { return null; }
}

/**
 * Lista de leches con datos del insumo (nombre, unidad, costo). La primera es la base.
 * Devuelve [] si no hay leche base (el sistema sigue como antes: sin escoger leche).
 */
export async function obtenerOpcionesLeche(q = db) {
  const insumos = await q.query('SELECT id, nombre, unidad_medida, costo_unitario FROM insumos');
  const porId = new Map(insumos.map(i => [Number(i.id), i]));
  let lista = await leerGuardadas();
  if (!lista) {
    lista = [];
    // Si hay varios insumos parecidos, gana el que más usan las recetas
    const usos = {};
    for (const r of await q.query('SELECT insumo_id, COUNT(*) AS n FROM recetas GROUP BY insumo_id')) usos[Number(r.insumo_id)] = Number(r.n) || 0;
    for (const d of POR_DEFECTO) {
      const ins = insumos
        .filter(i => String(i.nombre).toLowerCase().includes(d.buscar))
        .sort((a, b) => (usos[Number(b.id)] || 0) - (usos[Number(a.id)] || 0))[0];
      if (ins) lista.push({ insumo_id: Number(ins.id), nombre: d.nombre, recargo: d.recargo, equivalencia: 1, base: !!d.base });
    }
  }
  const opciones = lista
    .filter(o => porId.has(Number(o.insumo_id)))
    .map(o => {
      const ins = porId.get(Number(o.insumo_id));
      return {
        insumo_id: Number(o.insumo_id),
        nombre: String(o.nombre || ins.nombre).trim().slice(0, 40),
        recargo: Math.max(0, num(o.recargo)),
        equivalencia: num(o.equivalencia) > 0 ? num(o.equivalencia) : 1,
        base: !!o.base,
        insumo_nombre: String(ins.nombre).trim(),
        unidad: ins.unidad_medida,
        costo_unitario: num(ins.costo_unitario)
      };
    });
  const iBase = opciones.findIndex(o => o.base);
  if (iBase < 0) return [];
  const [base] = opciones.splice(iBase, 1);
  return [{ ...base, recargo: 0, equivalencia: 1 }, ...opciones.map(o => ({ ...o, base: false }))];
}

// GET /api/opciones-leche
export async function getOpcionesLeche(req, res) {
  try {
    return res.json(await obtenerOpcionesLeche());
  } catch (e) {
    console.error('Error al leer opciones de leche:', e);
    return res.status(500).json({ error: 'No se pudieron leer las leches.' });
  }
}

// PUT /api/opciones-leche  { opciones: [{ insumo_id, nombre, recargo, equivalencia, base }] }
export async function guardarOpcionesLeche(req, res) {
  const lista = req.body && req.body.opciones;
  if (!Array.isArray(lista) || lista.length === 0 || lista.length > 12) {
    return res.status(400).json({ error: 'Manda entre 1 y 12 leches.' });
  }
  try {
    const insumos = await db.query('SELECT id FROM insumos');
    const ids = new Set(insumos.map(i => Number(i.id)));
    const vistos = new Set();
    const limpia = [];
    for (const o of lista) {
      const id = Number(o.insumo_id);
      if (!ids.has(id)) return res.status(400).json({ error: 'Una de las leches no es un insumo válido.' });
      if (vistos.has(id)) return res.status(400).json({ error: 'Hay una leche repetida.' });
      vistos.add(id);
      const nombre = String(o.nombre || '').trim().slice(0, 40);
      if (!nombre) return res.status(400).json({ error: 'Cada leche necesita un nombre.' });
      const recargo = num(o.recargo);
      const equivalencia = num(o.equivalencia) || 1;
      if (recargo < 0 || equivalencia <= 0) return res.status(400).json({ error: 'El adicional y la equivalencia no pueden ser negativos.' });
      limpia.push({ insumo_id: id, nombre, recargo, equivalencia, base: !!o.base });
    }
    if (limpia.filter(o => o.base).length !== 1) {
      return res.status(400).json({ error: 'Marca una sola leche como la de la receta (base).' });
    }
    await db.execute(
      `INSERT INTO configuracion (clave, valor) VALUES ($1, $2)
       ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor`,
      [CLAVE, JSON.stringify(limpia)]
    );
    return res.json({ mensaje: 'Leches guardadas.', opciones: await obtenerOpcionesLeche() });
  } catch (e) {
    console.error('Error al guardar opciones de leche:', e);
    return res.status(500).json({ error: 'No se pudieron guardar las leches.' });
  }
}

/**
 * Ajuste de una línea de venta por la leche escogida.
 * Devuelve null si no aplica (sin leche escogida, es la base, o el producto no lleva leche base).
 * cantidadBase = cuánto de la leche base lleva 1 unidad del producto.
 */
export function ajusteLeche(opciones, lecheInsumoId, cantidadBase) {
  if (!opciones || opciones.length < 2 || !(cantidadBase > 0)) return null;
  const id = Number(lecheInsumoId);
  const base = opciones[0];
  if (!id || id === base.insumo_id) return null;
  const op = opciones.find(o => o.insumo_id === id);
  if (!op) return null;
  const cantidad = cantidadBase * op.equivalencia;
  return {
    base_id: base.insumo_id,
    cantidad_base: cantidadBase,
    insumo_id: op.insumo_id,
    cantidad,
    nombre: op.nombre,
    recargo: op.recargo,
    costo_extra: cantidad * op.costo_unitario - cantidadBase * base.costo_unitario
  };
}


// ---------- Batido de 2 frutas distintas ("combinado") ----------
// El Batido normal (combinado, sin receta base) cuesta más si las 2 porciones son de frutas distintas.
const CLAVE_COMBINADO = 'recargo_batido_combinado';
export const RECARGO_COMBINADO_DEFECTO = 4000;
export async function obtenerRecargoCombinado(q = db) {
  try {
    const r = (await q.query('SELECT valor FROM configuracion WHERE clave = $1', [CLAVE_COMBINADO]))[0];
    const v = r ? parseFloat(r.valor) : NaN;
    return Number.isFinite(v) && v >= 0 ? v : RECARGO_COMBINADO_DEFECTO;
  } catch (e) { return RECARGO_COMBINADO_DEFECTO; }
}
const verdad = (v) => v === true || v === 1 || v === '1' || v === 't' || v === 'true' || v === 'TRUE';
// ¿Este producto cobra el recargo cuando lleva 2 frutas distintas?
export function cobraRecargoCombinado(prod) {
  return !!prod && verdad(prod.es_batido) && verdad(prod.es_combinado) && !prod.receta_base_id;
}
// Cuántas frutas distintas (insumos es_sabor_batido con porciones) lleva la línea
export function frutasDistintas(insumosManuales, idsFruta) {
  if (!Array.isArray(insumosManuales)) return 0;
  const set = new Set();
  for (const m of insumosManuales) {
    const id = Number(m && m.insumo_id);
    if (id && idsFruta.has(id) && parseFloat(m.porciones) > 0) set.add(id);
  }
  return set.size;
}
export const esFrutaBatido = verdad;

// ---------- Batido con un extra doble (doble proteína, doble leche…) ----------
// Cada extra (no fruta) marcado ×2 descuenta el doble y suma este recargo (ej. $16.000 → $20.000).
// Se suma a los demás: 2 frutas distintas + doble proteína = $16.000 + $4.000 + $4.000.
const CLAVE_DOBLE = 'recargo_batido_doble';
export const RECARGO_DOBLE_DEFECTO = 4000;
export async function obtenerRecargoDoble(q = db) {
  try {
    const r = (await q.query('SELECT valor FROM configuracion WHERE clave = $1', [CLAVE_DOBLE]))[0];
    const v = r ? parseFloat(r.valor) : NaN;
    return Number.isFinite(v) && v >= 0 ? v : RECARGO_DOBLE_DEFECTO;
  } catch (e) { return RECARGO_DOBLE_DEFECTO; }
}
// Veces que va un extra: 1 o 2 (cualquier otro valor cuenta como 1)
export function vecesExtra(m) {
  return Math.round(Number(m && m.veces)) === 2 ? 2 : 1;
}
// Cuántos extras (no fruta) van dobles en la línea
export function extrasDobles(insumosManuales, idsFruta) {
  if (!Array.isArray(insumosManuales)) return 0;
  return insumosManuales.filter(m => {
    const id = Number(m && m.insumo_id);
    return id && !idsFruta.has(id) && !(parseFloat(m.porciones) > 0) && vecesExtra(m) === 2;
  }).length;
}

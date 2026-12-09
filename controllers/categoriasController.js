// controllers/categoriasController.js
// Categorías de productos editables (Cafés, Sodas, Matcha…): nombre, ícono y orden en el POS.
// Los productos guardan el NOMBRE de su categoría (productos.categoria), así que al renombrar
// una categoría también se cambia en sus productos.
import * as db from '../db.js';

// "Nevera" la usa el conteo de nevera por nombre: no se puede renombrar ni borrar.
export const CATEGORIAS_PROTEGIDAS = ['Nevera'];
const POR_DEFECTO = [
  { nombre: 'Batidos', icono: 'cup-soda' },
  { nombre: 'Nevera', icono: 'refrigerator' },
  { nombre: 'Extras', icono: 'plus-circle' },
  { nombre: 'Meriendas', icono: 'cookie' }
];
const ICONO_DEFECTO = 'tag';
const isPg = () => !!(process.env.DATABASE_URL || process.env.PGHOST);

const err = (status, message) => Object.assign(new Error(message), { status });
const limpiarNombre = (v) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
// Íconos que se pueden elegir (los mismos que muestra la pantalla)
export const ICONOS_PERMITIDOS = ['cup-soda', 'coffee', 'milk', 'glass-water', 'citrus', 'leaf', 'beer', 'wine',
  'ice-cream-cone', 'cake-slice', 'cookie', 'croissant', 'sandwich', 'salad', 'soup', 'pizza',
  'apple', 'banana', 'cherry', 'grape', 'egg', 'candy', 'refrigerator', 'snowflake', 'flame',
  'dumbbell', 'plus-circle', 'tag'];
const limpiarIcono = (v) => {
  const s = String(v ?? '').trim().toLowerCase();
  return ICONOS_PERMITIDOS.includes(s) ? s : ICONO_DEFECTO;
};

function responder(res, error, accion) {
  if (error.status) return res.status(error.status).json({ error: error.message });
  console.error(`Error al ${accion} categoría:`, error);
  return res.status(500).json({ error: `Error al ${accion} la categoría.` });
}

// Crea las categorías de siempre y las que ya usan los productos (se llama al iniciar).
export async function sembrarCategorias() {
  const existentes = new Set((await db.query('SELECT LOWER(nombre) AS n FROM categorias_productos')).map(r => r.n));
  const usadas = (await db.query('SELECT DISTINCT categoria FROM productos WHERE categoria IS NOT NULL')).map(r => r.categoria);
  const lista = [...POR_DEFECTO, ...usadas.map(n => ({ nombre: n, icono: ICONO_DEFECTO }))];
  let orden = (await db.query('SELECT COALESCE(MAX(orden), 0) AS m FROM categorias_productos'))[0]?.m || 0;
  for (const c of lista) {
    const nombre = limpiarNombre(c.nombre);
    if (!nombre || existentes.has(nombre.toLowerCase())) continue;
    orden = Number(orden) + 1;
    await db.execute('INSERT INTO categorias_productos (nombre, icono, orden) VALUES ($1, $2, $3)', [nombre, c.icono, orden]);
    existentes.add(nombre.toLowerCase());
  }
}

// Asegura que exista la categoría que trae un producto (por si viene de una pantalla vieja).
export async function asegurarCategoria(nombre, q = db) {
  const n = limpiarNombre(nombre);
  if (!n) return 'General';
  const r = await q.query('SELECT nombre FROM categorias_productos WHERE LOWER(nombre) = LOWER($1)', [n]);
  if (r.length > 0) return r[0].nombre;
  const m = (await q.query('SELECT COALESCE(MAX(orden), 0) AS m FROM categorias_productos'))[0]?.m || 0;
  await q.execute('INSERT INTO categorias_productos (nombre, icono, orden) VALUES ($1, $2, $3)', [n, ICONO_DEFECTO, Number(m) + 1]);
  return n;
}

export async function listarCategoriasConConteo() {
  const rows = await db.query(`
    SELECT c.id, c.nombre, c.icono, c.orden,
      (SELECT COUNT(*) FROM productos p WHERE p.categoria = c.nombre) AS num_productos
    FROM categorias_productos c
    ORDER BY c.orden ASC, c.id ASC`);
  return rows.map(r => ({ ...r, num_productos: parseInt(r.num_productos) || 0, protegida: CATEGORIAS_PROTEGIDAS.includes(r.nombre) }));
}

// GET /api/categorias-productos
export async function listarCategorias(req, res) {
  try {
    return res.json(await listarCategoriasConConteo());
  } catch (error) {
    return responder(res, error, 'listar');
  }
}

async function nombreLibre(nombre, exceptoId = null) {
  const r = await db.query(
    'SELECT id FROM categorias_productos WHERE LOWER(nombre) = LOWER($1)' + (exceptoId ? ' AND id <> $2' : ''),
    exceptoId ? [nombre, exceptoId] : [nombre]);
  if (r.length > 0) throw err(409, `Ya existe la categoría '${nombre}'.`);
}

// POST /api/categorias-productos  { nombre, icono }
export async function crearCategoria(req, res) {
  try {
    const nombre = limpiarNombre(req.body?.nombre);
    if (!nombre) throw err(400, 'Escribe el nombre de la categoría.');
    if (nombre.toLowerCase() === 'todos') throw err(400, '"Todos" ya es el botón que muestra todos los productos.');
    await nombreLibre(nombre);
    const m = (await db.query('SELECT COALESCE(MAX(orden), 0) AS m FROM categorias_productos'))[0]?.m || 0;
    const r = await db.execute('INSERT INTO categorias_productos (nombre, icono, orden) VALUES ($1, $2, $3)' + (isPg() ? ' RETURNING id' : ''),
      [nombre, limpiarIcono(req.body?.icono), Number(m) + 1]);
    const categoria = (await db.query('SELECT id, nombre, icono, orden FROM categorias_productos WHERE id = $1', [r[0]?.id]))[0];
    return res.status(201).json({ mensaje: `Categoría "${nombre}" creada.`, categoria });
  } catch (error) {
    return responder(res, error, 'crear');
  }
}

// PUT /api/categorias-productos/:id  { nombre, icono }
export async function actualizarCategoria(req, res) {
  const id = parseInt(req.params.id);
  try {
    const actual = (await db.query('SELECT id, nombre FROM categorias_productos WHERE id = $1', [id]))[0];
    if (!actual) throw err(404, 'Categoría no encontrada.');
    const nombre = limpiarNombre(req.body?.nombre) || actual.nombre;
    const cambiaNombre = nombre !== actual.nombre;
    if (cambiaNombre && CATEGORIAS_PROTEGIDAS.includes(actual.nombre)) {
      throw err(400, `"${actual.nombre}" no se puede renombrar: el conteo de nevera la usa. Sí puedes cambiarle el ícono.`);
    }
    if (cambiaNombre && nombre.toLowerCase() === 'todos') throw err(400, '"Todos" ya es el botón que muestra todos los productos.');
    if (cambiaNombre) await nombreLibre(nombre, id);
    await db.transaction(async (tx) => {
      await tx.execute('UPDATE categorias_productos SET nombre = $1, icono = $2 WHERE id = $3', [nombre, limpiarIcono(req.body?.icono), id]);
      // Los productos guardan el nombre: se pasan al nombre nuevo
      if (cambiaNombre) await tx.execute('UPDATE productos SET categoria = $1 WHERE categoria = $2', [nombre, actual.nombre]);
    });
    return res.json({ mensaje: 'Categoría actualizada.' });
  } catch (error) {
    return responder(res, error, 'actualizar');
  }
}

// DELETE /api/categorias-productos/:id — solo si no tiene productos
export async function borrarCategoria(req, res) {
  const id = parseInt(req.params.id);
  try {
    const actual = (await db.query('SELECT id, nombre FROM categorias_productos WHERE id = $1', [id]))[0];
    if (!actual) throw err(404, 'Categoría no encontrada.');
    if (CATEGORIAS_PROTEGIDAS.includes(actual.nombre)) throw err(400, `"${actual.nombre}" no se puede borrar: el conteo de nevera la usa.`);
    const n = parseInt((await db.query('SELECT COUNT(*) AS n FROM productos WHERE categoria = $1', [actual.nombre]))[0]?.n) || 0;
    if (n > 0) throw err(409, `"${actual.nombre}" tiene ${n} producto${n === 1 ? '' : 's'}. Pásalos a otra categoría antes de borrarla.`);
    await db.execute('DELETE FROM categorias_productos WHERE id = $1', [id]);
    return res.json({ mensaje: `Categoría "${actual.nombre}" borrada.` });
  } catch (error) {
    return responder(res, error, 'borrar');
  }
}

// PUT /api/categorias-productos-orden  { ids: [3, 1, 2…] } — orden de los botones en el POS
export async function ordenarCategorias(req, res) {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(x => parseInt(x)).filter(Boolean) : [];
    if (ids.length === 0) throw err(400, 'Falta el orden de las categorías.');
    await db.transaction(async (tx) => {
      for (let i = 0; i < ids.length; i++) {
        await tx.execute('UPDATE categorias_productos SET orden = $1 WHERE id = $2', [i + 1, ids[i]]);
      }
    });
    return res.json({ mensaje: 'Orden guardado.' });
  } catch (error) {
    return responder(res, error, 'ordenar');
  }
}

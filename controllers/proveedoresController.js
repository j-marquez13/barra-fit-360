// controllers/proveedoresController.js
// Proveedores: a quién se le compra (nombre, teléfono, NIT…). Se eligen en la orden de compra.
import * as db from '../db.js';

const isPg = () => !!(process.env.DATABASE_URL || process.env.PGHOST);
const texto = (v, max) => {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, max) : null;
};

function datosProveedor(body) {
  const nombre = texto(body.nombre, 120);
  if (!nombre) throw Object.assign(new Error('El nombre del proveedor es obligatorio.'), { status: 400 });
  return {
    nombre,
    telefono: texto(body.telefono, 40),
    nit: texto(body.nit, 40),
    contacto: texto(body.contacto, 120),
    notas: texto(body.notas, 500)
  };
}

async function nombreRepetido(nombre, exceptoId = null) {
  const rows = await db.query(
    `SELECT id FROM proveedores WHERE LOWER(nombre) = LOWER($1) AND activo = ${isPg() ? 'TRUE' : '1'}${exceptoId ? ' AND id <> $2' : ''}`,
    exceptoId ? [nombre, exceptoId] : [nombre]
  );
  return rows.length > 0;
}

function responderError(res, error, accion) {
  if (error.status) return res.status(error.status).json({ error: error.message });
  console.error(`Error al ${accion} proveedor:`, error);
  return res.status(500).json({ error: `Error al ${accion} el proveedor.` });
}

// GET /api/inventario/proveedores — solo los activos, por nombre
export async function listarProveedores(req, res) {
  try {
    const rows = await db.query(`
      SELECT p.id, p.nombre, p.telefono, p.nit, p.contacto, p.notas,
        (SELECT COUNT(*) FROM ordenes_compra oc WHERE oc.proveedor_id = p.id) AS num_ordenes
      FROM proveedores p
      WHERE p.activo = ${isPg() ? 'TRUE' : '1'}
      ORDER BY LOWER(p.nombre)`);
    return res.json(rows.map(r => ({ ...r, num_ordenes: parseInt(r.num_ordenes) || 0 })));
  } catch (error) {
    return responderError(res, error, 'listar');
  }
}

// POST /api/inventario/proveedores
export async function crearProveedor(req, res) {
  try {
    const p = datosProveedor(req.body || {});
    if (await nombreRepetido(p.nombre)) return res.status(409).json({ error: `Ya existe un proveedor llamado '${p.nombre}'.` });
    const sql = 'INSERT INTO proveedores (nombre, telefono, nit, contacto, notas) VALUES ($1, $2, $3, $4, $5)' + (isPg() ? ' RETURNING id' : '');
    const r = await db.execute(sql, [p.nombre, p.telefono, p.nit, p.contacto, p.notas]);
    const id = r[0]?.id;
    const proveedor = (await db.query('SELECT id, nombre, telefono, nit, contacto, notas FROM proveedores WHERE id = $1', [id]))[0];
    return res.status(201).json({ mensaje: 'Proveedor creado.', proveedor });
  } catch (error) {
    return responderError(res, error, 'crear');
  }
}

// PUT /api/inventario/proveedores/:id
export async function actualizarProveedor(req, res) {
  const id = parseInt(req.params.id);
  try {
    const existe = await db.query(`SELECT id FROM proveedores WHERE id = $1 AND activo = ${isPg() ? 'TRUE' : '1'}`, [id]);
    if (existe.length === 0) return res.status(404).json({ error: 'Proveedor no encontrado.' });
    const p = datosProveedor(req.body || {});
    if (await nombreRepetido(p.nombre, id)) return res.status(409).json({ error: `Ya existe un proveedor llamado '${p.nombre}'.` });
    await db.execute('UPDATE proveedores SET nombre = $1, telefono = $2, nit = $3, contacto = $4, notas = $5 WHERE id = $6',
      [p.nombre, p.telefono, p.nit, p.contacto, p.notas, id]);
    const proveedor = (await db.query('SELECT id, nombre, telefono, nit, contacto, notas FROM proveedores WHERE id = $1', [id]))[0];
    return res.json({ mensaje: 'Proveedor actualizado.', proveedor });
  } catch (error) {
    return responderError(res, error, 'actualizar');
  }
}

// DELETE /api/inventario/proveedores/:id
// Si ya tiene órdenes se oculta (las órdenes viejas conservan su nombre); si no, se borra.
export async function borrarProveedor(req, res) {
  const id = parseInt(req.params.id);
  try {
    const existe = await db.query('SELECT id FROM proveedores WHERE id = $1', [id]);
    if (existe.length === 0) return res.status(404).json({ error: 'Proveedor no encontrado.' });
    const usado = await db.query('SELECT id FROM ordenes_compra WHERE proveedor_id = $1 LIMIT 1', [id]);
    if (usado.length > 0) {
      await db.execute(`UPDATE proveedores SET activo = ${isPg() ? 'FALSE' : '0'} WHERE id = $1`, [id]);
    } else {
      await db.execute('DELETE FROM proveedores WHERE id = $1', [id]);
    }
    return res.json({ mensaje: 'Proveedor eliminado.' });
  } catch (error) {
    return responderError(res, error, 'eliminar');
  }
}

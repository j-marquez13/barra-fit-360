import * as db from '../db.js';
import { fechaPasadaValida, marcaLocal, localDate } from '../db.js';

/**
 * Controlador de Gastos Operacionales y Nómina
 */

// GET /api/gastos
export async function listarGastos(req, res) {
  try {
    const gastos = await db.query('SELECT * FROM gastos ORDER BY fecha DESC');
    res.json(gastos);
  } catch (err) {
    console.error('Error al listar gastos:', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

// POST /api/gastos (también /api/flujos/gasto)
// { categoria, descripcion, monto, moneda, tasa_cambio, metodo_pago, bolsillo?, fecha? }
// fecha (AAAA-MM-DD, opcional): para anotar una compra o gasto de un día anterior con su fecha real.
export async function registrarGasto(req, res) {
  try {
    const { categoria, descripcion, monto, moneda, tasa_cambio, metodo_pago } = req.body;

    if (!categoria || !descripcion || !monto || !moneda || !tasa_cambio) {
      return res.status(400).json({ error: 'Faltan campos obligatorios' });
    }
    if (req.body.fecha && !fechaPasadaValida(req.body.fecha)) {
      return res.status(400).json({ error: 'La fecha no es válida (no puede ser futura).' });
    }

    const metodoPagoFinal = metodo_pago || 'Efectivo COP';
    // De qué bolsillo sale (null = el de siempre: compras de inventario de Reposición, lo demás de Ganancia)
    const bolsillo = ['reposicion', 'ganancia'].includes(req.body.bolsillo) ? req.body.bolsillo : null;
    // Con fecha de un día anterior se guarda ese día al mediodía y no se cuelga del turno abierto
    const fechaAnterior = req.body.fecha && req.body.fecha !== localDate() ? req.body.fecha : null;

    // Calcular el monto en COP
    const monto_cop = monto * tasa_cambio;

    // Buscar sesión de caja activa
    let sesion_caja_id = null;
    if (!fechaAnterior) {
      const openSession = await db.query("SELECT id FROM sesiones_caja WHERE fecha_cierre IS NULL AND estado = 'Abierta' ORDER BY id DESC LIMIT 1");
      sesion_caja_id = openSession.length > 0 ? openSession[0].id : null;
    }

    const cols = ['sesion_caja_id', 'categoria', 'descripcion', 'monto', 'moneda', 'tasa_cambio', 'monto_cop', 'metodo_pago', 'bolsillo'];
    const vals = [sesion_caja_id, categoria, descripcion, monto, moneda, tasa_cambio, monto_cop, metodoPagoFinal, bolsillo];
    if (fechaAnterior) { cols.push('fecha'); vals.push(marcaLocal(fechaAnterior)); }
    const marcas = cols.map((_, i) => '$' + (i + 1)).join(', ');

    const isPg = !!(process.env.DATABASE_URL || process.env.PGHOST);
    let result;
    if (isPg) {
      result = await db.execute(`INSERT INTO gastos (${cols.join(', ')}) VALUES (${marcas}) RETURNING *`, vals);
    } else {
      const sqlResult = await db.execute(`INSERT INTO gastos (${cols.join(', ')}) VALUES (${marcas})`, vals);
      result = await db.query('SELECT * FROM gastos WHERE id = $1', [sqlResult[0].id]);
    }

    res.status(201).json({ mensaje: 'Gasto registrado correctamente', gasto: result[0] });
  } catch (err) {
    console.error('Error al registrar gasto:', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
}

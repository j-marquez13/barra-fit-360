import * as db from './db.js';
import bcrypt from 'bcryptjs';


/**
 * Inicializador de Base de Datos SQLite para Barra Fit 360.
 * Crea automáticamente las tablas, triggers y datos semilla
 * cuando se usa SQLite como motor de base de datos.
 * 
 * Para PostgreSQL, se asume que el esquema ya fue creado con schema.sql.
 */

const usePostgres = process.env.DATABASE_URL || process.env.PGHOST;

export async function initializeDatabase() {
  if (usePostgres) {
    console.log('⚡ Usando PostgreSQL — verificando y aplicando esquema...');
    try {
      // Asegurar que las tablas nuevas existan
      await db.execute(`CREATE TABLE IF NOT EXISTS recetas_base (
        id SERIAL PRIMARY KEY,
        nombre VARCHAR(150) NOT NULL UNIQUE,
        costo_total DOUBLE PRECISION DEFAULT 0.0,
        activa_batido BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )`);
      await db.execute(`CREATE TABLE IF NOT EXISTS recetas_base_insumos (
        receta_base_id INT NOT NULL,
        insumo_id INT NOT NULL,
        cantidad NUMERIC(12,4) NOT NULL CHECK (cantidad > 0.0000),
        PRIMARY KEY (receta_base_id, insumo_id),
        CONSTRAINT fk_recetas_base FOREIGN KEY (receta_base_id) REFERENCES recetas_base(id) ON DELETE CASCADE,
        CONSTRAINT fk_recetas_base_insumo FOREIGN KEY (insumo_id) REFERENCES insumos(id) ON DELETE CASCADE
      )`);
      await db.execute(`CREATE TABLE IF NOT EXISTS ordenes_compra (
        id SERIAL PRIMARY KEY,
        fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        metodo_pago VARCHAR(50) NOT NULL,
        moneda VARCHAR(10) NOT NULL,
        tasa_cambio NUMERIC(12, 4) DEFAULT 1.0000,
        total_cop NUMERIC(12, 2) NOT NULL,
        sesion_caja_id INTEGER REFERENCES sesiones_caja(id) ON DELETE SET NULL,
        afecta_inventario BOOLEAN DEFAULT TRUE,
        recibida BOOLEAN DEFAULT FALSE
      )`);
      await db.execute(`CREATE TABLE IF NOT EXISTS ordenes_compra_items (
        id SERIAL PRIMARY KEY,
        orden_id INT NOT NULL REFERENCES ordenes_compra(id) ON DELETE CASCADE,
        insumo_id INT NOT NULL REFERENCES insumos(id) ON DELETE RESTRICT,
        cantidad NUMERIC(12, 2) NOT NULL,
        costo_unitario NUMERIC(12, 2) NOT NULL,
        monto_cop NUMERIC(12, 2) NOT NULL,
        cantidad_recibida NUMERIC(12, 2)
      )`);
      // Migración completa de columnas (todas las tablas)
      await db.execute('ALTER TABLE clientes ADD COLUMN IF NOT EXISTS permite_saldo_favor BOOLEAN DEFAULT FALSE;');
      await db.execute('ALTER TABLE clientes DROP CONSTRAINT IF EXISTS clientes_saldo_deudor_check;');
      await db.execute('ALTER TABLE recetas_base ADD COLUMN IF NOT EXISTS costo_total DOUBLE PRECISION DEFAULT 0.0;');
      await db.execute('ALTER TABLE recetas_base ADD COLUMN IF NOT EXISTS activa_batido BOOLEAN DEFAULT FALSE;');
      await db.execute('ALTER TABLE detalle_ventas ADD COLUMN IF NOT EXISTS costo_unitario DOUBLE PRECISION;');
      await db.execute('ALTER TABLE detalle_ventas ADD COLUMN IF NOT EXISTS receta_base_ids TEXT;');
      await db.execute('ALTER TABLE productos ADD COLUMN IF NOT EXISTS receta_base_id INT;');
      await db.execute("ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS turno TEXT NOT NULL DEFAULT 'Manana';");
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS nombre_cajero TEXT;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS fondo_inicial_usd DOUBLE PRECISION NOT NULL DEFAULT 0.0;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS fondo_declarado_cop DOUBLE PRECISION DEFAULT 0.0;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS fondo_declarado_usd DOUBLE PRECISION DEFAULT 0.0;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS fondo_completo INTEGER DEFAULT 0;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS declarado_efectivo_bs DOUBLE PRECISION DEFAULT 0.0;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS declarado_efectivo_usd DOUBLE PRECISION DEFAULT 0.0;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS declarado_zelle DOUBLE PRECISION DEFAULT 0.0;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS declarado_binance DOUBLE PRECISION DEFAULT 0.0;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS declarado_efectivo_pesos DOUBLE PRECISION DEFAULT 0.0;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS declarado_bancolombia DOUBLE PRECISION DEFAULT 0.0;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS declarado_pago_movil DOUBLE PRECISION DEFAULT 0.0;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS total_ventas_credito_cop DOUBLE PRECISION DEFAULT 0.0;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS total_abonos_cop DOUBLE PRECISION DEFAULT 0.0;');
      await db.execute('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS password_hash TEXT;');
      await db.execute("ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS permisos TEXT NOT NULL DEFAULT '[\"pos\",\"caja\"]';");
      await db.execute("UPDATE usuarios SET permisos = '[\"all\"]' WHERE rol = 'Administrador';");
      await db.execute('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS debe_cambiar_password INTEGER DEFAULT 1;');
      await db.execute('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS intentos_fallidos INTEGER DEFAULT 0;');
      await db.execute('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS bloqueado_hasta BIGINT;');
      await db.execute('ALTER TABLE insumos ADD COLUMN IF NOT EXISTS stock_fijo DOUBLE PRECISION NOT NULL DEFAULT 0.0;');
      await db.execute('ALTER TABLE insumos ADD COLUMN IF NOT EXISTS es_base_liquida BOOLEAN DEFAULT FALSE;');
      await db.execute('ALTER TABLE insumos ADD COLUMN IF NOT EXISTS cantidad_sola DOUBLE PRECISION NOT NULL DEFAULT 0.0;');
      await db.execute('ALTER TABLE insumos ADD COLUMN IF NOT EXISTS es_sabor_batido BOOLEAN DEFAULT FALSE;');
      await db.execute('ALTER TABLE insumos ADD COLUMN IF NOT EXISTS cantidad_combinada DOUBLE PRECISION NOT NULL DEFAULT 0.0;');
      await db.execute('ALTER TABLE productos ADD COLUMN IF NOT EXISTS es_combinado BOOLEAN DEFAULT FALSE;');
      await db.execute('ALTER TABLE detalle_ventas ADD COLUMN IF NOT EXISTS insumos_manuales TEXT;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS costo_produccion DOUBLE PRECISION DEFAULT 0.0;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS utilidad_neta DOUBLE PRECISION DEFAULT 0.0;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS declarado_cop DOUBLE PRECISION DEFAULT 0.0;');
      await db.execute('ALTER TABLE ordenes_compra ADD COLUMN IF NOT EXISTS afecta_inventario BOOLEAN DEFAULT TRUE;');
      await db.execute('ALTER TABLE ordenes_compra ADD COLUMN IF NOT EXISTS recibida BOOLEAN DEFAULT FALSE;');
      await db.execute('ALTER TABLE ordenes_compra_items ADD COLUMN IF NOT EXISTS cantidad_recibida NUMERIC(12, 2);');
      await db.execute('ALTER TABLE gastos ADD COLUMN IF NOT EXISTS orden_compra_id INTEGER;');
      await db.execute('ALTER TABLE mermas ADD COLUMN IF NOT EXISTS costo DOUBLE PRECISION NOT NULL DEFAULT 0.0;');
      await db.execute('ALTER TABLE mermas ADD COLUMN IF NOT EXISTS descontar_ganancia BOOLEAN DEFAULT FALSE;');
      await db.execute('UPDATE mermas SET costo = (SELECT i.costo_unitario FROM insumos i WHERE i.id = mermas.insumo_id) WHERE costo = 0;');

      // El sistema permite stock negativo al facturar (emite advertencia y procesa la venta),
      // por lo que hay que eliminar cualquier CHECK que impida stock_actual < 0.
      // Esto evita el error 500 en POST /api/ventas cuando un insumo está en 0.
      await db.execute(`
        DO $$
        DECLARE r record;
        BEGIN
          FOR r IN
            SELECT conname FROM pg_constraint
            WHERE conrelid = 'insumos'::regclass
              AND contype = 'c'
              AND pg_get_constraintdef(oid) ILIKE '%stock_actual%'
          LOOP
            EXECUTE 'ALTER TABLE insumos DROP CONSTRAINT ' || quote_ident(r.conname);
          END LOOP;
        END $$;
      `);

      // Consumo real de insumos por línea de venta (para anular exactamente lo descontado)
      await db.execute('ALTER TABLE detalle_ventas ADD COLUMN IF NOT EXISTS consumo_insumos TEXT;');
      await db.execute('ALTER TABLE detalle_ventas ADD COLUMN IF NOT EXISTS opcion_leche VARCHAR(40);');
      // Costo unitario que en verdad se pagó al recibir una orden de compra
      await db.execute('ALTER TABLE ordenes_compra_items ADD COLUMN IF NOT EXISTS costo_real DOUBLE PRECISION;');
      // Compra por paquete: cuántas unidades trae el paquete (0 = se compra por unidad) y cómo se llama
      await db.execute('ALTER TABLE insumos ADD COLUMN IF NOT EXISTS unidades_por_paquete DOUBLE PRECISION NOT NULL DEFAULT 0;');
      await db.execute('ALTER TABLE insumos ADD COLUMN IF NOT EXISTS nombre_paquete TEXT;');
      await db.execute('ALTER TABLE ordenes_compra_items ADD COLUMN IF NOT EXISTS unidades_por_paquete DOUBLE PRECISION;');
      await db.execute('ALTER TABLE ordenes_compra_items ADD COLUMN IF NOT EXISTS nombre_paquete TEXT;');
      // Proveedores y datos de la orden de compra (proveedor y notas)
      await db.execute(`CREATE TABLE IF NOT EXISTS proveedores (
        id SERIAL PRIMARY KEY,
        nombre VARCHAR(120) NOT NULL,
        telefono VARCHAR(40),
        nit VARCHAR(40),
        contacto VARCHAR(120),
        notas TEXT,
        activo BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )`);
      await db.execute('ALTER TABLE ordenes_compra ADD COLUMN IF NOT EXISTS proveedor_id INT REFERENCES proveedores(id) ON DELETE SET NULL;');
      await db.execute('ALTER TABLE ordenes_compra ADD COLUMN IF NOT EXISTS proveedor_nombre TEXT;');
      await db.execute('ALTER TABLE ordenes_compra ADD COLUMN IF NOT EXISTS notas TEXT;');
      await db.execute("ALTER TABLE ordenes_compra ADD COLUMN IF NOT EXISTS moneda_precios VARCHAR(10) DEFAULT 'COP';");
      await db.execute('ALTER TABLE ordenes_compra ADD COLUMN IF NOT EXISTS tasa_precios DOUBLE PRECISION DEFAULT 1;');
      await db.execute('ALTER TABLE ordenes_compra ADD COLUMN IF NOT EXISTS pagos TEXT;');
      await db.execute('ALTER TABLE ordenes_compra_items ADD COLUMN IF NOT EXISTS costo_original DOUBLE PRECISION;');
      // Categorías de productos editables (nombre, ícono y orden en el POS)
      await db.execute(`CREATE TABLE IF NOT EXISTS categorias_productos (
        id SERIAL PRIMARY KEY,
        nombre VARCHAR(40) NOT NULL UNIQUE,
        icono VARCHAR(40) DEFAULT 'tag',
        orden INT DEFAULT 0
      )`);
      // Código único de cada venta (lo genera la tablet): evita duplicar ventas hechas sin internet
      await db.execute('ALTER TABLE ventas ADD COLUMN IF NOT EXISTS uid TEXT;');
      await db.execute('CREATE UNIQUE INDEX IF NOT EXISTS ventas_uid_unico ON ventas(uid) WHERE uid IS NOT NULL;');

      // Tasa de cambio del día fijada por el administrador (con historial)
      await db.execute(`CREATE TABLE IF NOT EXISTS tasas_cambio (
        id SERIAL PRIMARY KEY,
        fecha TEXT NOT NULL,
        usd DOUBLE PRECISION NOT NULL CHECK (usd > 0),
        ves DOUBLE PRECISION NOT NULL CHECK (ves > 0),
        usuario_id INT,
        usuario_nombre TEXT,
        creado_en TEXT
      )`);
      await crearTablasConteos();
      await crearTablaVentasEspera();
      await db.execute('ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS activo INTEGER NOT NULL DEFAULT 1');
      await crearTablaAjustesTesoreria();
      await crearTablaAplicacionesAbono();
      await crearTablaDeudasPerdidas();
      // Insumos que no se cuentan en inventario (agua, hielo): siguen en la receta, no se descuentan
      await db.execute('ALTER TABLE insumos ADD COLUMN IF NOT EXISTS sin_inventario INTEGER NOT NULL DEFAULT 0');
      await crearTablasBolsillos();
      await db.execute('ALTER TABLE ventas ADD COLUMN IF NOT EXISTS fecha_anulacion TIMESTAMP');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS detalle_declarado TEXT');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS revision TEXT');

      // Desglose del arqueo de cada turno (ventas vs abonos) para el cierre consolidado
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS declarado_ventas_cop DOUBLE PRECISION;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS declarado_abonos_cop DOUBLE PRECISION;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS diferencia_ventas_cop DOUBLE PRECISION;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS diferencia_abonos_cop DOUBLE PRECISION;');
      // Tasa con la que se cerró cada turno (para reconstruir su ticket tal cual)
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS tasa_usd DOUBLE PRECISION;');
      await db.execute('ALTER TABLE sesiones_caja ADD COLUMN IF NOT EXISTS tasa_ves DOUBLE PRECISION;');

      // Las deudas manuales se guardan en abonos_credito con monto negativo:
      // eliminar el CHECK (monto_total_cop > 0) si todavía existe.
      await db.execute(`
        DO $$
        DECLARE r record;
        BEGIN
          FOR r IN
            SELECT conname FROM pg_constraint
            WHERE conrelid = 'abonos_credito'::regclass
              AND contype = 'c'
              AND pg_get_constraintdef(oid) ILIKE '%monto_total_cop%'
          LOOP
            EXECUTE 'ALTER TABLE abonos_credito DROP CONSTRAINT ' || quote_ident(r.conname);
          END LOOP;
        END $$;
      `);

      // Las transferencias mueven saldos SOLO por este trigger (el controlador ya no
      // hace UPDATE manual). Se asegura que exista para no perder movimientos.
      await db.execute(`
        CREATE OR REPLACE FUNCTION func_tesoreria_transferencia()
        RETURNS TRIGGER AS $$
        BEGIN
          UPDATE cuentas_bancarias SET saldo = saldo - NEW.monto_origen WHERE nombre = NEW.cuenta_origen;
          UPDATE cuentas_bancarias SET saldo = saldo + NEW.monto_destino WHERE nombre = NEW.cuenta_destino;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
      `);
      await db.execute('DROP TRIGGER IF EXISTS trg_tesoreria_transferencia ON movimientos_tesoreria;');
      await db.execute(`CREATE TRIGGER trg_tesoreria_transferencia
        AFTER INSERT ON movimientos_tesoreria
        FOR EACH ROW EXECUTE FUNCTION func_tesoreria_transferencia();`);

      console.log('   ✅ Esquema PostgreSQL verificado y migrado.');

      // Tablas para WhatsApp (recordatorios automáticos + sesión persistente)
      await db.execute(`CREATE TABLE IF NOT EXISTS whatsapp_sessions (
        session_name VARCHAR(255) PRIMARY KEY,
        session_data JSONB NOT NULL,
        updated_at TIMESTAMP DEFAULT NOW()
      )`);
      await db.execute(`CREATE TABLE IF NOT EXISTS whatsapp_logs (
        id SERIAL PRIMARY KEY,
        telefono VARCHAR(20),
        mensaje TEXT,
        estado VARCHAR(20),
        fecha TIMESTAMP DEFAULT NOW()
      )`);
      // Mensajes enviados, para reenviarlos si el teléfono del cliente no logró descifrarlos
      await db.execute(`CREATE TABLE IF NOT EXISTS whatsapp_mensajes (
        id TEXT PRIMARY KEY,
        jid TEXT,
        contenido TEXT NOT NULL,
        fecha TIMESTAMP DEFAULT NOW()
      )`);
      await db.execute(`CREATE TABLE IF NOT EXISTS configuracion (
        clave VARCHAR(255) PRIMARY KEY,
        valor TEXT
      )`);
    } catch(e) {
      console.log('   ⚠️ Migración PostgreSQL ignorada o error:', e.message);
    }
    return;
  }

  console.log('💾 Inicializando base de datos SQLite...');

  try {
    // 1. Crear tablas si no existen
    await createTables();
    
    // 2. Crear trigger de descuento de inventario
    await createTriggers();

    // 3. Verificar si hay datos — si la BD está vacía, insertar seed data
    const productos = await db.query('SELECT COUNT(*) as count FROM productos');
    if (productos[0].count === 0) {
      console.log('🌱 Base de datos vacía. No se insertarán datos semilla por petición del usuario.');
      // await seedData();
      
      // Pero sí insertamos los bancos por defecto si no existen
      const bancos = await db.query('SELECT COUNT(*) as count FROM cuentas_bancarias');
      if (bancos[0].count === 0) {
        console.log('🏦 Insertando cuentas bancarias por defecto...');
        await db.execute("INSERT INTO cuentas_bancarias (nombre, moneda, saldo) VALUES ('Efectivo COP', 'COP', 0)");
        await db.execute("INSERT INTO cuentas_bancarias (nombre, moneda, saldo) VALUES ('Bancolombia', 'COP', 0)");
        await db.execute("INSERT INTO cuentas_bancarias (nombre, moneda, saldo) VALUES ('Efectivo USD', 'USD', 0)");
        await db.execute("INSERT INTO cuentas_bancarias (nombre, moneda, saldo) VALUES ('Zelle', 'USD', 0)");
        await db.execute("INSERT INTO cuentas_bancarias (nombre, moneda, saldo) VALUES ('Pago Móvil', 'VES', 0)");
        await db.execute("INSERT INTO cuentas_bancarias (nombre, moneda, saldo) VALUES ('Binance', 'USDT', 0)");
      }
    } else {
      console.log('✅ Base de datos ya contiene datos. Omitiendo seed.');
    }

    // 4. Migraciones para columnas nuevas
    await runMigrations();

    // 5. Crear usuarios de turno por defecto si no existen
    await ensureDefaultUsers();

    console.log('✅ Inicialización de base de datos completada.');
  } catch (error) {
    console.error('❌ Error al inicializar la base de datos:', error);
    throw error;
  }
}

async function createTables() {
  // Usuarios
  await db.execute(`
    CREATE TABLE IF NOT EXISTS usuarios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      rol TEXT NOT NULL DEFAULT 'Cajero',
      turno TEXT NOT NULL DEFAULT 'Mañana',
      debe_cambiar_password INTEGER DEFAULT 1,
      intentos_fallidos INTEGER DEFAULT 0,
      bloqueado_hasta BIGINT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Insumos (Materia Prima)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS insumos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL UNIQUE,
      unidad_medida TEXT NOT NULL,
      stock_actual REAL NOT NULL DEFAULT 0.0,
      stock_minimo REAL NOT NULL DEFAULT 0.0,
      stock_fijo REAL NOT NULL DEFAULT 0.0,
      costo_unitario REAL NOT NULL DEFAULT 0.0,
      es_para_batidos BOOLEAN DEFAULT 0,
      es_base_liquida BOOLEAN DEFAULT 0,
      es_sabor_batido BOOLEAN DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Mermas (Pérdidas de inventario)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS mermas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      insumo_id INTEGER NOT NULL,
      cantidad REAL NOT NULL CHECK (cantidad > 0.0),
      motivo TEXT NOT NULL,
      costo REAL NOT NULL DEFAULT 0.0,
      descontar_ganancia INTEGER DEFAULT 0,
      fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (insumo_id) REFERENCES insumos(id) ON DELETE CASCADE
    )
  `);

  // Productos (Catálogo)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS productos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL UNIQUE,
      categoria TEXT NOT NULL DEFAULT 'General',
      costo_produccion REAL NOT NULL DEFAULT 0.0,
      precio_venta REAL NOT NULL DEFAULT 0.0,
      activo BOOLEAN DEFAULT 1,
      es_batido BOOLEAN DEFAULT 0,
      receta_base_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (receta_base_id) REFERENCES recetas_base(id) ON DELETE SET NULL
    )
  `);

  // Recetas Base (Plantillas)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS recetas_base (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL UNIQUE,
      costo_total REAL DEFAULT 0.0,
      activa_batido BOOLEAN DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS recetas_base_insumos (
      receta_base_id INTEGER NOT NULL,
      insumo_id INTEGER NOT NULL,
      cantidad REAL NOT NULL CHECK (cantidad > 0.0),
      PRIMARY KEY (receta_base_id, insumo_id),
      FOREIGN KEY (receta_base_id) REFERENCES recetas_base(id) ON DELETE CASCADE,
      FOREIGN KEY (insumo_id) REFERENCES insumos(id) ON DELETE CASCADE
    )
  `);

  // Migrations for new columns (ignoring errors if they already exist)
  
  if (usePostgres) {
    try { await db.execute('ALTER TABLE insumos ALTER COLUMN costo_unitario TYPE DOUBLE PRECISION'); console.log('Migracion: costo_unitario -> DOUBLE PRECISION'); } catch(e) {}
    try { await db.execute('ALTER TABLE productos ALTER COLUMN costo_produccion TYPE DOUBLE PRECISION'); } catch(e) {}
    try { await db.execute('ALTER TABLE productos ALTER COLUMN precio_venta TYPE DOUBLE PRECISION'); } catch(e) {}
  }
  try { await db.execute('ALTER TABLE insumos ADD COLUMN es_para_batidos BOOLEAN DEFAULT 0'); } catch (e) {}
  try { await db.execute('ALTER TABLE insumos ADD COLUMN es_base_liquida BOOLEAN DEFAULT 0'); } catch (e) {}
  try { await db.execute('ALTER TABLE insumos ADD COLUMN es_sabor_batido BOOLEAN DEFAULT 0'); } catch (e) {}
  try { await db.execute('ALTER TABLE recetas_base ADD COLUMN costo_total REAL DEFAULT 0.0'); } catch (e) {}
  try { await db.execute('ALTER TABLE recetas_base ADD COLUMN activa_batido BOOLEAN DEFAULT 0'); } catch (e) {}

  // Recetas (Relación Producto - Insumo)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS recetas (
      producto_id INTEGER NOT NULL,
      insumo_id INTEGER NOT NULL,
      cantidad REAL NOT NULL CHECK (cantidad > 0.0),
      PRIMARY KEY (producto_id, insumo_id),
      FOREIGN KEY (producto_id) REFERENCES productos(id) ON DELETE CASCADE,
      FOREIGN KEY (insumo_id) REFERENCES insumos(id) ON DELETE CASCADE
    )
  `);

  // Clientes (Líneas de Crédito)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS clientes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      identificacion TEXT NOT NULL UNIQUE,
      telefono TEXT,
      limite_credito REAL NOT NULL DEFAULT 0.0,
      saldo_deudor REAL NOT NULL DEFAULT 0.0,
      permite_saldo_favor INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // WhatsApp (recordatorios automáticos + sesión persistente)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS whatsapp_sessions (
      session_name TEXT PRIMARY KEY,
      session_data TEXT NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await db.execute(`
    CREATE TABLE IF NOT EXISTS whatsapp_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      telefono TEXT,
      mensaje TEXT,
      estado TEXT,
      fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  // Mensajes enviados, para reenviarlos si el teléfono del cliente no logró descifrarlos
  await db.execute(`
    CREATE TABLE IF NOT EXISTS whatsapp_mensajes (
      id TEXT PRIMARY KEY,
      jid TEXT,
      contenido TEXT NOT NULL,
      fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await db.execute(`
    CREATE TABLE IF NOT EXISTS configuracion (
      clave TEXT PRIMARY KEY,
      valor TEXT
    )
  `);

  // Ventas (Cabecera)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS ventas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      tipo_transaccion TEXT NOT NULL DEFAULT 'Venta',
      total REAL NOT NULL DEFAULT 0.0,
      tasa_cambio REAL NOT NULL DEFAULT 1.0,
      cliente_id INTEGER,
      notas TEXT,
      FOREIGN KEY (cliente_id) REFERENCES clientes(id) ON DELETE SET NULL
    )
  `);

  // Asegurar que la columna tipo_transaccion exista (en caso de BD existente)
  try {
    await db.execute("ALTER TABLE ventas ADD COLUMN tipo_transaccion TEXT NOT NULL DEFAULT 'Venta'");
  } catch (e) {
    // La columna ya existe
  }

  // Detalle de Ventas
  await db.execute(`
    CREATE TABLE IF NOT EXISTS detalle_ventas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      venta_id INTEGER NOT NULL,
      producto_id INTEGER NOT NULL,
      cantidad REAL NOT NULL CHECK (cantidad > 0.0),
      precio_unitario REAL NOT NULL,
      subtotal REAL NOT NULL,
      costo_unitario REAL,
      receta_base_ids TEXT,
      FOREIGN KEY (venta_id) REFERENCES ventas(id) ON DELETE CASCADE,
      FOREIGN KEY (producto_id) REFERENCES productos(id) ON DELETE RESTRICT
    )
  `);

  try { await db.execute('ALTER TABLE detalle_ventas ADD COLUMN costo_unitario REAL'); } catch (e) {}
  try { await db.execute('ALTER TABLE detalle_ventas ADD COLUMN receta_base_ids TEXT'); } catch (e) {}

  // Pagos de Ventas (Multimoneda)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS pagos_ventas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      venta_id INTEGER NOT NULL,
      metodo_pago TEXT NOT NULL,
      moneda TEXT NOT NULL,
      monto_original REAL NOT NULL CHECK (monto_original > 0.0),
      tasa_cambio REAL NOT NULL DEFAULT 1.0,
      monto_base REAL NOT NULL CHECK (monto_base >= 0.0),
      referencia TEXT,
      fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (venta_id) REFERENCES ventas(id) ON DELETE CASCADE
    )
  `);

  // Abonos de Crédito
  await db.execute(`
    CREATE TABLE IF NOT EXISTS abonos_credito (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cliente_id INTEGER NOT NULL,
      monto_total_cop REAL NOT NULL CHECK (monto_total_cop <> 0.0),
      fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      notas TEXT,
      FOREIGN KEY (cliente_id) REFERENCES clientes(id) ON DELETE CASCADE
    )
  `);

  // Pagos de Abonos
  await db.execute(`
    CREATE TABLE IF NOT EXISTS pagos_abonos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      abono_id INTEGER NOT NULL,
      metodo_pago TEXT NOT NULL,
      moneda TEXT NOT NULL,
      monto_original REAL NOT NULL CHECK (monto_original > 0.0),
      tasa_cambio REAL NOT NULL DEFAULT 1.0,
      monto_base REAL NOT NULL CHECK (monto_base > 0.0),
      referencia TEXT,
      fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (abono_id) REFERENCES abonos_credito(id) ON DELETE CASCADE
    )
  `);

  // Gastos Operacionales y Nómina
  await db.execute(`
    CREATE TABLE IF NOT EXISTS gastos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sesion_caja_id INTEGER,
      orden_compra_id INTEGER,
      categoria TEXT NOT NULL,
      descripcion TEXT NOT NULL,
      monto REAL NOT NULL CHECK (monto > 0.0),
      moneda TEXT NOT NULL,
      tasa_cambio REAL NOT NULL DEFAULT 1.0,
      monto_cop REAL NOT NULL CHECK (monto_cop > 0.0),
      metodo_pago TEXT NOT NULL DEFAULT 'Efectivo COP',
      fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (sesion_caja_id) REFERENCES sesiones_caja(id) ON DELETE SET NULL
    )
  `);

  // Asegurar columna sesion_caja_id y metodo_pago en gastos
  try { await db.execute("ALTER TABLE gastos ADD COLUMN sesion_caja_id INTEGER REFERENCES sesiones_caja(id)"); } catch(e){}
  try { await db.execute("ALTER TABLE gastos ADD COLUMN metodo_pago TEXT NOT NULL DEFAULT 'Efectivo COP'"); } catch(e){}

  // Tesorería - Cuentas Bancarias
  await db.execute(`
    CREATE TABLE IF NOT EXISTS cuentas_bancarias (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL UNIQUE,
      moneda TEXT NOT NULL,
      saldo REAL NOT NULL DEFAULT 0.0
    )
  `);

  // Tesorería - Movimientos Internos
  await db.execute(`
    CREATE TABLE IF NOT EXISTS movimientos_tesoreria (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cuenta_origen TEXT NOT NULL,
      cuenta_destino TEXT NOT NULL,
      monto_origen REAL NOT NULL,
      monto_destino REAL NOT NULL,
      tasa_cambio REAL NOT NULL DEFAULT 1.0,
      motivo TEXT NOT NULL,
      fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Detalle de Ventas - Insumos Extras
  await db.execute(`
    CREATE TABLE IF NOT EXISTS detalle_ventas_extras (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      detalle_venta_id INTEGER NOT NULL,
      insumo_id INTEGER NOT NULL,
      cantidad REAL NOT NULL CHECK (cantidad > 0.0),
      precio_adicional REAL NOT NULL DEFAULT 0.0,
      FOREIGN KEY (detalle_venta_id) REFERENCES detalle_ventas(id) ON DELETE CASCADE,
      FOREIGN KEY (insumo_id) REFERENCES insumos(id) ON DELETE RESTRICT
    )
  `);

  // Arqueo y Sesiones de Caja (Turnos)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS sesiones_caja (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      usuario_id INTEGER NOT NULL,
      fecha_apertura TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      fecha_cierre TIMESTAMP,
      fondo_inicial_cop REAL NOT NULL DEFAULT 0.0,
      fondo_inicial_usd REAL NOT NULL DEFAULT 0.0,
      fondo_declarado_cop REAL DEFAULT 0.0,
      fondo_declarado_usd REAL DEFAULT 0.0,
      fondo_completo INTEGER DEFAULT 0,
      total_ventas_cop REAL DEFAULT 0.0,
      total_ventas_credito_cop REAL DEFAULT 0.0,
      total_abonos_cop REAL DEFAULT 0.0,
      total_gastos_cop REAL DEFAULT 0.0,
      diferencia_caja REAL,
      estado TEXT NOT NULL DEFAULT 'Abierta',
      FOREIGN KEY (usuario_id) REFERENCES usuarios(id)
    )
  `);

  // Órdenes de Compra (historial)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS ordenes_compra (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      metodo_pago TEXT NOT NULL,
      moneda TEXT NOT NULL,
      tasa_cambio REAL DEFAULT 1.0,
      total_cop REAL NOT NULL,
      sesion_caja_id INTEGER,
      afecta_inventario INTEGER DEFAULT 1,
      recibida INTEGER DEFAULT 0,
      FOREIGN KEY (sesion_caja_id) REFERENCES sesiones_caja(id) ON DELETE SET NULL
    )
  `);
  await db.execute(`
    CREATE TABLE IF NOT EXISTS ordenes_compra_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      orden_id INTEGER NOT NULL,
      insumo_id INTEGER NOT NULL,
      cantidad REAL NOT NULL,
      costo_unitario REAL NOT NULL,
      monto_cop REAL NOT NULL,
      cantidad_recibida REAL,
      FOREIGN KEY (orden_id) REFERENCES ordenes_compra(id) ON DELETE CASCADE,
      FOREIGN KEY (insumo_id) REFERENCES insumos(id) ON DELETE RESTRICT
    )
  `);

  console.log('   ✅ Tablas creadas/verificadas.');
}

async function runMigrations() {
  // Agregar columna 'turno' a sesiones_caja si no existe
  try { await db.execute("ALTER TABLE sesiones_caja ADD COLUMN turno TEXT NOT NULL DEFAULT 'Mañana'"); console.log('   🔄 Migración: columna turno agregada a sesiones_caja.'); } catch(e) {}
  // Agregar columna 'nombre_cajero' a sesiones_caja si no existe (para mostrar en UI)
  try { await db.execute("ALTER TABLE sesiones_caja ADD COLUMN nombre_cajero TEXT"); } catch(e) {}
  // Agregar columna 'password_hash' a usuarios si no existe
  try { await db.execute("ALTER TABLE usuarios ADD COLUMN password_hash TEXT"); console.log('   🔄 Migración: columna password_hash agregada a usuarios.'); } catch(e) {}
  // Agregar columna 'permisos' a usuarios si no existe
  try { 
    await db.execute("ALTER TABLE usuarios ADD COLUMN permisos TEXT NOT NULL DEFAULT '[\"pos\",\"caja\"]'"); 
    console.log('   🔄 Migración: columna permisos agregada a usuarios.'); 
    // Asegurar que los admins tengan permiso 'all'
    await db.execute("UPDATE usuarios SET permisos = '[\"all\"]' WHERE rol = 'Administrador'");
  } catch(e) {}
  // Agregar columna 'permite_saldo_favor' a clientes si no existe
  try { 
    await db.execute("ALTER TABLE clientes ADD COLUMN permite_saldo_favor INTEGER DEFAULT 0"); 
    console.log('   ✅ Migración: columna permite_saldo_favor agregada a clientes.'); 
  } catch(e) {}
  // Agregar columna 'stock_fijo' a insumos si no existe
  try { 
    await db.execute("ALTER TABLE insumos ADD COLUMN stock_fijo REAL NOT NULL DEFAULT 0.0"); 
    console.log('   🔄 Migración: columna stock_fijo agregada a insumos.'); 
  } catch(e) {}
  // Agregar columna 'fondo_inicial_usd' a sesiones_caja si no existe
  try { 
    await db.execute("ALTER TABLE sesiones_caja ADD COLUMN fondo_inicial_usd REAL NOT NULL DEFAULT 0.0"); 
    console.log('   🔄 Migración: columna fondo_inicial_usd agregada a sesiones_caja.'); 
  } catch(e) {}
  // Agregar columnas para base líquida de batidos en insumos
  try { 
    await db.execute("ALTER TABLE insumos ADD COLUMN es_base_liquida BOOLEAN DEFAULT 0"); 
    console.log('   🔄 Migración: columna es_base_liquida agregada a insumos.'); 
  } catch(e) {}
  try { 
    await db.execute("ALTER TABLE insumos ADD COLUMN cantidad_sola REAL NOT NULL DEFAULT 0"); 
    console.log('   🔄 Migración: columna cantidad_sola agregada a insumos.'); 
  } catch(e) {}
  try { 
    await db.execute("ALTER TABLE insumos ADD COLUMN es_sabor_batido BOOLEAN DEFAULT 0"); 
    console.log('   🔄 Migración: columna es_sabor_batido agregada a insumos.'); 
  } catch(e) {}
  try { 
    await db.execute("ALTER TABLE insumos ADD COLUMN cantidad_combinada REAL NOT NULL DEFAULT 0"); 
    console.log('   🔄 Migración: columna cantidad_combinada agregada a insumos.'); 
  } catch(e) {}

  // Agregar columnas de desglose de pagos a sesiones_caja
  try { 
    await db.execute("ALTER TABLE sesiones_caja ADD COLUMN declarado_efectivo_bs REAL DEFAULT 0.0"); 
  } catch(e) {}
  try { 
    await db.execute("ALTER TABLE sesiones_caja ADD COLUMN declarado_zelle REAL DEFAULT 0.0"); 
  } catch(e) {}
  try { 
    await db.execute("ALTER TABLE sesiones_caja ADD COLUMN declarado_binance REAL DEFAULT 0.0"); 
  } catch(e) {}
  try { 
    await db.execute("ALTER TABLE sesiones_caja ADD COLUMN declarado_efectivo_pesos REAL DEFAULT 0.0"); 
  } catch(e) {}
  try { 
    await db.execute("ALTER TABLE sesiones_caja ADD COLUMN declarado_bancolombia REAL DEFAULT 0.0"); 
  } catch(e) {}

  // Pago Móvil declarado en el cierre de caja
  try { 
    await db.execute("ALTER TABLE sesiones_caja ADD COLUMN declarado_pago_movil REAL DEFAULT 0.0"); 
  } catch(e) {}

  // Efectivo USD declarado en el cierre de caja
  try { 
    await db.execute("ALTER TABLE sesiones_caja ADD COLUMN declarado_efectivo_usd REAL DEFAULT 0.0"); 
  } catch(e) {}

  // Ventas a crédito (cuentas por cobrar) del turno, separadas de las ventas de contado
  try {
    await db.execute("ALTER TABLE sesiones_caja ADD COLUMN total_ventas_credito_cop REAL DEFAULT 0.0");
    console.log('   🔄 Migración: columna total_ventas_credito_cop agregada a sesiones_caja.');
  } catch(e) {}

  // Fondo declarado al cierre (pesos y dólares)
  try { await db.execute("ALTER TABLE sesiones_caja ADD COLUMN fondo_declarado_cop REAL DEFAULT 0.0"); } catch(e) {}
  try { await db.execute("ALTER TABLE sesiones_caja ADD COLUMN fondo_declarado_usd REAL DEFAULT 0.0"); } catch(e) {}
  try { await db.execute("ALTER TABLE sesiones_caja ADD COLUMN fondo_completo INTEGER DEFAULT 0"); } catch(e) {}
  try { await db.execute("ALTER TABLE sesiones_caja ADD COLUMN total_abonos_cop REAL DEFAULT 0.0"); } catch(e) {}

  // Migraciones para Batido Combinado
  try {
    await db.execute("ALTER TABLE productos ADD COLUMN es_combinado BOOLEAN DEFAULT 0");
    console.log('   🔄 Migración: columna es_combinado agregada a productos.');
  } catch(e) {}
  try {
    await db.execute("ALTER TABLE detalle_ventas ADD COLUMN insumos_manuales TEXT");
    console.log('   🔄 Migración: columna insumos_manuales agregada a detalle_ventas.');
  } catch(e) {}
  try {
    await db.execute("ALTER TABLE sesiones_caja ADD COLUMN costo_produccion REAL DEFAULT 0.0");
    console.log('   🔄 Migración: columna costo_produccion agregada a sesiones_caja.');
  } catch(e) {}
  try {
    await db.execute("ALTER TABLE sesiones_caja ADD COLUMN utilidad_neta REAL DEFAULT 0.0");
    console.log('   🔄 Migración: columna utilidad_neta agregada a sesiones_caja.');
  } catch(e) {}
  try {
    await db.execute("ALTER TABLE sesiones_caja ADD COLUMN declarado_cop REAL DEFAULT 0.0");
    console.log('   🔄 Migración: columna declarado_cop agregada a sesiones_caja.');
  } catch(e) {}

  // Seguridad de login: cambio de contraseña obligatorio + bloqueo por intentos fallidos
  try { await db.execute("ALTER TABLE usuarios ADD COLUMN debe_cambiar_password INTEGER DEFAULT 1"); } catch(e) {}
  try { await db.execute("ALTER TABLE usuarios ADD COLUMN intentos_fallidos INTEGER DEFAULT 0"); } catch(e) {}
  try { await db.execute("ALTER TABLE usuarios ADD COLUMN bloqueado_hasta BIGINT"); } catch(e) {}
  // Consumo real de insumos por línea de venta (para anular exactamente lo descontado)
  try { await db.execute("ALTER TABLE detalle_ventas ADD COLUMN consumo_insumos TEXT"); } catch(e) {}
  try { await db.execute("ALTER TABLE detalle_ventas ADD COLUMN opcion_leche TEXT"); } catch(e) {}
  // Código único de cada venta (lo genera la tablet): evita registrar dos veces una venta
  // hecha sin internet que se reintenta al volver la conexión
  try { await db.execute("ALTER TABLE ventas ADD COLUMN uid TEXT"); } catch(e) {}
  await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS ventas_uid_unico ON ventas(uid) WHERE uid IS NOT NULL");
  // Tasa de cambio del día fijada por el administrador (con historial)
  await db.execute(`CREATE TABLE IF NOT EXISTS tasas_cambio (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fecha TEXT NOT NULL,
    usd REAL NOT NULL CHECK (usd > 0),
    ves REAL NOT NULL CHECK (ves > 0),
    usuario_id INTEGER,
    usuario_nombre TEXT,
    creado_en TEXT
  )`);
  await crearTablasConteos();
  await crearTablaVentasEspera();
  // Usuarios desactivados (no se borran: se conserva su historial)
  try { await db.execute('ALTER TABLE usuarios ADD COLUMN activo INTEGER NOT NULL DEFAULT 1'); } catch (e) { /* ya existe */ }
  await crearTablaAjustesTesoreria();
  await crearTablaAplicacionesAbono();
  await crearTablaDeudasPerdidas();
  // Insumos que no se cuentan en inventario (agua, hielo): siguen en la receta, no se descuentan
  try { await db.execute('ALTER TABLE insumos ADD COLUMN sin_inventario INTEGER NOT NULL DEFAULT 0'); } catch (e) { /* ya existe */ }
  await crearTablasBolsillos();
  // Cuándo se anuló cada venta (para la lista de movimientos de Tesorería)
  try { await db.execute('ALTER TABLE ventas ADD COLUMN fecha_anulacion TIMESTAMP'); } catch (e) { /* ya existe */ }
  // Pagos que el cajero agregó uno por uno en el cierre (para el ticket del turno)
  try { await db.execute('ALTER TABLE sesiones_caja ADD COLUMN detalle_declarado TEXT'); } catch (e) { /* ya existe */ }
  try { await db.execute('ALTER TABLE sesiones_caja ADD COLUMN revision TEXT'); } catch (e) { /* ya existe */ }
  // Desglose del arqueo de cada turno (ventas vs abonos) para el cierre consolidado
  try { await db.execute("ALTER TABLE sesiones_caja ADD COLUMN declarado_ventas_cop REAL"); } catch(e) {}
  try { await db.execute("ALTER TABLE sesiones_caja ADD COLUMN declarado_abonos_cop REAL"); } catch(e) {}
  try { await db.execute("ALTER TABLE sesiones_caja ADD COLUMN diferencia_ventas_cop REAL"); } catch(e) {}
  try { await db.execute("ALTER TABLE sesiones_caja ADD COLUMN diferencia_abonos_cop REAL"); } catch(e) {}
  // Tasa con la que se cerró cada turno (para reconstruir su ticket tal cual)
  try { await db.execute("ALTER TABLE sesiones_caja ADD COLUMN tasa_usd REAL"); } catch(e) {}
  try { await db.execute("ALTER TABLE sesiones_caja ADD COLUMN tasa_ves REAL"); } catch(e) {}

  // Las deudas manuales se registran en abonos_credito con monto NEGATIVO, pero la tabla
  // original exigía monto > 0 y la operación fallaba siempre. SQLite no permite quitar un
  // CHECK, así que se reconstruye la tabla conservando todos los datos.
  const abonosDef = await db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'abonos_credito'");
  if (abonosDef.length > 0 && /monto_total_cop\s*>\s*0/i.test(abonosDef[0].sql)) {
    const nuevaDef = abonosDef[0].sql
      .replace(/monto_total_cop\s*>\s*0(\.0+)?/i, 'monto_total_cop <> 0.0')
      .replace(/CREATE TABLE\s+(IF NOT EXISTS\s+)?"?abonos_credito"?/i, 'CREATE TABLE abonos_credito_nueva');
    await db.transaction(async (tx) => {
      await tx.execute(nuevaDef);
      await tx.execute('INSERT INTO abonos_credito_nueva SELECT * FROM abonos_credito');
      await tx.execute('DROP TABLE abonos_credito');
      await tx.execute('ALTER TABLE abonos_credito_nueva RENAME TO abonos_credito');
    });
    console.log('   🔄 Migración: abonos_credito ahora acepta deudas manuales (monto negativo).');
  }
  // La orden de compra ya no suma stock: columna para saber si una orden antigua sí lo hizo.
  try { await db.execute("ALTER TABLE ordenes_compra ADD COLUMN afecta_inventario INTEGER DEFAULT 1"); console.log('   🔄 Migración: columna afecta_inventario agregada a ordenes_compra.'); } catch(e) {}
  // Enlace entre el gasto (reposición) y su orden de compra para poder devolver la plata al borrar.
  try { await db.execute("ALTER TABLE gastos ADD COLUMN orden_compra_id INTEGER"); console.log('   🔄 Migración: columna orden_compra_id agregada a gastos.'); } catch(e) {}
  // Recepción de mercancía: marca la orden como recibida y guarda lo que en verdad llegó.
  try { await db.execute("ALTER TABLE ordenes_compra ADD COLUMN recibida INTEGER DEFAULT 0"); console.log('   🔄 Migración: columna recibida agregada a ordenes_compra.'); } catch(e) {}
  try { await db.execute("ALTER TABLE ordenes_compra_items ADD COLUMN cantidad_recibida REAL"); console.log('   🔄 Migración: columna cantidad_recibida agregada a ordenes_compra_items.'); } catch(e) {}
  // Costo unitario que en verdad se pagó al recibir (si costó más o menos que lo pedido)
  try { await db.execute("ALTER TABLE ordenes_compra_items ADD COLUMN costo_real REAL"); console.log('   🔄 Migración: columna costo_real agregada a ordenes_compra_items.'); } catch(e) {}
  // Compra por paquete: cuántas unidades trae el paquete (0 = se compra por unidad) y cómo se llama
  try { await db.execute("ALTER TABLE insumos ADD COLUMN unidades_por_paquete REAL NOT NULL DEFAULT 0"); } catch(e) {}
  try { await db.execute("ALTER TABLE insumos ADD COLUMN nombre_paquete TEXT"); } catch(e) {}
  try { await db.execute("ALTER TABLE ordenes_compra_items ADD COLUMN unidades_por_paquete REAL"); } catch(e) {}
  try { await db.execute("ALTER TABLE ordenes_compra_items ADD COLUMN nombre_paquete TEXT"); } catch(e) {}
  // Proveedores y datos de la orden de compra (proveedor y notas)
  await db.execute(`CREATE TABLE IF NOT EXISTS proveedores (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre TEXT NOT NULL,
    telefono TEXT,
    nit TEXT,
    contacto TEXT,
    notas TEXT,
    activo INTEGER DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  try { await db.execute("ALTER TABLE ordenes_compra ADD COLUMN proveedor_id INTEGER REFERENCES proveedores(id) ON DELETE SET NULL"); } catch(e) {}
  try { await db.execute("ALTER TABLE ordenes_compra ADD COLUMN proveedor_nombre TEXT"); } catch(e) {}
  try { await db.execute("ALTER TABLE ordenes_compra ADD COLUMN notas TEXT"); } catch(e) {}
  try { await db.execute("ALTER TABLE ordenes_compra ADD COLUMN moneda_precios TEXT DEFAULT 'COP'"); } catch(e) {}
  try { await db.execute("ALTER TABLE ordenes_compra ADD COLUMN tasa_precios REAL DEFAULT 1"); } catch(e) {}
  try { await db.execute("ALTER TABLE ordenes_compra ADD COLUMN pagos TEXT"); } catch(e) {}
  try { await db.execute("ALTER TABLE ordenes_compra_items ADD COLUMN costo_original REAL"); } catch(e) {}
  // Categorías de productos editables (nombre, ícono y orden en el POS)
  await db.execute(`CREATE TABLE IF NOT EXISTS categorias_productos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre TEXT NOT NULL UNIQUE,
    icono TEXT DEFAULT 'tag',
    orden INTEGER DEFAULT 0
  )`);
  // Mermas: costo de la pérdida + flag para decidir si se descuenta de la ganancia
  try { await db.execute("ALTER TABLE mermas ADD COLUMN costo REAL NOT NULL DEFAULT 0.0"); console.log('   🔄 Migración: columna costo agregada a mermas.'); } catch(e) {}
  try { await db.execute("ALTER TABLE mermas ADD COLUMN descontar_ganancia INTEGER DEFAULT 0"); console.log('   🔄 Migración: columna descontar_ganancia agregada a mermas.'); } catch(e) {}
  try { await db.execute("UPDATE mermas SET costo = (SELECT costo_unitario FROM insumos WHERE insumos.id = mermas.insumo_id) WHERE costo = 0"); } catch(e) {}
}

async function ensureDefaultUsers() {
  const usuarios = await db.query('SELECT COUNT(*) as count FROM usuarios');
  if (usuarios[0].count === 0) {
    console.log('   👤 Creando usuarios de turno por defecto...');
    const hash1234 = await bcrypt.hash('1234', 10);
    await db.execute(
      "INSERT INTO usuarios (nombre, rol, turno, password_hash, permisos) VALUES ('Cajero Mañana', 'Cajero', 'Mañana', ?, '[\"pos\",\"caja\"]')",
      [hash1234]
    );
    await db.execute(
      "INSERT INTO usuarios (nombre, rol, turno, password_hash, permisos) VALUES ('Cajero Tarde', 'Cajero', 'Tarde', ?, '[\"pos\",\"caja\"]')",
      [hash1234]
    );
    console.log('   ✅ Usuarios creados con contraseña por defecto: 1234');
  } else {
    // Asegurar que los usuarios existentes tengan contraseña si no la tienen
    const sinPass = await db.query('SELECT id FROM usuarios WHERE password_hash IS NULL');
    if (sinPass.length > 0) {
      const hash1234 = await bcrypt.hash('1234', 10);
      for (const u of sinPass) {
        await db.execute('UPDATE usuarios SET password_hash = ? WHERE id = ?', [hash1234, u.id]);
      }
      console.log(`   🔄 Contraseña 1234 asignada a ${sinPass.length} usuario(s) sin contraseña.`);
    }
  }

  // Asegurar que el Administrador existe
  const adminQuery = await db.query("SELECT COUNT(*) as count FROM usuarios WHERE rol = 'Administrador'");
  if (adminQuery[0].count === 0) {
    console.log('   👑 Creando usuario Administrador Principal...');
    const hashAdmin = await bcrypt.hash('admin123', 10);
    await db.execute(
      "INSERT INTO usuarios (nombre, rol, turno, password_hash, permisos) VALUES ('Admin Principal', 'Administrador', 'Completo', ?, '[\"all\"]')",
      [hashAdmin]
    );
  }
}
async function createTriggers() {
  // IMPORTANTE: Este trigger SOLO descuenta la receta individual (tabla `recetas`).
  // Las recetas base (fijas o dinámicas) y los insumos manuales se descuentan desde
  // salesController.js, de forma uniforme para SQLite y PostgreSQL.
  await db.execute("DROP TRIGGER IF EXISTS trg_descontar_inventario_venta");
  await db.execute(`
    CREATE TRIGGER trg_descontar_inventario_venta
    AFTER INSERT ON detalle_ventas
    FOR EACH ROW
    BEGIN
      UPDATE insumos
      SET stock_actual = stock_actual - (
        COALESCE((
          SELECT r.cantidad * NEW.cantidad
          FROM recetas r
          WHERE r.producto_id = NEW.producto_id AND r.insumo_id = insumos.id
        ), 0)
      ),
      updated_at = CURRENT_TIMESTAMP
      WHERE id IN (
        SELECT insumo_id FROM recetas WHERE producto_id = NEW.producto_id
      );
    END
  `);
  console.log('   ✅ Trigger de inventario (solo receta individual) aplicado.');

  // Trigger para descontar inventario de Extras
  try {
    await db.execute(`
      CREATE TRIGGER IF NOT EXISTS trg_descontar_extras_venta
      AFTER INSERT ON detalle_ventas_extras
      FOR EACH ROW
      BEGIN
        UPDATE insumos
        SET stock_actual = stock_actual - NEW.cantidad,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = NEW.insumo_id;
      END
    `);
  } catch(e) {}

  // Triggers de Tesorería (Saldos)
  try {
    // Cuando hay un pago de venta, entra dinero
    await db.execute(`
      CREATE TRIGGER IF NOT EXISTS trg_tesoreria_venta_in
      AFTER INSERT ON pagos_ventas
      FOR EACH ROW
      BEGIN
        UPDATE cuentas_bancarias
        SET saldo = saldo + NEW.monto_original
        WHERE nombre = NEW.metodo_pago;
      END
    `);
    
    // Cuando hay un abono, entra dinero
    await db.execute(`
      CREATE TRIGGER IF NOT EXISTS trg_tesoreria_abono_in
      AFTER INSERT ON pagos_abonos
      FOR EACH ROW
      BEGIN
        UPDATE cuentas_bancarias
        SET saldo = saldo + NEW.monto_original
        WHERE nombre = NEW.metodo_pago;
      END
    `);
    
    // Cuando hay un gasto, sale dinero
    await db.execute(`
      CREATE TRIGGER IF NOT EXISTS trg_tesoreria_gasto_out
      AFTER INSERT ON gastos
      FOR EACH ROW
      BEGIN
        UPDATE cuentas_bancarias
        SET saldo = saldo - NEW.monto
        WHERE nombre = NEW.metodo_pago;
      END
    `);
    
    // Movimientos Internos de Tesorería (Transfiere de una a otra)
    await db.execute(`
      CREATE TRIGGER IF NOT EXISTS trg_tesoreria_transferencia
      AFTER INSERT ON movimientos_tesoreria
      FOR EACH ROW
      BEGIN
        UPDATE cuentas_bancarias SET saldo = saldo - NEW.monto_origen WHERE nombre = NEW.cuenta_origen;
        UPDATE cuentas_bancarias SET saldo = saldo + NEW.monto_destino WHERE nombre = NEW.cuenta_destino;
      END
    `);
  } catch(e) {
    console.error('Error al crear triggers de tesorería', e);
  }
}

// Conteos físicos de inventario (ver controllers/conteoController.js). Son dos registros
// separados: el conteo de nevera de cada cierre de caja y el cierre de inventario mensual.
async function crearTablasConteos() {
  const pg = !!usePostgres;
  const id = pg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
  const num = pg ? 'DOUBLE PRECISION' : 'REAL';
  await db.execute(`CREATE TABLE IF NOT EXISTS conteos_nevera (
    id ${id},
    sesion_caja_id INTEGER NOT NULL UNIQUE,
    usuario_id INTEGER,
    usuario_nombre TEXT,
    fecha TEXT NOT NULL,
    recontado INTEGER NOT NULL DEFAULT 0,
    items_total INTEGER NOT NULL DEFAULT 0,
    items_con_diferencia INTEGER NOT NULL DEFAULT 0,
    faltante_cop ${num} NOT NULL DEFAULT 0,
    sobrante_cop ${num} NOT NULL DEFAULT 0
  )`);
  await db.execute(`CREATE TABLE IF NOT EXISTS conteos_nevera_items (
    id ${id},
    conteo_id INTEGER NOT NULL,
    insumo_id INTEGER,
    nombre TEXT NOT NULL,
    unidad TEXT,
    esperado ${num} NOT NULL,
    primer_conteo ${num},
    contado ${num} NOT NULL,
    diferencia ${num} NOT NULL,
    costo_unitario ${num} NOT NULL DEFAULT 0,
    decision TEXT,
    decidido_por TEXT,
    decidido_en TEXT
  )`);
  await db.execute('CREATE INDEX IF NOT EXISTS conteos_nevera_items_conteo ON conteos_nevera_items(conteo_id)');

  await db.execute(`CREATE TABLE IF NOT EXISTS cierres_inventario (
    id ${id},
    mes TEXT NOT NULL UNIQUE,
    estado TEXT NOT NULL DEFAULT 'borrador',
    usuario_id INTEGER,
    usuario_nombre TEXT,
    creado_en TEXT,
    cerrado_en TEXT,
    valor_sistema ${num},
    valor_contado ${num},
    faltante_cop ${num},
    sobrante_cop ${num},
    items_contados INTEGER,
    items_con_diferencia INTEGER,
    ajustado INTEGER NOT NULL DEFAULT 0,
    ajustado_por TEXT,
    ajustado_en TEXT
  )`);
  await db.execute(`CREATE TABLE IF NOT EXISTS cierres_inventario_items (
    id ${id},
    cierre_id INTEGER NOT NULL,
    insumo_id INTEGER NOT NULL,
    nombre TEXT NOT NULL,
    unidad TEXT,
    seccion TEXT,
    contado ${num},
    esperado ${num},
    diferencia ${num},
    costo_unitario ${num},
    UNIQUE (cierre_id, insumo_id)
  )`);
  // Quién autorizó con su clave el inventario que registró el cajero
  if (pg) await db.execute('ALTER TABLE cierres_inventario ADD COLUMN IF NOT EXISTS autorizado_por TEXT');
  else { try { await db.execute('ALTER TABLE cierres_inventario ADD COLUMN autorizado_por TEXT'); } catch (e) { /* ya existe */ } }
  // Veces que se reabrió para volver a contarlo (con la clave del admin) y copia de cada cierre anterior
  if (pg) await db.execute('ALTER TABLE cierres_inventario ADD COLUMN IF NOT EXISTS reaperturas INTEGER NOT NULL DEFAULT 0');
  else { try { await db.execute('ALTER TABLE cierres_inventario ADD COLUMN reaperturas INTEGER NOT NULL DEFAULT 0'); } catch (e) { /* ya existe */ } }
  // 1 = el stock se reajustó al conteo SIN registrar mermas (no resta de la ganancia del mes)
  if (pg) await db.execute('ALTER TABLE cierres_inventario ADD COLUMN IF NOT EXISTS ajuste_sin_descontar INTEGER NOT NULL DEFAULT 0');
  else { try { await db.execute('ALTER TABLE cierres_inventario ADD COLUMN ajuste_sin_descontar INTEGER NOT NULL DEFAULT 0'); } catch (e) { /* ya existe */ } }
  await db.execute(`CREATE TABLE IF NOT EXISTS cierres_inventario_reaperturas (
    id ${id},
    cierre_id INTEGER NOT NULL,
    mes TEXT NOT NULL,
    fecha TEXT NOT NULL,
    reabierto_por TEXT,
    autorizado_por TEXT,
    datos TEXT
  )`);
}

// Facturas en espera (pedidos con nombre del cliente para cobrar después; ver esperaController.js)
async function crearTablaVentasEspera() {
  const pg = !!usePostgres;
  await db.execute(`CREATE TABLE IF NOT EXISTS ventas_espera (
    id ${pg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT'},
    nombre TEXT NOT NULL,
    telefono TEXT,
    notas TEXT,
    items TEXT NOT NULL,
    total ${pg ? 'DOUBLE PRECISION' : 'REAL'} NOT NULL DEFAULT 0,
    resumen TEXT,
    usuario_id INTEGER,
    usuario_nombre TEXT,
    creado_en TEXT NOT NULL,
    actualizado_en TEXT
  )`);
}

// Qué compras a crédito (o deudas anotadas a mano) canceló cada abono.
// tipo: 'venta' (ref_id = ventas.id), 'deuda' (ref_id = abonos_credito.id de la deuda) o 'saldo'
// (deuda anterior sin detalle, ref_id = 0).
async function crearTablaAplicacionesAbono() {
  const pg = !!usePostgres;
  await db.execute(`CREATE TABLE IF NOT EXISTS abonos_aplicaciones (
    id ${pg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT'},
    abono_id INTEGER NOT NULL,
    tipo TEXT NOT NULL,
    ref_id INTEGER NOT NULL,
    monto_cop ${pg ? 'DOUBLE PRECISION' : 'REAL'} NOT NULL
  )`);
  await db.execute('CREATE INDEX IF NOT EXISTS idx_abonos_aplicaciones_abono ON abonos_aplicaciones (abono_id)');
}

// Deudas que el cliente no va a pagar ("pasar a pérdidas"): no se borran. Se guarda cuánto debía
// y el saldo del cliente queda en 0, así deja de sumar en cuentas por cobrar y recordatorios.
// Si después paga, "Recuperar" le devuelve el saldo (recuperada_en deja de ser NULL).
async function crearTablaDeudasPerdidas() {
  const pg = !!usePostgres;
  await db.execute(`CREATE TABLE IF NOT EXISTS deudas_perdidas (
    id ${pg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT'},
    cliente_id INTEGER NOT NULL,
    cliente_nombre TEXT,
    monto_cop ${pg ? 'DOUBLE PRECISION' : 'REAL'} NOT NULL CHECK (monto_cop > 0),
    motivo TEXT,
    usuario_nombre TEXT,
    fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    recuperada_en TIMESTAMP,
    recuperada_por TEXT
  )`);
  await db.execute('CREATE INDEX IF NOT EXISTS idx_deudas_perdidas_cliente ON deudas_perdidas (cliente_id)');
}

// Bolsillos de la tesorería: Reposición (el costo de lo vendido, para volver a comprar) y
// Ganancia (el resto). Lo que entra se reparte solo; aquí se guarda:
// - movimientos_bolsillo: plata que se pasa de un bolsillo al otro dentro de la misma cuenta.
// - columna "bolsillo" en gastos, transferencias y ajustes: de qué bolsillo sale (NULL = el de
//   siempre: compras de inventario de Reposición, lo demás de Ganancia; transferencias y cuadres
//   en la misma proporción que tenga la cuenta).
async function crearTablasBolsillos() {
  const pg = !!usePostgres;
  // Cierre de la semana (semanaController.js): lo que se escribe a mano (datos) y la foto al cerrar (resumen)
  await db.execute(`CREATE TABLE IF NOT EXISTS flujo_semanas (
    semana TEXT PRIMARY KEY,
    estado TEXT NOT NULL DEFAULT 'abierta',
    datos TEXT,
    resumen TEXT,
    fin_ms TEXT,
    cerrado_por TEXT,
    cerrado_en TEXT
  )`);
  await db.execute(`CREATE TABLE IF NOT EXISTS movimientos_bolsillo (
    id ${pg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT'},
    cuenta TEXT NOT NULL,
    desde TEXT NOT NULL,
    hacia TEXT NOT NULL,
    monto ${pg ? 'DOUBLE PRECISION' : 'REAL'} NOT NULL,
    motivo TEXT NOT NULL,
    usuario_id INTEGER,
    usuario_nombre TEXT,
    fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  for (const tabla of ['gastos', 'movimientos_tesoreria', 'ajustes_tesoreria']) {
    if (pg) await db.execute(`ALTER TABLE ${tabla} ADD COLUMN IF NOT EXISTS bolsillo TEXT`);
    else { try { await db.execute(`ALTER TABLE ${tabla} ADD COLUMN bolsillo TEXT`); } catch (e) { /* ya existe */ } }
  }
}

// Tesorería: cuadres con la realidad, aportes y retiros del dueño (no son ventas ni gastos)
async function crearTablaAjustesTesoreria() {
  const pg = !!usePostgres;
  const num = pg ? 'DOUBLE PRECISION' : 'REAL';
  await db.execute(`CREATE TABLE IF NOT EXISTS ajustes_tesoreria (
    id ${pg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT'},
    cuenta TEXT NOT NULL,
    tipo TEXT NOT NULL,
    monto ${num} NOT NULL,
    saldo_antes ${num},
    saldo_despues ${num},
    motivo TEXT NOT NULL,
    usuario_id INTEGER,
    usuario_nombre TEXT,
    fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
}

async function seedData() {
  console.log('   ✅ Datos semilla vacíos (listo para uso en producción).');
  
  // Crear usuario administrador por defecto si no existe
  const usuarios = await db.query('SELECT COUNT(*) as count FROM usuarios');
  if (usuarios[0].count === 0) {
    console.log('   👤 Creando usuario administrador por defecto...');
    await db.execute(
      "INSERT INTO usuarios (nombre, rol, turno) VALUES ('Admin Principal', 'Administrador', 'Completo')"
    );
  }
}

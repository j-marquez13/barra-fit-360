// Prueba de las categorías de productos editables (Cafés, Sodas…): crear, renombrar (los
// productos pasan al nombre nuevo), ordenar, borrar solo si están vacías, y "Nevera" protegida.
// Usa el admin de flujos.test.mjs. Uso: npm test   (ver tests/run.mjs)
const BASE = process.argv[2] || 'http://localhost:3999';
let fallos = 0;
const check = (n, c, i = '') => { console.log((c ? '  OK   ' : '  FALLA ') + n + (c ? '' : '  -> ' + JSON.stringify(i))); if (!c) fallos++; };
async function api(method, path, body, token) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { 'x-auth-token': token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
}

const t = (await api('POST', '/api/auth/login', { usuario: 'Admin Principal', password: 'AdminPrueba1' })).data.token;
const lista = async () => (await api('GET', '/api/categorias-productos', null, t)).data;

let cats = await lista();
check('vienen las categorías de siempre', ['Batidos', 'Nevera', 'Extras', 'Meriendas'].every(n => cats.some(c => c.nombre === n)), cats.map(c => c.nombre));
check('Nevera está protegida', cats.find(c => c.nombre === 'Nevera').protegida === true, cats);

let r = await api('POST', '/api/categorias-productos', { nombre: '  Cafés ', icono: 'coffee' }, t);
check('crear "Cafés"', r.status === 201 && r.data.categoria.nombre === 'Cafés' && r.data.categoria.icono === 'coffee', r);
const cafes = r.data.categoria.id;
r = await api('POST', '/api/categorias-productos', { nombre: 'cafés' }, t);
check('nombre repetido -> 409', r.status === 409, r);
r = await api('POST', '/api/categorias-productos', { nombre: 'Todos' }, t);
check('"Todos" no se puede usar -> 400', r.status === 400, r);
r = await api('POST', '/api/categorias-productos', { nombre: 'Sodas', icono: '<script>' }, t);
check('ícono raro se cambia por "tag"', r.status === 201 && r.data.categoria.icono === 'tag', r);
const sodas = r.data.categoria.id;

// Sale en /api/productos aunque aún no tenga productos
let prods = (await api('GET', '/api/productos', null, t)).data;
check('/api/productos trae categorias_info con Cafés', prods.categorias_info.some(c => c.nombre === 'Cafés' && c.icono === 'coffee'), prods.categorias_info);

r = await api('POST', '/api/productos', { nombre: 'Latte prueba', categoria: 'Cafés', precio_venta: 8000, costo_produccion: 2500 }, t);
check('crear producto en Cafés', r.status === 201 || r.status === 200, r);
cats = await lista();
check('Cafés cuenta 1 producto', cats.find(c => c.id === cafes).num_productos === 1, cats);

r = await api('DELETE', `/api/categorias-productos/${cafes}`, null, t);
check('no se borra con productos -> 409', r.status === 409, r);

r = await api('PUT', `/api/categorias-productos/${cafes}`, { nombre: 'Cafés y Matcha', icono: 'leaf' }, t);
check('renombrar a "Cafés y Matcha"', r.status === 200, r);
prods = (await api('GET', '/api/productos', null, t)).data;
const latte = prods.productos.find(p => p.nombre === 'Latte prueba');
check('el producto pasa al nombre nuevo', latte && latte.categoria === 'Cafés y Matcha', latte);

const nevera = cats.find(c => c.nombre === 'Nevera');
r = await api('PUT', `/api/categorias-productos/${nevera.id}`, { nombre: 'Frío' }, t);
check('Nevera no se renombra -> 400', r.status === 400, r);
r = await api('PUT', `/api/categorias-productos/${nevera.id}`, { nombre: 'Nevera', icono: 'snowflake' }, t);
check('a Nevera sí se le cambia el ícono', r.status === 200 && (await lista()).find(c => c.id === nevera.id).icono === 'snowflake', r);
r = await api('DELETE', `/api/categorias-productos/${nevera.id}`, null, t);
check('Nevera no se borra -> 400', r.status === 400, r);

// Ordenar: Sodas primero
cats = await lista();
const ids = [sodas, ...cats.map(c => c.id).filter(id => id !== sodas)];
r = await api('PUT', '/api/categorias-productos-orden', { ids }, t);
check('guardar orden', r.status === 200, r);
check('Sodas queda primera', (await lista())[0].id === sodas, await lista());

r = await api('DELETE', `/api/categorias-productos/${sodas}`, null, t);
check('borrar Sodas (vacía)', r.status === 200 && !(await lista()).some(c => c.id === sodas), r);

// Un producto con categoría nueva (pantalla vieja) crea la categoría sola
r = await api('POST', '/api/productos', { nombre: 'Soda prueba', categoria: 'Bebidas frías', precio_venta: 5000 }, t);
check('categoría desconocida se crea sola', (r.status === 201 || r.status === 200) && (await lista()).some(c => c.nombre === 'Bebidas frías'), r);

// Sin sesión no se puede
r = await api('POST', '/api/categorias-productos', { nombre: 'X' });
check('sin sesión -> 401', r.status === 401, r);

console.log(`\nRESULTADO: ${fallos ? fallos + ' FALLAS' : 'todo OK'}`);
process.exit(fallos ? 1 : 0);

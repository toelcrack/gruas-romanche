// Servidor de Gruas Romanche.
//
// Antes, cada celular/PC guardaba sus propios datos en IndexedDB (local, en ese
// dispositivo). Por eso un despacho cargado en el PC no se veia en el celular.
// Ahora este servidor es el UNICO que habla con la base de datos (PostgreSQL),
// y el celular, el PC y la app instalable piden y guardan todo aqui mismo, asi
// todos ven lo mismo.
//
// No hay "tiempo real" (no hace falta para 3 personas): el navegador vuelve a
// pedir los datos cada cierto tiempo y cuando abres la pestaña (ver index.html).
//
// Este servidor NO tiene autenticacion real: cualquiera que entre a la pagina
// puede leer/escribir los datos, igual que pasaba antes (localmente) y como
// hubiera pasado con Firebase (reglas "autenticado, aunque sea anonimo" = en la
// practica, abierto). El login de usuario/clave sigue existiendo en la app solo
// como un filtro de comodidad para separar la vista de admin y la de chofer,
// no como seguridad real. Si en el futuro se necesita seguridad de verdad, hay
// que agregar autenticacion server-side (ver nota al final del archivo).

const path = require("path");
const express = require("express");
const { Pool } = require("pg");

const PORT = process.env.PORT || 3000;
const connectionString = process.env.DATABASE_URL;

// ---------- notificaciones push (ntfy.sh) ----------
// Sin Firebase (decision explicita de Tomas), usamos ntfy.sh: un servicio
// gratis de notificaciones push que no requiere cuenta ni backend propio.
// Tomas y Rafael se suscriben, desde la app ntfy en su celular, a este mismo
// "topic" (el topic funciona como una clave: cualquiera que lo conozca puede
// mandar o leer notificaciones ahi, asi que no es informacion sensible, pero
// tampoco conviene publicarlo en un lugar indexable por buscadores).
// Se puede cambiar sin tocar el codigo agregando la variable de entorno
// NTFY_TOPIC en Railway.
const NTFY_TOPIC = process.env.NTFY_TOPIC || "gruas-romanche-despachos-k7m2qx9d";

async function notificar(titulo, mensaje) {
  try {
    await fetch("https://ntfy.sh/" + NTFY_TOPIC, {
      method: "POST",
      headers: { "Title": titulo },
      body: mensaje
    });
  } catch (e) {
    console.error("No se pudo enviar la notificacion push (ntfy):", e);
  }
}

if (!connectionString) {
  console.error(
    "Falta la variable de entorno DATABASE_URL. En Railway: agrega un plugin " +
    "PostgreSQL al proyecto y conecta su DATABASE_URL a este servicio (ver " +
    "instrucciones de despliegue)."
  );
}

// Railway: la conexion interna (host *.railway.internal) no necesita SSL; la
// conexion publica (proxy.rlwy.net u otro host externo) si. Detectamos por el
// host para que funcione en ambos casos sin tener que tocar codigo.
const necesitaSSL = !!connectionString && !/railway\.internal/.test(connectionString);
const pool = new Pool({
  connectionString,
  ssl: necesitaSSL ? { rejectUnauthorized: false } : false
});

// ---------- configuracion por defecto (semilla) ----------
// Mismos valores que ya estaban embebidos en index.html. Si la tabla de
// configuracion esta vacia (primera vez que corre el servidor), se siembra
// con esto, para que la app se comporte exactamente igual que antes.
const SETTINGS_SEMILLA = {
  fechaInicio: "2026-08-31",
  inversionInicial: 13000000,
  socio1: "Tomás",
  socio2: "Rafael",
  choferDefault: "Juan Pablo Moreno",
  choferes: ["Juan Pablo Moreno"],
  choferesPassword: { "Juan Pablo Moreno": "1234" },
  usuariosAdmin: [
    { nombre: "Tomás", password: "1234" },
    { nombre: "Rafael", password: "1234" }
  ],
  serviciosEsperadosMes: 40,
  comisionPct: 25,
  margenPct: 15,
  rendimiento: 5,
  precioLitro: 1350,
  reservaDesgasteKm: 80,
  recargoNoRueda: 25000,
  recargoNocturnoPct: 20,
  mercadoUrbanoMin: 30000,
  mercadoUrbanoKm: 1500,
  mercadoKmMid: 1750,
  factorRuta: 1.3,
  baseComuna: "",
  empresaNombre: "Grúas Romanche",
  contactoTelefono: "",
  cotizacionValidezHoras: 24,
  costos: {
    seguro: 25000,
    permisoCirculacion: 8750,
    soap: 3500,
    mantencionMonto: 235000,
    mantencionFrecuenciaMeses: 3.5,
    administracion: 50000
  }
};

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS settings (
      id INT PRIMARY KEY DEFAULT 1,
      data JSONB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS servicios (
      id TEXT PRIMARY KEY,
      folio SERIAL,
      data JSONB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gastos (
      id TEXT PRIMARY KEY,
      data JSONB NOT NULL
    );
  `);
  const existente = await pool.query("SELECT 1 FROM settings WHERE id = 1");
  if (existente.rows.length === 0) {
    await pool.query("INSERT INTO settings (id, data) VALUES (1, $1)", [SETTINGS_SEMILLA]);
    console.log("Config inicial sembrada (primera vez que corre el servidor).");
  }
}

const app = express();
// limite generoso: los despachos pueden traer hasta 3 fotos comprimidas (~300-400KB c/u)
app.use(express.json({ limit: "25mb" }));

// ---------- API ----------

app.get("/api/state", async (req, res) => {
  try {
    const [s, sv, g] = await Promise.all([
      pool.query("SELECT data FROM settings WHERE id = 1"),
      pool.query("SELECT id, folio, data FROM servicios ORDER BY folio"),
      pool.query("SELECT id, data FROM gastos")
    ]);
    const settings = s.rows.length ? s.rows[0].data : SETTINGS_SEMILLA;
    const servicios = sv.rows.map(function (r) {
      return Object.assign({}, r.data, { id: r.id, folio: r.folio });
    });
    const gastos = g.rows.map(function (r) {
      return Object.assign({}, r.data, { id: r.id });
    });
    res.json({ settings: settings, servicios: servicios, gastos: gastos });
  } catch (e) {
    console.error("Error en GET /api/state:", e);
    res.status(500).json({ error: "db_error", message: String((e && e.message) || e) });
  }
});

app.put("/api/settings", async (req, res) => {
  try {
    const data = req.body || {};
    await pool.query(
      "INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = $1",
      [data]
    );
    res.json(data);
  } catch (e) {
    console.error("Error en PUT /api/settings:", e);
    res.status(500).json({ error: "db_error", message: String((e && e.message) || e) });
  }
});

app.put("/api/servicios/:id", async (req, res) => {
  try {
    const id = req.params.id;
    const body = Object.assign({}, req.body, { id: id });
    delete body.folio; // el folio lo asigna el servidor (SERIAL), nunca el cliente

    const existente = await pool.query("SELECT folio, data FROM servicios WHERE id = $1", [id]);
    const esNuevo = existente.rows.length === 0;
    const estadoAnterior = esNuevo ? null : ((existente.rows[0].data && existente.rows[0].data.estado) || "terminado");
    const estadoNuevo = body.estado || "terminado";

    let dataFinal;
    if (!esNuevo) {
      const folio = existente.rows[0].folio;
      dataFinal = Object.assign({}, body, { folio: folio });
      await pool.query("UPDATE servicios SET data = $2 WHERE id = $1", [id, dataFinal]);
    } else {
      const ins = await pool.query(
        "INSERT INTO servicios (id, data) VALUES ($1, $2) RETURNING folio",
        [id, body]
      );
      const folio = ins.rows[0].folio;
      dataFinal = Object.assign({}, body, { folio: folio });
      await pool.query("UPDATE servicios SET data = $2 WHERE id = $1", [id, dataFinal]);
    }
    res.json(dataFinal);

    // Notificacion push: solo al iniciar un viaje nuevo (modo de dos pasos) y al
    // terminarlo. Un despacho cargado completo de una vez ("viaje antiguo" o el
    // formulario de 1 paso), o la simple edicion de uno ya terminado (marcar
    // pagado, corregir la fecha, etc.), no dispara ninguna notificacion.
    if (esNuevo && estadoNuevo === "en_curso") {
      notificar(
        "Gruas Romanche: inicio de viaje",
        "🚚 " + (dataFinal.chofer || "Chofer") + " inicio un viaje: " + (dataFinal.patente || "SIN PATENTE") +
        " - " + (dataFinal.origen || "?") + " -> " + (dataFinal.destino || "?")
      );
    } else if (!esNuevo && estadoAnterior === "en_curso" && estadoNuevo === "terminado") {
      notificar(
        "Gruas Romanche: viaje terminado",
        "✅ " + (dataFinal.chofer || "Chofer") + " termino el viaje: " + (dataFinal.patente || "SIN PATENTE") +
        " - $" + (dataFinal.precio || 0) + " (" + (dataFinal.pago || "sin forma de pago") + ")"
      );
    }
  } catch (e) {
    console.error("Error en PUT /api/servicios/:id:", e);
    res.status(500).json({ error: "db_error", message: String((e && e.message) || e) });
  }
});

app.delete("/api/servicios/:id", async (req, res) => {
  try {
    await pool.query("DELETE FROM servicios WHERE id = $1", [req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    console.error("Error en DELETE /api/servicios/:id:", e);
    res.status(500).json({ error: "db_error", message: String((e && e.message) || e) });
  }
});

app.put("/api/gastos/:id", async (req, res) => {
  try {
    const id = req.params.id;
    const data = Object.assign({}, req.body, { id: id });
    await pool.query(
      "INSERT INTO gastos (id, data) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET data = $2",
      [id, data]
    );
    res.json(data);
  } catch (e) {
    console.error("Error en PUT /api/gastos/:id:", e);
    res.status(500).json({ error: "db_error", message: String((e && e.message) || e) });
  }
});

app.delete("/api/gastos/:id", async (req, res) => {
  try {
    await pool.query("DELETE FROM gastos WHERE id = $1", [req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    console.error("Error en DELETE /api/gastos/:id:", e);
    res.status(500).json({ error: "db_error", message: String((e && e.message) || e) });
  }
});

// Importacion unica (migracion de los datos que ya existian en IndexedDB antes
// de este servidor). Solo funciona si la base todavia esta vacia, para que no
// se pueda usar por error para pisar datos reales ya cargados.
app.post("/api/import", async (req, res) => {
  try {
    const countRes = await pool.query("SELECT COUNT(*)::int AS n FROM servicios");
    if (countRes.rows[0].n > 0) {
      res.status(409).json({
        error: "ya_hay_datos",
        message: "La base ya tiene despachos cargados, no se puede volver a importar."
      });
      return;
    }
    const body = req.body || {};
    const settings = body.settings;
    const servicios = body.servicios || [];
    const gastos = body.gastos || [];

    if (settings) {
      await pool.query(
        "INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = $1",
        [settings]
      );
    }
    for (const s of servicios) {
      const folio = s.folio || null;
      const data = Object.assign({}, s);
      if (folio) {
        await pool.query(
          "INSERT INTO servicios (id, folio, data) OVERRIDING SYSTEM VALUE VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING",
          [s.id, folio, data]
        );
      } else {
        await pool.query(
          "INSERT INTO servicios (id, data) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
          [s.id, data]
        );
      }
    }
    // para que el proximo despacho nuevo siga la numeracion despues del maximo importado
    await pool.query(
      "SELECT setval(pg_get_serial_sequence('servicios','folio'), COALESCE((SELECT MAX(folio) FROM servicios), 1))"
    );
    for (const g of gastos) {
      await pool.query(
        "INSERT INTO gastos (id, data) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
        [g.id, g]
      );
    }
    res.json({ ok: true, servicios: servicios.length, gastos: gastos.length });
  } catch (e) {
    console.error("Error en POST /api/import:", e);
    res.status(500).json({ error: "db_error", message: String((e && e.message) || e) });
  }
});

// ---------- archivos estaticos (la app en si) ----------
app.use(express.static(__dirname));

initDb()
  .then(function () {
    app.listen(PORT, function () {
      console.log("Gruas Romanche escuchando en el puerto " + PORT);
    });
  })
  .catch(function (e) {
    console.error("No se pudo iniciar: no se pudo conectar/preparar la base de datos.", e);
    process.exit(1);
  });

/* Nota sobre seguridad: hoy cualquiera que conozca la URL puede leer y escribir
   los datos via /api/*, igual que ya pasaba antes (local) y como hubiera
   pasado con Firebase en este mismo proyecto (reglas "autenticado, aunque sea
   anonimo"). Esto es intencional para esta primera version (son 3 personas,
   uso interno, no hay datos de tarjetas ni informacion sensible de terceros
   mas alla de direcciones de despacho). Si mas adelante se quiere seguridad de
   verdad (por ejemplo, que el chofer no pueda ver ni editar lo del admin desde
   la red), hay que agregar un login real server-side (comparar usuario/clave
   en este servidor, no en el navegador, y devolver un token) y filtrar cada
   endpoint segun el rol de ese token. */

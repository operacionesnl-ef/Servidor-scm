const fs = require("node:fs");
const path = require("node:path");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

const mongoose = require("mongoose");
const { MongoClient, ObjectId } = mongoose.mongo;

const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
const nombreDb = process.env.MONGODB_DATABASE || "EFCore";
const argumentos = process.argv.slice(2);
const archivo = argumentos.find((argumento) => argumento !== "--apply");
const aplicar = argumentos.includes("--apply") || process.env.APLICAR === "1";

if (!uri || !nombreDb || !archivo) {
  throw new Error(
    'Configura MONGO_URI o MONGODB_URI, e indica el archivo: node src/scripts/migracion.js "src/scripts/agencies.json" [--apply]'
  );
}

function leerJsonPorLinea(ruta) {
  const lineas = fs.readFileSync(ruta, "utf8").split(/\r?\n/).filter(Boolean);
  const vistos = new Set();

  return lineas.map((linea, i) => {
    const doc = JSON.parse(linea);
    const id = doc._id?.$oid;

    if (!id || !/^[a-f0-9]{24}$/i.test(id)) {
      throw new Error(`Línea ${i + 1}: falta un _id.$oid válido.`);
    }
    if (!Array.isArray(doc.cc)) {
      throw new Error(`Línea ${i + 1}: cc no es un arreglo.`);
    }
    if (vistos.has(id)) {
      throw new Error(`ID duplicado en el JSON: ${id}`);
    }

    vistos.add(id);
    return { _id: new ObjectId(id), ccNuevo: doc.cc };
  });
}

async function main() {
  const filas = leerJsonPorLinea(archivo);
  const cliente = new MongoClient(uri);

  try {
    console.log(`Base de datos: ${nombreDb}; colección: agencies`);
    await cliente.connect();

    const coleccion = cliente.db(nombreDb).collection("agencies");
    const ids = filas.map((fila) => fila._id);

    const actuales = await coleccion
      .find(
        { _id: { $in: ids } },
        { projection: { _id: 1, cc: 1, correoInspeccion: 1 } }
      )
      .toArray();

    const actualesPorId = new Map(
      actuales.map((doc) => [doc._id.toHexString(), doc])
    );

    const faltantes = filas.filter(
      (fila) => !actualesPorId.has(fila._id.toHexString())
    );
    const camposArrayInvalidos = filas.filter((fila) => {
      const actual = actualesPorId.get(fila._id.toHexString());
      return actual && [actual.cc, actual.correoInspeccion].some(
        (valor) => valor != null && !Array.isArray(valor)
      );
    });

    console.log(`Registros en el JSON: ${filas.length}`);
    console.log(`IDs sin coincidencia en Mongo: ${faltantes.length}`);
    console.log(`Documentos con cc/correoInspeccion no válido: ${camposArrayInvalidos.length}`);
    console.log(`Modo: ${aplicar ? "APLICAR CAMBIOS" : "SIMULACIÓN"}`);

    if (faltantes.length || camposArrayInvalidos.length) {
      throw new Error("Validación fallida; no se aplicaron cambios.");
    }

    if (!aplicar) {
      console.log("Revisa el resultado y ejecuta de nuevo con APLICAR=1.");
      return;
    }

    const operaciones = filas.map((fila) => ({
      updateOne: {
        filter: { _id: fila._id },
        update: [
          {
            $set: {
              correoInspeccion: {
                $setUnion: [
                  {
                    $cond: [
                      { $isArray: "$correoInspeccion" },
                      "$correoInspeccion",
                      [],
                    ],
                  },
                  { $cond: [{ $isArray: "$cc" }, "$cc", []] },
                ],
              },
            },
          },
          { $set: { cc: { $literal: fila.ccNuevo } } },
        ],
      },
    }));

    const resultado = await coleccion.bulkWrite(operaciones, { ordered: false });
    console.log(`Documentos actualizados: ${resultado.modifiedCount}`);
  } finally {
    await cliente.close();
  }
}

main().catch((error) => {
  console.error("Falló la migración:", error);
  process.exitCode = 1;
});
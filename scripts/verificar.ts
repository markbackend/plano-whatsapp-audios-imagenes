// npm run verificar: primera conexión real con el .env del cliente. Solo lectura (GET). Sale con código 1 si falta algo.
import { informe, verificar } from '../src/verificar.ts';

const lineas = await verificar(process.env);
console.log(informe(lineas));
process.exitCode = lineas.some((l) => l.estado === 'FALTA') ? 1 : 0;

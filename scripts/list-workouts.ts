// Elenca tutti gli allenamenti in libreria (id, sport, nome). Con un id stampa il dettaglio JSON.
// Uso: npx ts-node scripts/list-workouts.ts [workoutId]
import 'dotenv/config';
import { garminSession } from './garmin-session';

(async () => {
  const gc = await garminSession();
  const id = process.argv[2];
  if (id) {
    console.log(JSON.stringify(await gc.getWorkoutDetail({ workoutId: id }), null, 1));
  } else {
    const all: any[] = await gc.getWorkouts(0, 500);
    console.log(`totale ${all.length}`);
    for (const w of all) console.log(w.workoutId, w.sportType?.sportTypeKey, w.workoutName, w.updatedDate ?? '');
  }
  process.exit(0);
})().catch((e) => { console.error(e?.message ?? e); process.exit(1); });

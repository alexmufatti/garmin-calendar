// Elenca gli allenamenti di forza in libreria e stampa il dettaglio del primo (template).
import 'dotenv/config';
import { GarminConnect } from 'garmin-connect';

(async () => {
  const gc = new GarminConnect({ username: process.env.GARMIN_EMAIL!, password: process.env.GARMIN_PASSWORD! });
  await gc.login();
  const all: any[] = await gc.getWorkouts(0, 200);
  const strength = all.filter((w) => w.sportType?.sportTypeKey === 'strength_training');
  console.log(`totale ${all.length}, forza ${strength.length}`);
  for (const w of strength) console.log(w.workoutId, w.workoutName);
  if (strength[0]) {
    const d = await gc.getWorkoutDetail({ workoutId: String(strength[0].workoutId) });
    console.log(JSON.stringify(d, null, 1));
  }
})().catch((e) => { console.error(e?.message ?? e); process.exit(1); });

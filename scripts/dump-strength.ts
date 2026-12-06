// Stampa in forma compatta i passi degli allenamenti di forza in libreria.
import 'dotenv/config';
import { GarminConnect } from 'garmin-connect';

function walk(steps: any[], depth = 0) {
  for (const s of steps) {
    const pad = '  '.repeat(depth);
    if (s.type === 'RepeatGroupDTO') {
      console.log(`${pad}repeat x${s.numberOfIterations}`);
      walk(s.workoutSteps, depth + 1);
    } else {
      console.log(`${pad}${s.stepType.stepTypeKey} ${s.category ?? '-'}/${s.exerciseName ?? '-'} ${s.endCondition.conditionTypeKey}=${s.endConditionValue} weight=${s.weightValue ?? ''} desc=${s.description ?? ''}`);
    }
  }
}

(async () => {
  const gc = new GarminConnect({ username: process.env.GARMIN_EMAIL!, password: process.env.GARMIN_PASSWORD! });
  await gc.login();
  for (const id of (process.argv.slice(2).length ? process.argv.slice(2) : ['1751541374', '1383983205', '1383959496', '1383957565'])) {
    const d: any = await gc.getWorkoutDetail({ workoutId: id });
    console.log(`== ${d.workoutName}`);
    for (const seg of d.workoutSegments) walk(seg.workoutSteps);
  }
})().catch((e) => { console.error(e?.message ?? e); process.exit(1); });

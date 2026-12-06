// Crea in Garmin Connect l'allenamento di forza per la corsa (scheda del 2026-11-10).
// Uso: npx ts-node scripts/create-strength-workout.ts [--dry-run]
// I nomi degli esercizi vengono dal catalogo Garmin:
// https://connect.garmin.com/web-data/exercises/Exercises.json
import 'dotenv/config';
import { GarminConnect } from 'garmin-connect';

const SPORT = { sportTypeId: 5, sportTypeKey: 'strength_training' };
const STEP_TYPES = {
  warmup: { stepTypeId: 1, stepTypeKey: 'warmup' },
  cooldown: { stepTypeId: 2, stepTypeKey: 'cooldown' },
  interval: { stepTypeId: 3, stepTypeKey: 'interval' },
  rest: { stepTypeId: 5, stepTypeKey: 'rest' },
  repeat: { stepTypeId: 6, stepTypeKey: 'repeat' },
};
const REPS = { conditionTypeId: 10, conditionTypeKey: 'reps' };
const TIME = { conditionTypeId: 2, conditionTypeKey: 'time' };
const LAP = { conditionTypeId: 1, conditionTypeKey: 'lap.button' };

type Kind = keyof typeof STEP_TYPES;
type Step = Record<string, unknown>;

let order = 0;

function exercise(kind: Kind, category: string, name: string, end: 'reps' | 'time', value: number, description?: string): Step {
  return {
    type: 'ExecutableStepDTO',
    stepOrder: ++order,
    stepType: STEP_TYPES[kind],
    endCondition: end === 'reps' ? REPS : TIME,
    endConditionValue: value,
    targetType: { workoutTargetTypeId: 1, workoutTargetTypeKey: 'no.target' },
    category,
    exerciseName: name,
    description: description ?? null,
  };
}

// Esercizio da fare su entrambi i lati: un passo per lato.
function bothSides(category: string, name: string, end: 'reps' | 'time', value: number, description: string): Step[] {
  return [
    exercise('interval', category, name, end, value, `Destra. ${description}`),
    exercise('interval', category, name, end, value, `Sinistra. ${description}`),
  ];
}

function rest(seconds: number | null): Step {
  return {
    type: 'ExecutableStepDTO',
    stepOrder: ++order,
    stepType: STEP_TYPES.rest,
    endCondition: seconds === null ? LAP : TIME,
    endConditionValue: seconds,
    targetType: { workoutTargetTypeId: 1, workoutTargetTypeKey: 'no.target' },
  };
}

function repeat(iterations: number, build: () => Step[]): Step {
  const own = ++order;
  const steps = build();
  return {
    type: 'RepeatGroupDTO',
    stepOrder: own,
    stepType: STEP_TYPES.repeat,
    numberOfIterations: iterations,
    smartRepeat: false,
    workoutSteps: steps,
  };
}

const steps: Step[] = [
  // Riscaldamento
  exercise('warmup', 'HIP_STABILITY', 'HIP_CIRCLES', 'time', 60, 'Circonduzioni delle anche e oscillazioni delle gambe'),
  exercise('warmup', 'WARM_UP', 'ANKLE_CIRCLES', 'time', 60, 'Circonduzioni delle caviglie, punte e talloni'),
  exercise('warmup', 'HIP_RAISE', 'HIP_RAISE', 'reps', 10, 'Glute bridge, 1-2 s in alto'),
  exercise('warmup', 'LUNGE', 'REVERSE_LUNGE_WITH_REACH_BACK', 'reps', 10, 'Affondo indietro senza zaino, 5 per gamba'),
  exercise('warmup', 'CARDIO', 'JUMP_ROPE', 'reps', 20, 'Pogo jump senza corda, 2x10. Solo dopo ok del fisio'),

  // Blocco A: gambe e schiena
  repeat(3, () => [
    ...bothSides('LUNGE', 'DUMBBELL_BULGARIAN_SPLIT_SQUAT', 'reps', 8,
      'Squat bulgaro, piede dietro sul divano, zaino. 6-10, discesa 3 s. Se dolore >3/10: step-up o wall sit'),
    ...bothSides('ROW', 'ONE_ARM_BENT_OVER_ROW', 'reps', 10,
      'Rematore con zaino, mano e ginocchio sul divano'),
    rest(75),
  ]),

  // Blocco B: catena posteriore e petto
  repeat(3, () => [
    ...bothSides('DEADLIFT', 'SINGLE_LEG_ROMANIAN_DEADLIFT_WITH_DUMBBELL', 'reps', 8,
      'Stacco rumeno su una gamba, zaino in mano, schiena neutra'),
    exercise('interval', 'PUSH_UP', 'PUSH_UP', 'reps', 10, 'Push-up 8-15. Mani rialzate per facilitare, piedi rialzati per progredire'),
    rest(75),
  ]),

  // Blocco C: polpacci e adduttori
  repeat(2, () => [
    ...bothSides('CALF_RAISE', 'SINGLE_LEG_STANDING_CALF_RAISE', 'reps', 12,
      'Dal gradino, tallone sotto la linea. 12-15, discesa 3 s'),
    ...bothSides('CALF_RAISE', 'SINGLE_LEG_BENT_KNEE_CALF_RAISE', 'reps', 15,
      'Soleo: ginocchio piegato per tutto il movimento'),
    ...bothSides('PLANK', 'SIDE_PLANK_WITH_FEET_ON_BENCH', 'time', 20,
      'Copenhagen plank corto: interno del ginocchio sopra sulla sedia'),
    rest(60),
  ]),

  // Blocco D: core
  repeat(2, () => [
    ...bothSides('PLANK', 'SIDE_PLANK', 'time', 40, 'Plank laterale, bacino in linea'),
    exercise('interval', 'HIP_STABILITY', 'DEAD_BUG', 'reps', 16, 'Dead bug lento, 8 per lato, lombare ferma'),
    rest(45),
  ]),

  // Defaticamento
  exercise('cooldown', 'WARM_UP', 'STRETCH_CALF', 'time', 60, 'Polpacci al muro, 30 s per lato'),
  exercise('cooldown', 'WARM_UP', 'STRETCH_LUNGING_HIP_FLEXOR', 'time', 60, 'Flessori dell anca, 30 s per lato'),
  exercise('cooldown', 'WARM_UP', 'STRETCH_CAT_COW', 'time', 60, 'Cat-cow lento'),
];

const workout = {
  workoutName: 'Forza corsa 45',
  description: 'Scheda forza per la corsa, corpo libero + zaino. Fermarsi a 1-2 rip dal cedimento.',
  sportType: SPORT,
  workoutSegments: [{ segmentOrder: 1, sportType: SPORT, workoutSteps: steps }],
};

(async () => {
  if (process.argv.includes('--dry-run')) {
    console.log(JSON.stringify(workout, null, 1));
    return;
  }
  const gc = new GarminConnect({ username: process.env.GARMIN_EMAIL!, password: process.env.GARMIN_PASSWORD! });
  await gc.login();
  const created: any = await gc.addWorkout(workout as any);
  console.log(`creato: ${created.workoutId} ${created.workoutName}`);
})().catch((e) => { console.error(e?.response?.data ?? e?.message ?? e); process.exit(1); });

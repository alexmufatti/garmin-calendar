// Crea in Garmin Connect la seduta di forza leggera (parte alta e core, niente gambe),
// per i giorni con gambe affaticate. Proposta del 2026-12-16.
// Uso: npx ts-node scripts/create-strength-light.ts [--dry-run] [--date YYYY-MM-DD]
// Con --date mette anche l'allenamento in calendario in quel giorno.
// I nomi degli esercizi vengono dal catalogo Garmin:
// https://connect.garmin.com/web-data/exercises/Exercises.json
import { garminSession } from './garmin-session';

const GC_API = 'https://connectapi.garmin.com';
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

function bothSides(category: string, name: string, end: 'reps' | 'time', value: number, description: string): Step[] {
  return [
    exercise('interval', category, name, end, value, `Destra. ${description}`),
    exercise('interval', category, name, end, value, `Sinistra. ${description}`),
  ];
}

function rest(seconds: number): Step {
  return {
    type: 'ExecutableStepDTO',
    stepOrder: ++order,
    stepType: STEP_TYPES.rest,
    endCondition: TIME,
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
  exercise('warmup', 'WARM_UP', 'CAT_CAMEL', 'reps', 10, 'Cat-cow lento'),
  exercise('warmup', 'WARM_UP', 'THORACIC_ROTATION', 'reps', 16, 'Rotazioni toraciche a quattro zampe, 8 per lato'),
  exercise('warmup', 'BANDED_EXERCISES', 'PULL_APART', 'reps', 15, 'Pull-apart, con elastico o a braccia libere'),
  exercise('warmup', 'HIP_RAISE', 'HIP_RAISE', 'reps', 10, 'Glute bridge senza carico. Saltalo se tira l ischio'),

  // Blocco A: spinta e tirata
  repeat(3, () => [
    exercise('interval', 'ROW', 'BENT_OVER_ROW_WITH_DUMBELL', 'reps', 12,
      'Rematore con lo zaino, busto inclinato, schiena piatta. 10-12, pausa 1 s in alto'),
    exercise('interval', 'PUSH_UP', 'PUSH_UP', 'reps', 12,
      'Push-up 8-15. Mani rialzate se serve, piedi rialzati se facile'),
    rest(75),
  ]),

  // Blocco B: spalle e dorso
  repeat(2, () => [
    exercise('interval', 'PUSH_UP', 'PIKE_PUSH_UP', 'reps', 10, 'Pike push-up 8-10, bacino alto a V rovesciata'),
    exercise('interval', 'SHOULDER_STABILITY', 'FLOOR_Y_RAISE', 'reps', 6, 'Prono a terra, braccia a Y, lento'),
    exercise('interval', 'SHOULDER_STABILITY', 'FLOOR_T_RAISE', 'reps', 6, 'Prono a terra, braccia a T, lento'),
    exercise('interval', 'SHOULDER_STABILITY', 'INCLINE_W_RAISE', 'reps', 6, 'Prono a terra, braccia a W, gomiti piegati'),
    rest(60),
  ]),

  // Blocco C: core, niente adduttori
  repeat(2, () => [
    exercise('interval', 'PLANK', 'PLANK', 'time', 40, 'Plank sugli avambracci, 30-45 s'),
    ...bothSides('PLANK', 'SIDE_PLANK', 'time', 30, 'Plank laterale sulle ginocchia piegate'),
    exercise('interval', 'HIP_STABILITY', 'DEAD_BUG', 'reps', 16,
      'Dead bug lento, 8 per lato. Salta se tira l interno coscia'),
    rest(45),
  ]),

  // Defaticamento, niente stretching adduttori
  exercise('cooldown', 'WARM_UP', 'STRETCH_CHILDS_POSE', 'time', 45, 'Child s pose'),
  exercise('cooldown', 'WARM_UP', 'STRETCH_WALL_CHEST_AND_SHOULDER', 'time', 60, 'Petto allo stipite, 30 s per lato'),
  exercise('cooldown', 'WARM_UP', 'STRETCH_CALF', 'time', 60, 'Polpacci al muro morbido, 30 s per lato'),
];

const workout = {
  workoutName: 'Forza leggera alta + core',
  description: 'Parte alta e core, niente gambe. Per giorni con polpacci, ischio o adduttori affaticati. Fermarsi a 2-3 rip dal cedimento.',
  sportType: SPORT,
  workoutSegments: [{ segmentOrder: 1, sportType: SPORT, workoutSteps: steps }],
};

(async () => {
  if (process.argv.includes('--dry-run')) {
    console.log(JSON.stringify(workout, null, 1));
    return;
  }
  const dateIdx = process.argv.indexOf('--date');
  const date = dateIdx > 0 ? process.argv[dateIdx + 1] : undefined;
  const gc = await garminSession();
  const created: any = await gc.addWorkout(workout as any);
  console.log(`creato: ${created.workoutId} ${created.workoutName}`);
  if (date) {
    await gc.post(`${GC_API}/workout-service/schedule/${created.workoutId}`, { date });
    console.log(`in calendario il ${date}`);
  }
})().catch((e) => { console.error(e?.response?.data ?? e?.message ?? e); process.exit(1); });

// Crea su Garmin Connect gli allenamenti della tabella Martini "12" (16/11/2026 - 7/3/2027, maratona di Tokyo)
// e li mette nel calendario Garmin.
// Uso: npx ts-node scripts/create-plan-tokyo.ts [--dry-run] [--json NOME]
//   --dry-run   stampa il piano e gli allenamenti già in calendario nel periodo, non scrive niente
//   --json NOME stampa il JSON dell'allenamento con quel nome
//
// Regole dei target (concordate il 2026-11-13):
// - Z1, Z2: zona cardio Garmin. Z2 alta 134-140 bpm, Z1/Z2 bassa 128-134 bpm.
// - Z3 4:20, sweet spot 4:15, Z4 4:00, Z5 3:40, Z6 3:25 min/km, sempre ±5 s/km.
// - Recuperi: dopo Z3 senza target (corsa lenta); dopo Z4 5:00; dopo Z5/Z6 3 min/km più lento; "da fermo" senza target.
// - Sweet spot: recupero "Z2+" a 4:55.
// - Con Z4/Z5/Z6, dopo il riscaldamento: allunghi 5x(50 m + 50 m) senza target.
// - Riscaldamento, defaticamento, allunghi, andature: senza target.
// - Distanze a forbice: valore più alto.
import 'dotenv/config';
import { GarminConnect } from 'garmin-connect';
import { garminSession } from './garmin-session';

const GC_API = 'https://connectapi.garmin.com';
const SPORT = { sportTypeId: 1, sportTypeKey: 'running' };
const STEP = {
  warmup: { stepTypeId: 1, stepTypeKey: 'warmup' },
  cooldown: { stepTypeId: 2, stepTypeKey: 'cooldown' },
  interval: { stepTypeId: 3, stepTypeKey: 'interval' },
  recovery: { stepTypeId: 4, stepTypeKey: 'recovery' },
  rest: { stepTypeId: 5, stepTypeKey: 'rest' },
  repeat: { stepTypeId: 6, stepTypeKey: 'repeat' },
};
const END = {
  lap: { conditionTypeId: 1, conditionTypeKey: 'lap.button' },
  time: { conditionTypeId: 2, conditionTypeKey: 'time' },
  distance: { conditionTypeId: 3, conditionTypeKey: 'distance' },
};
const NO_TARGET = { workoutTargetTypeId: 1, workoutTargetTypeKey: 'no.target' };
const HR = { workoutTargetTypeId: 4, workoutTargetTypeKey: 'heart.rate.zone' };
const PACE = { workoutTargetTypeId: 6, workoutTargetTypeKey: 'pace.zone' };

// ---- target ----
type Target =
  | { kind: 'none' }
  | { kind: 'hrZone'; zone: number }
  | { kind: 'hrRange'; low: number; high: number }
  | { kind: 'pace'; secPerKm: number };

const none: Target = { kind: 'none' };
const Z1: Target = { kind: 'hrZone', zone: 1 };
const Z2: Target = { kind: 'hrZone', zone: 2 };
const Z2_ALTA: Target = { kind: 'hrRange', low: 134, high: 140 };
const Z2_BASSA: Target = { kind: 'hrRange', low: 128, high: 134 };
const pace = (min: number, sec: number): Target => ({ kind: 'pace', secPerKm: min * 60 + sec });
const Z3 = pace(4, 20);
const SWEET = pace(4, 15);
const SWEET_REC = pace(4, 55);
const Z4 = pace(4, 0);
const Z4_REC = pace(5, 0);
const Z6 = pace(3, 25);
const Z6_REC = pace(6, 25);

function targetFields(t: Target): Record<string, unknown> {
  switch (t.kind) {
    case 'none':
      return { targetType: NO_TARGET };
    case 'hrZone':
      return { targetType: HR, zoneNumber: t.zone, targetValueOne: null, targetValueTwo: null };
    case 'hrRange':
      return { targetType: HR, targetValueOne: t.low, targetValueTwo: t.high, zoneNumber: null };
    case 'pace': {
      // Garmin vuole m/s: valueOne = limite veloce, valueTwo = limite lento.
      const fast = 1000 / (t.secPerKm - 5);
      const slow = 1000 / (t.secPerKm + 5);
      return { targetType: PACE, targetValueOne: fast, targetValueTwo: slow, zoneNumber: null };
    }
  }
}

function targetLabel(t: Target): string {
  switch (t.kind) {
    case 'none': return '';
    case 'hrZone': return ` [zona ${t.zone}]`;
    case 'hrRange': return ` [${t.low}-${t.high} bpm]`;
    case 'pace': {
      const m = Math.floor(t.secPerKm / 60), s = t.secPerKm % 60;
      return ` [${m}:${String(s).padStart(2, '0')} ±5]`;
    }
  }
}

// ---- passi ----
type Kind = 'warmup' | 'cooldown' | 'interval' | 'recovery' | 'rest';
type End = { km: number } | { m: number } | { min: number } | { sec: number };
type Step =
  | { type: 'step'; kind: Kind; end: End; target: Target; note?: string }
  | { type: 'repeat'; times: number; steps: Step[] };

const step = (kind: Kind, end: End, target: Target = none, note?: string): Step => ({ type: 'step', kind, end, target, note });
const wu = (km: number) => step('warmup', { km });
const cd = (km: number) => step('cooldown', { km });
const run = (end: End, target: Target, note?: string) => step('interval', end, target, note);
const rec = (end: End, target: Target = none, note?: string) => step('recovery', end, target, note);
const repeat = (times: number, ...steps: Step[]): Step => ({ type: 'repeat', times, steps });

// Allunghi dopo il riscaldamento negli allenamenti con Z4/Z5/Z6
const strides = () => repeat(5, run({ m: 50 }, none, 'Allungo veloce'), rec({ m: 50 }));
// Allunghi finali delle corse lente: 8x 100 m veloce + 100 m camminata
const finalStrides = () => repeat(8, run({ m: 100 }, none, 'Allungo veloce'), rec({ m: 100 }, none, 'Camminata'));
const andature = () => run({ km: 1 }, none, 'Andature: skip, calciata...');

// Ripetute con lo stesso recupero tra tutte, senza recupero dopo l'ultima
function series(dists: End[], target: Target, recovery: Step): Step[] {
  const out: Step[] = [];
  dists.forEach((d, i) => {
    out.push(run(d, target));
    if (i < dists.length - 1) out.push(recovery);
  });
  return out;
}

function endFields(e: End): Record<string, unknown> {
  if ('km' in e) return { endCondition: END.distance, endConditionValue: e.km * 1000, preferredEndConditionUnit: { unitKey: 'kilometer' } };
  if ('m' in e) return { endCondition: END.distance, endConditionValue: e.m, preferredEndConditionUnit: { unitKey: 'meter' } };
  if ('min' in e) return { endCondition: END.time, endConditionValue: e.min * 60 };
  return { endCondition: END.time, endConditionValue: e.sec };
}

function endLabel(e: End): string {
  if ('km' in e) return `${e.km} km`;
  if ('m' in e) return `${e.m} m`;
  if ('min' in e) return `${e.min}'`;
  const m = Math.floor(e.sec / 60), s = e.sec % 60;
  return s ? `${m}'${s}"` : `${m}'`;
}

function toDto(steps: Step[], counter: { n: number }): Record<string, unknown>[] {
  return steps.map((s) => {
    const stepOrder = ++counter.n;
    if (s.type === 'repeat') {
      return {
        type: 'RepeatGroupDTO',
        stepOrder,
        stepType: STEP.repeat,
        numberOfIterations: s.times,
        smartRepeat: false,
        skipLastRestStep: true,
        endCondition: { conditionTypeId: 7, conditionTypeKey: 'iterations' },
        endConditionValue: s.times,
        workoutSteps: toDto(s.steps, counter),
      };
    }
    return {
      type: 'ExecutableStepDTO',
      stepOrder,
      stepType: STEP[s.kind],
      ...endFields(s.end),
      ...targetFields(s.target),
      description: s.note ?? null,
    };
  });
}

function describe(steps: Step[], indent = '    '): string[] {
  const lines: string[] = [];
  for (const s of steps) {
    if (s.type === 'repeat') {
      lines.push(`${indent}${s.times}x (`);
      lines.push(...describe(s.steps, indent + '  '));
      lines.push(`${indent})`);
    } else {
      const note = s.note ? ` — ${s.note}` : '';
      lines.push(`${indent}${s.kind} ${endLabel(s.end)}${targetLabel(s.target)}${note}`);
    }
  }
  return lines;
}

// ---- libreria allenamenti nuovi ----
interface Workout { name: string; description?: string; steps: Step[] }
const W: Record<string, Workout> = {};
function def(name: string, steps: Step[], description?: string): string {
  if (W[name]) throw new Error(`nome duplicato: ${name}`);
  W[name] = { name, steps, description };
  return name;
}

const LUNGO_12_Z2 = def('🟢 12km Z2 pianura', [run({ km: 12 }, Z2)], 'Lungo lento in pianura');
const LUNGO_18_Z2 = def('🟢 18km Z2 pianura', [run({ km: 18 }, Z2)], 'Lungo lento in pianura');
const LENTA_8_Z1 = def('🟢 8km Z1', [run({ km: 8 }, Z1)]);
const LENTA_8_Z1_ALL = def('🟢 8km Z1 + allunghi', [run({ km: 8 }, Z1), finalStrides()]);
const LENTA_10_Z1_ALL = def('🟢 10km Z1 + allunghi', [run({ km: 10 }, Z1), finalStrides()]);
const COLL_12 = def('🟢 12km Z2 collinare + andature + allunghi', [run({ km: 12 }, Z2, 'Collinare'), andature(), finalStrides()]);
const COLL_14 = def('🟢 14km Z2 collinare + andature + allunghi', [run({ km: 14 }, Z2, 'Collinare'), andature(), finalStrides()]);
const BLOCCHI_3x15 = def("🟢 3x15' Z2 alta", [wu(3), repeat(3, run({ min: 15 }, Z2_ALTA, 'Z2 alta'), rec({ min: 5 }, Z2_BASSA, 'Z1/Z2 bassa')), cd(2)]);
const BLOCCHI_3x10 = def("🟢 3x10' Z2 alta", [wu(3), repeat(3, run({ min: 10 }, Z2_ALTA, 'Z2 alta'), rec({ min: 5 }, Z2_BASSA, 'Z1/Z2 bassa')), cd(1)]);
const LUNGO_30 = def('🟢 5km Z1 + 25km Z2 progressivo', [
  run({ km: 5 }, Z1),
  run({ km: 20 }, Z2),
  run({ km: 5 }, none, 'Progressione: aumenta gradualmente la velocità fino alla fine'),
], 'Lungo lento in pianura');
const LUNGO_36 = def('🟢 5km Z1 + 31km Z2', [run({ km: 5 }, Z1), run({ km: 31 }, Z2)], 'Lungo lento in pianura');

const RM_5x1 = def('🟡 5x1km Z3', [wu(2), repeat(5, run({ km: 1 }, Z3), rec({ m: 200 }, none, 'Corsa lenta')), cd(2)], 'Ripetute ritmo medio in piano');
const RM_8x1 = def('🟡 8x1km Z3 rec 200m', [wu(2), repeat(8, run({ km: 1 }, Z3), rec({ m: 200 }, none, 'Corsa lenta')), cd(2)], 'Ripetute ritmo medio in piano');
const RM_8x1_500 = def('🟡 8x1km Z3 rec 500m', [wu(2), repeat(8, run({ km: 1 }, Z3), rec({ m: 500 }, none, 'Corsa lenta')), cd(2)], 'Ritmo medio in piano variato');
const RM_3x2 = def('🟡 3x2km Z3', [wu(2), repeat(3, run({ km: 2 }, Z3), rec({ m: 400 }, none, 'Corsa lenta')), cd(2)], 'Ripetute ritmo medio in piano');
const RM_2x6_3x4 = def('🟡 2x6km + 3x4km Z3', [
  wu(2),
  ...series([{ km: 6 }, { km: 6 }, { km: 4 }, { km: 4 }, { km: 4 }], Z3, rec({ km: 1 }, none, 'Corsa lenta')),
  cd(2),
], 'Ripetute ritmo medio in piano');
const RM_14_CD = def('🟡 14km Z3 + defaticamento', [wu(2), run({ km: 14 }, Z3, 'Ritmo medio'), cd(2)]);
const RM_16 = def('🟡 16km Z3', [wu(2), run({ km: 16 }, Z3, 'Ritmo maratona')], 'Corsa ritmo maratona');
const SWEET_2x15 = def("🟡 2x15' sweet spot", [wu(3), strides(), repeat(2, run({ min: 15 }, SWEET, 'Z3 alta/Z4 bassa'), rec({ min: 5 }, SWEET_REC, 'Z2+')), cd(2)]);
const SWEET_3x12 = def("🟡 3x12' sweet spot", [wu(3), strides(), repeat(3, run({ min: 12 }, SWEET, 'Z3 alta/Z4 bassa'), rec({ min: 4 }, SWEET_REC, 'Z2+')), cd(2)]);

const PROG_24 = def('🔴 Progressivo 10km Z1 + 10km Z3 + 3km Z4', [run({ km: 10 }, Z1), run({ km: 10 }, Z3), run({ km: 3 }, Z4), cd(1)]);
const PROG_TOKYO = def('🔴 Progressivo 6km Z1 + 3km Z3 + 1km Z4', [run({ km: 6 }, Z1), run({ km: 3 }, Z3), run({ km: 1 }, Z4), cd(1)], 'Defaticamento molto blando');
const RM_MISTO = def('🔴 6km + 2x3km + 2x2km Z3 + 1km Z4', [
  wu(2), strides(),
  ...series([{ km: 6 }, { km: 3 }, { km: 3 }, { km: 2 }, { km: 2 }], Z3, rec({ km: 1 }, none, 'Corsa lenta')),
  rec({ km: 1 }, none, 'Corsa lenta'),
  run({ km: 1 }, Z4, 'Soglia'),
  cd(2),
], 'Ripetute ritmo medio in piano');
const SOGLIA_7_12 = def('🔴 2x2,5km + 2x1,2km + 2x800 Z4', [
  wu(2), strides(),
  repeat(2, run({ m: 2500 }, Z4), rec({ m: 400 }, Z4_REC, 'Corsa lenta')),
  rec({ min: 3 }, none, 'Tra le serie, anche da fermo'),
  repeat(2, run({ m: 1200 }, Z4), rec({ m: 400 }, Z4_REC, 'Corsa lenta')),
  rec({ min: 3 }, none, 'Tra le serie, anche da fermo'),
  repeat(2, run({ m: 800 }, Z4), rec({ m: 400 }, Z4_REC, 'Corsa lenta')),
  cd(2),
], 'Ripetute in soglia');
const Z6_12x400 = def('🔴 12x400 Z6', [wu(3), strides(), repeat(12, run({ m: 400 }, Z6), rec({ min: 2 }, none, 'Da fermo o corsetta easy')), cd(3)], 'Ripetute rec fermo');
const SOGLIA_MISTE_28 = def('🔴 4x1km Z4 + 5x600 Z6 + 2km Z4', [
  wu(3), strides(),
  repeat(4, run({ km: 1 }, Z4), rec({ min: 2 }, Z4_REC)),
  rec({ min: 4 }, Z4_REC, 'Tra le serie'),
  repeat(5, run({ m: 600 }, Z6), rec({ min: 2 }, Z6_REC)),
  rec({ min: 4 }, Z6_REC, 'Tra le serie'),
  run({ km: 2 }, Z4),
  cd(2),
], 'Ripetute in soglia miste');
const PIRAMIDE = def('🔴 Piramide 200-1000-200 Z6', [
  wu(3), strides(),
  ...series([200, 400, 600, 800, 1000, 800, 600, 400, 200].map((m) => ({ m })), Z6, rec({ min: 2 }, none, 'Da fermo o corsetta easy')),
  cd(3),
], 'Ripetute rec fermo piramide');
const SOGLIA_10x1 = def('🔴 10x1km Z4', [wu(2), strides(), repeat(10, run({ km: 1 }, Z4), rec({ m: 300 }, Z4_REC, 'Corsa lenta')), cd(2)], 'Ripetute in soglia');
const Z6_10x400_SOGLIA = def("🔴 10x400 Z6 + 15' Z4", [
  wu(3), strides(),
  repeat(10, run({ m: 400 }, Z6), rec({ min: 2 }, none, 'Da fermo')),
  rec({ min: 2 }, none, 'Da fermo'),
  run({ min: 15 }, Z4),
  cd(1),
], 'Ripetute rec fermo + soglia');
const SOGLIA_MISTE_2_2 = def('🔴 3000-1500-1200-1000-800 Z4 + 600-500-400 Z6', [
  wu(2), strides(),
  ...series(
    [3000, 1500, 1200, 1000, 800].map((m) => ({ m })), Z4, rec({ sec: 150 }, none, 'Da fermo o corsetta easy'),
  ),
  rec({ sec: 150 }, none, 'Da fermo o corsetta easy'),
  ...series([600, 500, 400].map((m) => ({ m })), Z6, rec({ sec: 150 }, none, 'Da fermo o corsetta easy')),
  cd(2),
], 'Ripetute in soglia miste');
const SOGLIA_3_2 = def('🔴 2x3km + 2x2km Z4', [
  wu(2), strides(),
  ...series([{ km: 3 }, { km: 3 }, { km: 2 }, { km: 2 }], Z4, rec({ m: 500 }, Z4_REC, 'Corsa lenta')),
  cd(2),
], 'Ripetute in soglia');

// ---- allenamenti già in libreria ----
const EXISTING = {
  LENTI_MERC: '8/10km corsa lenta',
  FORZA: 'Forza corsa 45',
  // Già in libreria: 2 km riscaldamento + 14 km a 4:20 ±5, uguale alla tabella
  RM_14: '🟡 14km Z3',
};
const RM_14 = EXISTING.RM_14;
const MERC = [EXISTING.LENTI_MERC, EXISTING.FORZA];

// ---- calendario: data -> nomi degli allenamenti ----
const PLAN: [string, string[]][] = [
  // 16/11
  ['2026-11-16', [LUNGO_12_Z2]],
  ['2026-11-18', [RM_5x1]],
  ['2026-11-20', [LENTA_8_Z1_ALL]],
  // 22/11 mezza Maresme
  // 23/11
  ['2026-11-24', [LENTA_8_Z1]],
  ['2026-11-26', [LENTA_10_Z1_ALL]],
  ['2026-11-27', [LUNGO_18_Z2]],
  // 30/11
  ['2026-11-30', [COLL_12]],
  ['2026-12-01', [RM_8x1]],
  ['2026-12-02', MERC],
  ['2026-12-03', [BLOCCHI_3x15]],
  ['2026-12-04', [PROG_24]],
  // 7/12
  ['2026-12-07', [COLL_14]],
  ['2026-12-08', [SOGLIA_7_12]],
  ['2026-12-09', MERC],
  ['2026-12-10', [BLOCCHI_3x15]],
  ['2026-12-11', [RM_14]],
  // 14/12
  ['2026-12-14', [COLL_14]],
  ['2026-12-15', [Z6_12x400]],
  ['2026-12-16', MERC],
  ['2026-12-17', [BLOCCHI_3x15]],
  ['2026-12-18', [RM_MISTO]],
  // 21/12
  ['2026-12-21', [COLL_12]],
  ['2026-12-22', [SWEET_2x15]],
  ['2026-12-23', MERC],
  ['2026-12-24', [BLOCCHI_3x10]],
  ['2026-12-25', [LUNGO_18_Z2]],
  // 28/12
  ['2026-12-28', [COLL_14]],
  ['2026-12-29', [SOGLIA_MISTE_28]],
  ['2026-12-30', MERC],
  ['2026-12-31', [BLOCCHI_3x15]],
  ['2027-01-01', [LUNGO_30]],
  // 4/1
  ['2027-01-04', [COLL_14]],
  ['2027-01-05', [PIRAMIDE]],
  ['2027-01-06', MERC],
  ['2027-01-07', [BLOCCHI_3x15]],
  ['2027-01-08', [RM_8x1_500]],
  // 11/1
  ['2027-01-11', [COLL_14]],
  ['2027-01-12', [SOGLIA_10x1]],
  ['2027-01-13', MERC],
  ['2027-01-14', [BLOCCHI_3x15]],
  ['2027-01-15', [RM_2x6_3x4]],
  // 18/1
  ['2027-01-18', [COLL_12]],
  ['2027-01-19', [SWEET_3x12]],
  ['2027-01-20', MERC],
  ['2027-01-21', [BLOCCHI_3x10]],
  ['2027-01-22', [LUNGO_18_Z2]],
  // 25/1
  ['2027-01-25', [COLL_14]],
  ['2027-01-26', [Z6_10x400_SOGLIA]],
  ['2027-01-27', MERC],
  ['2027-01-28', [BLOCCHI_3x15]],
  ['2027-01-29', [RM_14_CD]],
  // 1/2
  ['2027-02-01', [COLL_12]],
  ['2027-02-02', [SOGLIA_MISTE_2_2]],
  ['2027-02-03', MERC],
  ['2027-02-04', [BLOCCHI_3x10]],
  ['2027-02-05', [LUNGO_36]],
  // 8/2
  ['2027-02-08', [LUNGO_12_Z2]],
  ['2027-02-10', [RM_3x2]],
  ['2027-02-12', [LENTA_8_Z1_ALL]],
  // 14/2 mezza Barcellona
  // 15/2
  ['2027-02-16', [LENTA_8_Z1]],
  ['2027-02-18', [LENTA_10_Z1_ALL]],
  ['2027-02-19', [LUNGO_18_Z2]],
  // 22/2
  ['2027-02-22', [COLL_12]],
  ['2027-02-23', [SOGLIA_3_2]],
  ['2027-02-24', MERC],
  ['2027-02-25', [BLOCCHI_3x10]],
  ['2027-02-26', [RM_16]],
  // 1/3
  ['2027-03-01', [LUNGO_12_Z2]],
  ['2027-03-03', [PROG_TOKYO]],
  ['2027-03-05', [LENTA_8_Z1_ALL]],
  // 7/3 maratona Tokyo
];

const FIRST = '2026-11-16';
const LAST = '2027-03-07';

function toWorkoutJson(w: Workout) {
  return {
    workoutName: w.name,
    description: w.description ?? null,
    sportType: SPORT,
    workoutSegments: [{ segmentOrder: 1, sportType: SPORT, workoutSteps: toDto(w.steps, { n: 0 }) }],
  };
}

function isRateLimited(e: any): boolean {
  return /\b429\b|Too Many Requests|rate.?limit/i.test(String(e?.message ?? e));
}

// Cloudflare risponde 429 con retry_after ~30 s: riprova con attesa crescente.
async function withRetry<T>(label: string, fn: () => Promise<T>, maxRetries = 6): Promise<T> {
  let delayMs = 30_000;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (!isRateLimited(e) || attempt >= maxRetries) throw e;
      console.warn(`rate limit su ${label}, riprovo tra ${delayMs / 1000}s`);
      await new Promise((r) => setTimeout(r, delayMs));
      delayMs *= 2;
    }
  }
}

async function scheduledInRange(gc: GarminConnect): Promise<{ date: string; title: string }[]> {
  const seen = new Set<string>();
  const out: { date: string; title: string }[] = [];
  // Il mese dell'API è 0-based; prendo un intervallo largo e filtro per data.
  const months: [number, number][] = [[2026, 9], [2026, 10], [2026, 11], [2027, 0], [2027, 1], [2027, 2], [2027, 3]];
  for (const [y, m] of months) {
    const data: any = await withRetry('calendario', () => gc.get(`${GC_API}/calendar-service/year/${y}/month/${m}`));
    for (const it of data?.calendarItems ?? []) {
      if (it.itemType !== 'workout' || seen.has(String(it.id))) continue;
      seen.add(String(it.id));
      if (it.date >= FIRST && it.date <= LAST) out.push({ date: it.date, title: it.title });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

(async () => {
  const jsonIdx = process.argv.indexOf('--json');
  if (jsonIdx > 0) {
    const w = W[process.argv[jsonIdx + 1]];
    if (!w) throw new Error('allenamento non trovato');
    console.log(JSON.stringify(toWorkoutJson(w), null, 1));
    process.exit(0);
  }

  const dry = process.argv.includes('--dry-run');
  // Un solo tentativo di login: ripeterlo durante un blocco 429 di sso.garmin.com lo prolunga.
  const gc = await garminSession();

  const library: any[] = await withRetry('libreria', () => gc.getWorkouts(0, 500));
  const byName = new Map<string, string>(library.map((w) => [w.workoutName, String(w.workoutId)]));
  for (const name of Object.values(EXISTING)) {
    if (!byName.has(name)) throw new Error(`allenamento esistente non trovato: ${name}`);
  }
  const collisions = Object.keys(W).filter((n) => byName.has(n));

  // --update NOME [NOME...]: riscrive i passi di allenamenti già in libreria (stesso id,
  // le voci di calendario restano collegate).
  const updIdx = process.argv.indexOf('--update');
  if (updIdx > 0) {
    for (const name of process.argv.slice(updIdx + 1)) {
      const w = W[name];
      const id = byName.get(name);
      if (!w || !id) throw new Error(`allenamento non trovato: ${name}`);
      const current: any = await withRetry(`leggo ${name}`, () => gc.get(`${GC_API}/workout-service/workout/${id}`));
      const body = { ...current, ...toWorkoutJson(w), workoutId: Number(id) };
      await withRetry(`aggiorno ${name}`, () => gc.put(`${GC_API}/workout-service/workout/${id}`, body));
      console.log(`aggiornato ${id} ${name}`);
    }
    process.exit(0);
  }

  if (dry) {
    console.log('=== ALLENAMENTI NUOVI ===');
    for (const w of Object.values(W)) {
      const uses = PLAN.filter(([, names]) => names.includes(w.name)).length;
      console.log(`\n${w.name}  (${uses}x)${byName.has(w.name) ? '  ⚠ nome già in libreria' : ''}`);
      console.log(describe(w.steps).join('\n'));
    }
    console.log('\n=== CALENDARIO ===');
    for (const [date, names] of PLAN) console.log(`${date}  ${names.join(' + ')}`);
    console.log('\n=== GIÀ IN CALENDARIO NEL PERIODO ===');
    const existing = await scheduledInRange(gc);
    if (!existing.length) console.log('(niente)');
    for (const e of existing) console.log(`${e.date}  ${e.title}`);
    process.exit(0);
  }

  // Riprendibile: gli allenamenti con lo stesso nome già in libreria (creati da una corsa precedente
  // di questo script) vengono riusati, e le voci di calendario già presenti (stessa data e nome) saltate.
  if (collisions.length) console.log(`già in libreria, riuso: ${collisions.join(', ')}`);
  const already = new Set((await scheduledInRange(gc)).map((e) => `${e.date}|${e.title}`));

  for (const w of Object.values(W)) {
    if (byName.has(w.name)) continue;
    const created: any = await withRetry(w.name, () => gc.addWorkout(toWorkoutJson(w) as any));
    byName.set(w.name, String(created.workoutId));
    console.log(`creato ${created.workoutId} ${w.name}`);
  }
  for (const [date, names] of PLAN) {
    for (const name of names) {
      if (already.has(`${date}|${name}`)) continue;
      await withRetry(`${date} ${name}`, () => gc.post(`${GC_API}/workout-service/schedule/${byName.get(name)}`, { date }));
      console.log(`${date}  ${name}`);
    }
  }
  process.exit(0);
})().catch((e) => { console.error(e?.response?.data ?? e?.message ?? e); process.exit(1); });

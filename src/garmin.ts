import { GarminConnect } from 'garmin-connect';
import { addDays, format } from 'date-fns';
import { GarminWorkout } from './types';

const GC_API = 'https://connectapi.garmin.com';

function isRateLimited(e: any): boolean {
  return /\b429\b|Too Many Requests|rate.?limit/i.test(String(e?.message ?? e));
}

// Cloudflare (sso.garmin.com) risponde 429 con retry_after ~30s: riprova con backoff esponenziale
async function withRetry<T>(label: string, fn: () => Promise<T>, maxRetries = 5): Promise<T> {
  let delayMs = 30_000;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (!isRateLimited(e) || attempt >= maxRetries) throw e;
      console.warn(`  ⏳ rate limit su ${label}, riprovo tra ${delayMs / 1000}s (${attempt + 1}/${maxRetries})`);
      await new Promise((r) => setTimeout(r, delayMs));
      delayMs *= 2;
    }
  }
}

async function createClient(): Promise<GarminConnect> {
  const gc = new GarminConnect({
    username: process.env.GARMIN_EMAIL!,
    password: process.env.GARMIN_PASSWORD!,
  });
  await withRetry('login', () => gc.login());
  return gc;
}

async function fetchCalendarMonth(gc: GarminConnect, year: number, month: number): Promise<any> {
  return gc.get(`${GC_API}/calendar-service/year/${year}/month/${month}`);
}

export async function getRawCalendar(daysAhead = 7): Promise<unknown[]> {
  const gc = await createClient();
  const today = new Date();
  const months = uniqueMonths(today, daysAhead);
  const results: unknown[] = [];

  for (const { year, month } of months) {
    const data = await fetchCalendarMonth(gc, year, month);
    results.push({ year, month, data });
  }
  return results;
}

export async function getUpcomingWorkouts(daysAhead?: number, daysBehind?: number): Promise<GarminWorkout[]> {
  const days = daysAhead ?? Number(process.env.DAYS_AHEAD ?? 60);
  // finestra di grazia per intercettare allenamenti spostati nel passato
  // rispetto all'ultimo sync, altrimenti spariscono dalla vista prima che
  // il tool possa correggere/rimuovere l'evento sul calendario
  const behind = daysBehind ?? Number(process.env.DAYS_BEHIND ?? 7);
  const gc = await createClient();
  const today = new Date();
  const start = addDays(today, -behind);
  const end = addDays(today, days);
  const startStr = format(start, 'yyyy-MM-dd');
  const endStr = format(end, 'yyyy-MM-dd');

  const months = uniqueMonths(start, behind + days);
  const workouts: GarminWorkout[] = [];
  const seen = new Set<string>();
  // cache per evitare chiamate duplicate allo stesso workoutId
  const durationCache = new Map<string, number>();
  const distanceCache = new Map<string, WorkoutDistance>();

  for (const { year, month } of months) {
    const data = await fetchCalendarMonth(gc, year, month);
    const items: any[] = data?.calendarItems ?? [];

    for (const item of items) {
      if (item.itemType !== 'workout') continue;
      if (!item.workoutId) continue;

      // il campo con la data è "date", non "startTimestampLocal" (che è null)
      const date: string | undefined = item.date;
      if (!date || date < startStr || date > endStr) continue;

      const calItemId = String(item.id);
      if (seen.has(calItemId)) continue;
      seen.add(calItemId);

      const workoutId = String(item.workoutId);
      let durationSeconds = durationCache.get(workoutId);
      let distance = distanceCache.get(workoutId);

      if (durationSeconds === undefined || distance === undefined) {
        try {
          const detail: any = await gc.getWorkoutDetail({ workoutId });
          distance = workoutDistance(detail);
          // I passi della forza non includono ripetizioni e pause: la durata calcolata sarebbe troppo corta
          durationSeconds = detail.sportType?.sportTypeKey === 'strength_training'
            ? STRENGTH_SECONDS
            : Math.round(distance.seconds) || detail.estimatedDurationInSecs || 3600;
        } catch {
          durationSeconds = 3600;
          distance = { meters: 0, seconds: 0, estimated: false };
        }
        durationCache.set(workoutId, durationSeconds!);
        distanceCache.set(workoutId, distance);
      }

      workouts.push({
        id: calItemId,
        workoutTemplateId: workoutId,
        title: item.title ?? 'Garmin Workout',
        date,
        durationSeconds: durationSeconds!,
        distanceMeters: distance.meters,
        distanceEstimated: distance.estimated,
      });
    }
  }

  return workouts.sort((a, b) => a.date.localeCompare(b.date));
}

export interface GarminWorkoutDefinition {
  id: string;
  name: string;
}

// Libreria workout ("definizioni"): i template creati/salvati su Garmin,
// indipendenti dal fatto che siano mai stati messi su un giorno del calendario.
export async function getWorkoutDefinitions(): Promise<GarminWorkoutDefinition[]> {
  const gc = await createClient();
  const pageSize = 100;
  const definitions: GarminWorkoutDefinition[] = [];

  for (let start = 0; ; start += pageSize) {
    const page = await gc.getWorkouts(start, pageSize);
    if (!page.length) break;

    for (const w of page) {
      if (w.workoutId === undefined) continue;
      definitions.push({ id: String(w.workoutId), name: w.workoutName });
    }

    if (page.length < pageSize) break;
  }

  return definitions;
}

// Un solo login per tutto il batch: un login per workout scatena il rate limit di sso.garmin.com
export async function deleteWorkoutDefinitions(
  items: GarminWorkoutDefinition[],
  onResult: (item: GarminWorkoutDefinition, error?: Error) => void
): Promise<void> {
  const gc = await createClient();
  for (const item of items) {
    try {
      await withRetry(`cancellazione ${item.name}`, () => gc.deleteWorkout({ workoutId: item.id }));
      onResult(item);
    } catch (e: any) {
      onResult(item, e);
    }
  }
}

interface WorkoutDistance {
  meters: number;
  seconds: number;
  estimated: boolean; // true se almeno un passo a tempo è stato convertito in distanza
}

// Durata della scheda di forza, che su Garmin non ha una stima
const STRENGTH_SECONDS = 45 * 60;

// Passo stimato (s/km) di un passo dell'allenamento. Z1/Z2 dai dati Strava di ottobre-novembre 2026.
function stepSecondsPerKm(step: any): number {
  const target = step.targetType?.workoutTargetTypeKey;
  if (target === 'pace.zone' && step.targetValueOne && step.targetValueTwo) {
    return (1000 / step.targetValueOne + 1000 / step.targetValueTwo) / 2;
  }
  if (target === 'heart.rate.zone') {
    if (step.zoneNumber === 1) return 310;
    if (step.zoneNumber === 2) return 300;
    return Number(step.targetValueOne) >= 134 ? 295 : 310; // Z2 alta : Z1/Z2 bassa
  }

  const note = String(step.description ?? '');
  if (/allungo/i.test(note)) return 210;
  if (/camminata/i.test(note)) return 720;
  if (/andature/i.test(note)) return 420;
  if (/progressione/i.test(note)) return 285;
  return step.stepType?.stepTypeKey === 'recovery' ? 360 : 330;
}

function stepsDistance(steps: any[]): WorkoutDistance {
  let meters = 0;
  let seconds = 0;
  let estimated = false;

  for (const step of steps ?? []) {
    if (step.type === 'RepeatGroupDTO') {
      const children: any[] = step.workoutSteps ?? [];
      const times = step.numberOfIterations ?? 1;
      const group = stepsDistance(children);
      meters += group.meters * times;
      seconds += group.seconds * times;
      estimated = estimated || group.estimated;

      const last = children[children.length - 1];
      if (step.skipLastRestStep && ['recovery', 'rest'].includes(last?.stepType?.stepTypeKey)) {
        const skipped = stepsDistance([last]);
        meters -= skipped.meters;
        seconds -= skipped.seconds;
      }
      continue;
    }

    const condition = step.endCondition?.conditionTypeKey;
    const value = Number(step.endConditionValue ?? 0);

    if (condition === 'distance') {
      meters += value;
      seconds += (value / 1000) * stepSecondsPerKm(step);
    } else if (condition === 'time') {
      estimated = true;
      seconds += value;
      const target = step.targetType?.workoutTargetTypeKey;
      if (target === 'pace.zone' || target === 'heart.rate.zone') {
        meters += (value / stepSecondsPerKm(step)) * 1000;
      }
      // Senza target (recupero da fermo o corsetta): conta il tempo, non la distanza
    }
  }

  return { meters, seconds, estimated };
}

function workoutDistance(detail: any): WorkoutDistance {
  let meters = 0;
  let seconds = 0;
  let estimated = false;
  for (const segment of detail.workoutSegments ?? []) {
    const part = stepsDistance(segment.workoutSteps);
    meters += part.meters;
    seconds += part.seconds;
    estimated = estimated || part.estimated;
  }
  return { meters, seconds, estimated };
}

function uniqueMonths(start: Date, daysAhead: number): { year: number; month: number }[] {
  const seen = new Set<string>();
  const result: { year: number; month: number }[] = [];

  for (let i = 0; i <= daysAhead; i++) {
    const d = addDays(start, i);
    const key = format(d, 'yyyy-M');
    if (!seen.has(key)) {
      seen.add(key);
      // L'API calendar-service di Garmin usa mesi 0-indexed (0 = gennaio, 11 = dicembre)
      result.push({ year: d.getFullYear(), month: d.getMonth() });
    }
  }
  return result;
}

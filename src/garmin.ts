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

      if (durationSeconds === undefined) {
        try {
          const detail = await gc.getWorkoutDetail({ workoutId });
          durationSeconds = detail.estimatedDurationInSecs ?? 3600;
        } catch {
          durationSeconds = 3600;
        }
        durationCache.set(workoutId, durationSeconds);
      }

      workouts.push({
        id: calItemId,
        workoutTemplateId: workoutId,
        title: item.title ?? 'Garmin Workout',
        date,
        durationSeconds,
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

function uniqueMonths(start: Date, daysAhead: number): { year: number; month: number }[] {
  const seen = new Set<string>();
  const result: { year: number; month: number }[] = [];

  for (let i = 0; i <= daysAhead; i++) {
    const d = addDays(start, i);
    const key = format(d, 'yyyy-M');
    if (!seen.has(key)) {
      seen.add(key);
      result.push({ year: d.getFullYear(), month: d.getMonth() + 1 });
    }
  }
  return result;
}

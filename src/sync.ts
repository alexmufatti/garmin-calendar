import { format } from 'date-fns';
import { createInterface } from 'node:readline/promises';
import { getUpcomingWorkouts, getWorkoutDefinitions, deleteWorkoutDefinitions, GarminWorkoutDefinition } from './garmin';
import { createEvent, updateEvent, deleteEvent, fetchEvent } from './caldav';
import { loadState, saveState, getEntry, setEntry, removeEntry } from './state';
import { generateICS, extractTimeFromICS } from './ical';
import { GarminWorkout } from './types';

function todayStr(): string {
  return format(new Date(), 'yyyy-MM-dd');
}

// Titolo dell'evento con la distanza totale, arrotondata a 0,5 km
function eventTitle(workout: GarminWorkout): string {
  if (workout.distanceMeters <= 0) return workout.title;
  const km = Math.round(workout.distanceMeters / 500) / 2;
  const label = String(km).replace('.', ',');
  return `${workout.title} · ${workout.distanceEstimated ? '~' : ''}${label} km`;
}

async function getUnscheduledDefinitions(): Promise<GarminWorkoutDefinition[]> {
  // definizioni = template nella libreria workout di Garmin
  // istanze = quei template effettivamente messi su un giorno del calendario
  const definitions = await getWorkoutDefinitions();
  const scheduled = await getUpcomingWorkouts();
  const scheduledTemplateIds = new Set(scheduled.map((w) => w.workoutTemplateId));

  return definitions.filter((d) => !scheduledTemplateIds.has(d.id));
}

export async function resyncAll(): Promise<void> {
  const state = loadState();
  const workouts = await getUpcomingWorkouts();
  const extraSeconds = Number(process.env.EXTRA_MINUTES ?? 0) * 60;

  console.log(`\nForce-resyncing all events (${workouts.length} workouts)...`);

  for (const workout of workouts) {
    const entry = getEntry(state, workout.id);
    if (!entry) {
      // come in sync: niente eventi nuovi per allenamenti già passati
      if (workout.date < todayStr()) continue;
      await handleCreate(state, workout, process.env.DEFAULT_TIME ?? '07:00:00', extraSeconds);
    } else {
      await handleDateChange(state, workout, entry, extraSeconds);
    }
  }

  saveState(state);
  console.log('\nResync complete.');
}

export async function listUnscheduled(): Promise<void> {
  const definitions = await getWorkoutDefinitions();
  const unscheduled = await getUnscheduledDefinitions();

  console.log(`\nWorkout definitions on Garmin: ${definitions.length}`);
  console.log(`Never put on the calendar: ${unscheduled.length}\n`);

  for (const d of unscheduled) {
    console.log(`  ○ ${d.name}  (workoutId: ${d.id})`);
  }
}

export async function deleteUnscheduledInteractive(): Promise<void> {
  const unscheduled = await getUnscheduledDefinitions();

  if (!unscheduled.length) {
    console.log('\nNo unscheduled workout definitions found.');
    return;
  }

  console.log(`\nWorkout definitions never put on the calendar (${unscheduled.length}):\n`);
  unscheduled.forEach((d, i) => {
    console.log(`  [${i + 1}] ${d.name}  (workoutId: ${d.id})`);
  });

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(
      '\nQuali cancellare? (es. "1,3,5", "1-4", "all", invio per annullare): '
    );

    const indices = parseSelection(answer.trim(), unscheduled.length);
    if (!indices.length) {
      console.log('Nessuna selezione, annullato.');
      return;
    }

    const toDelete = indices.map((i) => unscheduled[i]);
    console.log('\nStai per cancellare:');
    toDelete.forEach((d) => console.log(`  ✗ ${d.name}  (workoutId: ${d.id})`));

    const confirm = await rl.question(`\nConfermi la cancellazione di ${toDelete.length} workout? (y/N): `);
    if (confirm.trim().toLowerCase() !== 'y') {
      console.log('Annullato.');
      return;
    }

    console.log();
    await deleteWorkoutDefinitions(toDelete, (d, err) => {
      if (err) console.error(`  ❌ errore cancellando ${d.name}: ${err.message}`);
      else console.log(`  🗑  cancellato  ${d.name}  (workoutId: ${d.id})`);
    });
    console.log('\nFatto.');
  } finally {
    rl.close();
  }
}

function parseSelection(input: string, count: number): number[] {
  if (!input) return [];
  if (input.toLowerCase() === 'all') return Array.from({ length: count }, (_, i) => i);

  const indices = new Set<number>();
  for (const part of input.split(',').map((s) => s.trim()).filter(Boolean)) {
    const rangeMatch = part.match(/^(\d+)-(\d+)$/);
    if (rangeMatch) {
      const [, fromStr, toStr] = rangeMatch;
      const from = Number(fromStr);
      const to = Number(toStr);
      for (let n = from; n <= to; n++) {
        if (n >= 1 && n <= count) indices.add(n - 1);
      }
    } else {
      const n = Number(part);
      if (Number.isInteger(n) && n >= 1 && n <= count) indices.add(n - 1);
    }
  }
  return [...indices].sort((a, b) => a - b);
}

export async function syncWorkouts(): Promise<void> {
  const state = loadState();
  const workouts = await getUpcomingWorkouts();
  const defaultTime = process.env.DEFAULT_TIME ?? '07:00:00';
  const extraSeconds = Number(process.env.EXTRA_MINUTES ?? 0) * 60;
  const deleteRemoved = process.env.DELETE_REMOVED === 'true';

  console.log(`\nWorkouts found on Garmin: ${workouts.length}`);

  const activeIds = new Set(workouts.map((w) => w.id));
  const today = todayStr();

  for (const workout of workouts) {
    const entry = getEntry(state, workout.id);

    if (!entry) {
      // niente evento esistente da correggere: creane uno solo se è ancora futuro
      if (workout.date < today) continue;
      await handleCreate(state, workout, defaultTime, extraSeconds);
    } else if (entry.garminDate !== workout.date) {
      await handleDateChange(state, workout, entry, extraSeconds);
    } else {
      console.log(`  ✓ skip  ${workout.date}  ${workout.title}`);
    }
  }

  for (const [garminId, entry] of Object.entries(state)) {
    if (activeIds.has(garminId)) continue;

    if (deleteRemoved) {
      console.log(`  🗑  deleted  ${entry.garminDate}  (Garmin ID: ${garminId})`);
      await deleteEvent(entry.caldavHref).catch((e) =>
        console.warn(`    ↳ could not delete event: ${e.message}`)
      );
      removeEntry(state, garminId);
    }
  }

  saveState(state);
  console.log('\nSync complete.');
}

async function handleCreate(
  state: ReturnType<typeof loadState>,
  workout: GarminWorkout,
  defaultTime: string,
  extraSeconds: number
): Promise<void> {
  const uid = `garmin-cal-${workout.id}@garmin-caldav-sync`;
  const ics = generateICS({
    uid,
    title: eventTitle(workout),
    date: workout.date,
    time: defaultTime,
    durationSeconds: workout.durationSeconds + extraSeconds,
    garminId: workout.id,
  });

  try {
    const href = await createEvent(uid, ics);
    setEntry(state, workout.id, {
      caldavHref: href,
      caldavUid: uid,
      garminDate: workout.date,
    });
    console.log(`  ✅ created  ${workout.date}  ${workout.title}`);
  } catch (e: any) {
    console.error(`  ❌ error creating ${workout.title}: ${e.message}`);
  }
}

async function handleDateChange(
  state: ReturnType<typeof loadState>,
  workout: GarminWorkout,
  entry: ReturnType<typeof loadState>[string],
  extraSeconds: number
): Promise<void> {
  // Recupera l'evento esistente per preservare l'orario scelto dall'utente
  const existing = await fetchEvent(entry.caldavHref).catch(() => null);
  const currentTime = existing?.data ? extractTimeFromICS(existing.data) : (process.env.DEFAULT_TIME ?? '07:00:00');

  const ics = generateICS({
    uid: entry.caldavUid,
    title: eventTitle(workout),
    date: workout.date,
    time: currentTime,
    durationSeconds: workout.durationSeconds + extraSeconds,
    garminId: workout.id,
  });

  try {
    await updateEvent(entry.caldavHref, ics);
    setEntry(state, workout.id, {
      ...entry,
      garminDate: workout.date,
    });
    console.log(
      `  🔄 moved    ${entry.garminDate} → ${workout.date}  ${workout.title}  (time: ${currentTime})`
    );
  } catch (e: any) {
    console.error(`  ❌ error updating ${workout.title}: ${e.message}`);
  }
}

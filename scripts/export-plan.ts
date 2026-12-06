// Genera la tabella Markdown del piano Tokyo dagli allenamenti su Garmin.
// Uso: npx ts-node scripts/export-plan.ts <file.md>
// La colonna "Fatto" del file esistente viene conservata.
import 'dotenv/config';
import fs from 'fs';
import { addDays, differenceInCalendarDays, format, parseISO, startOfISOWeek } from 'date-fns';
import { getUpcomingWorkouts } from '../src/garmin';

const PLAN_START = '2026-11-16';
const PLAN_END = '2027-03-07';
const WEEKDAYS = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
const RACES = [
  { date: '2026-11-22', title: '🏁 Mitja Marató del Maresme', km: 21.1 },
  { date: '2027-02-14', title: '🏁 Mezza maratona di Barcellona', km: 21.1 },
  { date: '2027-03-07', title: '🏁 Maratona di Tokyo', km: 42.2 },
];

interface Row {
  key: string;
  date: string;
  title: string;
  km: number;
  estimated: boolean;
  runSeconds: number;
  eventSeconds: number;
}

const hm = (seconds: number) => {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
};
const kmLabel = (km: number) => km.toFixed(1).replace('.', ',');
const cell = (text: string) => text.replace(/\|/g, '/');

function existingDone(file: string): Map<string, string> {
  const done = new Map<string, string>();
  if (!fs.existsSync(file)) return done;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const cols = line.split('|').map((c) => c.trim());
    if (cols.length === 10 && /^\d{4}-\d{2}-\d{2}$/.test(cols[1]) && cols[7]) done.set(cols[8] || cols[1], cols[7]);
  }
  return done;
}

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('Uso: ts-node scripts/export-plan.ts <file.md>');

  const today = new Date();
  const behind = Math.max(0, differenceInCalendarDays(today, parseISO(PLAN_START)));
  const ahead = differenceInCalendarDays(parseISO(PLAN_END), today);
  const workouts = await getUpcomingWorkouts(ahead, behind);
  const extra = Number(process.env.EXTRA_MINUTES ?? 0) * 60;
  const done = existingDone(file);

  const rows: Row[] = [
    ...workouts
      .filter((w) => w.date >= PLAN_START && w.date <= PLAN_END)
      .map((w) => ({
        key: w.id,
        date: w.date,
        title: w.title,
        km: w.distanceMeters / 1000,
        estimated: w.distanceEstimated,
        runSeconds: w.durationSeconds,
        eventSeconds: w.durationSeconds + extra,
      })),
    ...RACES.map((r) => ({ key: '', date: r.date, title: r.title, km: r.km, estimated: false, runSeconds: 0, eventSeconds: 0 })),
  ].sort((a, b) => a.date.localeCompare(b.date));

  const weeks = new Map<string, { km: number; seconds: number }>();
  for (const r of rows) {
    const week = format(startOfISOWeek(parseISO(r.date)), 'yyyy-MM-dd');
    const totals = weeks.get(week) ?? { km: 0, seconds: 0 };
    totals.km += r.km;
    totals.seconds += r.runSeconds;
    weeks.set(week, totals);
  }

  const out = [
    '# Allenamenti Tokyo',
    '',
    `[← Indice](../INDEX.md) · tipo: project · ultimo aggiornamento: ${format(today, 'yyyy-MM-dd')}`,
    '',
    'Piano della tabella Martini 12, letto da Garmin. Contesto e regole in [Six Majors](six-majors.md).',
    '',
    `- Rigenerare con \`npx ts-node scripts/export-plan.ts <questo file>\` in \`~/Projects/codeandrun/garmin-calendar\`. La colonna "Fatto" viene conservata.`,
    '- Km: totale dei passi. `~` indica tratti a tempo convertiti in distanza.',
    '- Corsa: durata stimata. Z1 5:10/km, Z2 5:00, Z2 alta 4:55, riscaldamento e defaticamento 5:30, recuperi 6:00, passi con target al valore del target. Forza 45 minuti.',
    `- Evento: durata nel calendario Fastmail "Run", cioè corsa più ${extra / 60} minuti per cambio e doccia. Le gare non sono nel calendario "Run".`,
    '',
    '## Allenamenti',
    '',
    '| Data | Gg | Allenamento | Km | Corsa | Evento | Fatto | Garmin |',
    '|---|---|---|---:|---:|---:|---|---|',
  ];

  for (const r of rows) {
    const day = WEEKDAYS[parseISO(r.date).getDay()];
    const km = r.km > 0 ? `${r.estimated ? '~' : ''}${kmLabel(r.km)}` : '';
    const run = r.runSeconds ? hm(r.runSeconds) : '';
    const event = r.eventSeconds ? hm(r.eventSeconds) : '';
    out.push(`| ${r.date} | ${day} | ${cell(r.title)} | ${km} | ${run} | ${event} | ${done.get(r.key || r.date) ?? ''} | ${r.key} |`);
  }

  out.push('', '## Totali settimanali', '', '| Settimana | Km | Corsa e forza (senza gare) |', '|---|---:|---:|');
  for (const [week, totals] of [...weeks].sort(([a], [b]) => a.localeCompare(b))) {
    out.push(`| ${week} → ${format(addDays(parseISO(week), 6), 'MM-dd')} | ${kmLabel(totals.km)} | ${hm(totals.seconds)} |`);
  }

  fs.writeFileSync(file, out.join('\n') + '\n');
  console.log(`Righe: ${rows.length} (${workouts.length} letti da Garmin). File: ${file}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

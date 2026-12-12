import type { Personal, PersonalArrivalRecord, PersonalTallerRecord } from '@/types/personal';
import { dateKeysBetween, resolveDayStatus } from './personalAttendanceRows';
import { DEFAULT_ABSENCE_AFTER_MIN, isoWeekdayOf, minutesOf, scheduleForDate, workScheduleFor } from './personalSchedule';
import { monthRangeWithin, monthsBetween } from './personalWorkedTime';

/** Color de la casilla del día. */
export type EventCellTone = 'normal' | 'late' | 'absent' | 'justified' | 'off' | 'empty';

export interface EventCell {
  /** Horas marcadas (HH:mm) en orden; la salida anticipada lleva "*". */
  marks: string[];
  /** Código cuando no hay marcas: I, IJ, - o vacío. */
  code: string;
  tone: EventCellTone;
}

export interface EventRowTotals {
  /** Días con llegada (a tiempo, tarde o fuera de horario). */
  daysPresent: number;
  /** Días con tardanza (incluye justificadas). */
  daysLate: number;
  /** Minutos de tardanza sumados. */
  lateMin: number;
  /** Días con inasistencia sin justificar (casillas "I"). */
  absences: number;
}

export interface EventRow {
  personal: Personal;
  /** "07:45 - 14:45", o "Variable" si cambia según el día. */
  schedule: string;
  cells: EventCell[];
  totals: EventRowTotals;
}

export interface EventDay {
  date: string;
  /** "1".."31" */
  day: string;
  /** L M M J V S D */
  weekday: string;
  weekend: boolean;
}

export interface EventBlock {
  /** "YYYY-MM" */
  month: string;
  from: string;
  to: string;
  days: EventDay[];
  rows: EventRow[];
}

const WEEKDAY_LETTER = ['', 'L', 'M', 'M', 'J', 'V', 'S', 'D'];

const hhmm = (t: string | null | undefined) => (t ? t.slice(0, 5) : null);

/** Marcas del día: llegada, salida y tramos de taller, sin repetir y en orden. */
function dayMarks(record: PersonalArrivalRecord | null, talleres: PersonalTallerRecord[]): string[] {
  const marks: { t: string; label: string }[] = [];
  const add = (t: string | null, suffix = '') => {
    if (!t || t === '00:00') return;
    marks.push({ t, label: t + suffix });
  };
  if (record) {
    add(hhmm(record.arrivalTime));
    add(hhmm(record.departureTime), record.departureType === 'Anticipada' ? '*' : '');
  }
  for (const t of talleres) {
    add(hhmm(t.arrivalTime));
    add(hhmm(t.departureTime));
  }
  const seen = new Set<string>();
  return marks
    .sort((a, b) => minutesOf(a.t) - minutesOf(b.t))
    .filter((m) => (seen.has(m.t) ? false : (seen.add(m.t), true)))
    .map((m) => m.label);
}

function buildCell(
  p: Personal,
  date: string,
  record: PersonalArrivalRecord | null,
  talleres: PersonalTallerRecord[],
  today: string,
  nowHHmm: string,
  absenceAfterMin: number,
): EventCell {
  if (date < p.createdAt) return { marks: [], code: '', tone: 'empty' };
  const horario = workScheduleFor(p, date);
  const status = resolveDayStatus(horario, record, date, today, nowHHmm, absenceAfterMin);
  const marks = dayMarks(record, talleres);

  let tone: EventCellTone = 'normal';
  if (status === 'Tarde' || status === 'Tarde justificada') tone = 'late';
  else if (status === 'Falta' || status === 'Sin llegada') tone = 'absent';
  else if (status === 'Falta justificada') tone = 'justified';
  else if (status === 'No le toca') tone = 'off';
  else if (status === 'Pendiente') tone = 'empty';

  if (marks.length > 0) return { marks, code: '', tone: tone === 'off' ? 'normal' : tone };
  if (status === 'Falta') return { marks, code: 'I', tone };
  if (status === 'Falta justificada') return { marks, code: 'IJ', tone };
  if (p.nonWorkingDates?.has(date)) return { marks, code: '', tone: 'empty' }; // feriado: en blanco
  if (status === 'No le toca') return { marks, code: '-', tone };
  return { marks, code: '', tone: 'empty' };
}

const PRESENT = new Set(['A tiempo', 'Tarde', 'Tarde justificada', 'Fuera de horario']);

function rowTotals(p: Personal, records: PersonalArrivalRecord[], cells: EventCell[]): EventRowTotals {
  const t: EventRowTotals = { daysPresent: 0, daysLate: 0, lateMin: 0, absences: cells.filter((c) => c.code === 'I').length };
  for (const r of records) {
    // Igual que "Horas no trabajadas": no cuenta días antes de que lo registraran.
    if (r.personalId !== p.id || r.date < p.createdAt || !PRESENT.has(r.status) || !r.arrivalTime) continue;
    t.daysPresent++;
    if (r.status === 'Tarde' || r.status === 'Tarde justificada') {
      t.daysLate++;
      const entry = r.expectedEntry ?? scheduleForDate(p.schedule, r.date)?.entry ?? null;
      if (entry) t.lateMin += Math.max(0, minutesOf(hhmm(r.arrivalTime) as string) - minutesOf(entry.slice(0, 5)));
    }
  }
  return t;
}

/** Horario del empleado: "07:45 - 14:45" si es igual todos los días; si no, "Variable". */
export function scheduleLabel(p: Personal): string {
  const labels = new Set(
    p.schedule.map((h) => `${h.entry.slice(0, 5)}${h.exit ? ` - ${h.exit.slice(0, 5)}` : ''}`),
  );
  if (labels.size === 0) return 'Sin horario';
  return labels.size === 1 ? [...labels][0] : 'Variable';
}

/**
 * Cuadrícula "Reporte de Eventos de Asistencia": por cada mes del rango, una fila por
 * empleado con las horas marcadas de cada día y sus totales del mes.
 */
export function buildPersonalEventsGrid(
  personal: Personal[],
  records: PersonalArrivalRecord[],
  talleres: PersonalTallerRecord[],
  from: string,
  to: string,
  today: string,
  nowHHmm: string,
  absenceAfterMin = DEFAULT_ABSENCE_AFTER_MIN,
): EventBlock[] {
  if (from > to) return [];
  const recordByKey = new Map(records.map((r) => [`${r.personalId}|${r.date}`, r]));
  const tallerByKey = new Map<string, PersonalTallerRecord[]>();
  for (const t of talleres) {
    const key = `${t.personalId}|${t.date}`;
    const list = tallerByKey.get(key);
    if (list) list.push(t);
    else tallerByKey.set(key, [t]);
  }

  return monthsBetween(from, to).map((month) => {
    const range = monthRangeWithin(month, from, to);
    const days: EventDay[] = dateKeysBetween(range.from, range.to).map((date) => {
      const wd = isoWeekdayOf(date);
      return { date, day: String(Number(date.slice(8, 10))), weekday: WEEKDAY_LETTER[wd], weekend: wd >= 6 };
    });
    const inMonth = <T extends { date: string }>(list: T[]) =>
      list.filter((r) => r.date >= range.from && r.date <= range.to);
    const monthRecords = inMonth(records);

    const rows: EventRow[] = personal.map((p) => {
      const cells = days.map((d) =>
          buildCell(
            p,
            d.date,
            recordByKey.get(`${p.id}|${d.date}`) ?? null,
            tallerByKey.get(`${p.id}|${d.date}`) ?? [],
            today,
            nowHHmm,
            absenceAfterMin,
          ),
      );
      return { personal: p, schedule: scheduleLabel(p), cells, totals: rowTotals(p, monthRecords, cells) };
    });
    return { month, from: range.from, to: range.to, days, rows };
  });
}

/** Texto de la casilla (marcas una por línea, o el código). */
export function eventCellText(cell: EventCell): string {
  return cell.marks.length > 0 ? cell.marks.join('\n') : cell.code;
}


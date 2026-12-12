import { describe, expect, it } from 'vitest';
import { buildPersonalEventsGrid, eventCellText, scheduleLabel } from './personalEventsGrid';
import { computeLostTime } from './personalLostTime';
import type { Personal, PersonalArrivalRecord, PersonalTallerRecord } from '@/types/personal';

const base: Personal = {
  id: 1,
  barcode: '12345678',
  fullName: 'PRUEBA, Ana',
  category: 'Docente Primaria',
  position: 'Docente',
  birthDate: null,
  address: null,
  phone: null,
  email: null,
  profilePhoto: null,
  active: true,
  createdAt: '2026-10-01',
  schedule: [1, 2, 3, 4, 5].map((d) => ({ day: d as 1, entry: '07:00', exit: '14:00' })),
};

const TODAY = '2026-11-20';

function rec(date: string, extra: Partial<PersonalArrivalRecord> = {}): PersonalArrivalRecord {
  return {
    id: 1,
    personalId: 1,
    date,
    arrivalTime: '07:00',
    status: 'A tiempo',
    expectedEntry: '07:00',
    expectedExit: '14:00',
    departureTime: '14:00',
    departureType: 'Normal',
    justificationReason: null,
    departureReason: null,
    registeredBy: 1,
    ...extra,
  };
}

function taller(date: string, extra: Partial<PersonalTallerRecord> = {}): PersonalTallerRecord {
  return { id: 1, personalId: 1, date, arrivalTime: '16:00', departureTime: '18:00', ...extra };
}

const grid = (
  records: PersonalArrivalRecord[],
  talleres: PersonalTallerRecord[] = [],
  from = '2026-11-02',
  to = '2026-11-06',
  p: Personal = base,
) => buildPersonalEventsGrid([p], records, talleres, from, to, TODAY, '10:00');

describe('buildPersonalEventsGrid', () => {
  it('llegada y salida apiladas', () => {
    const [block] = grid([rec('2026-11-02', { arrivalTime: '07:00:00', departureTime: '14:05:00' })]);
    expect(block.rows[0].cells[0]).toEqual({ marks: ['07:00', '14:05'], code: '', tone: 'normal' });
    expect(eventCellText(block.rows[0].cells[0])).toBe('07:00\n14:05');
  });

  it('agrega el taller en orden', () => {
    const [block] = grid([rec('2026-11-02')], [taller('2026-11-02', { arrivalTime: '15:00', departureTime: null })]);
    expect(block.rows[0].cells[0].marks).toEqual(['07:00', '14:00', '15:00']);
  });

  it('día pasado sin registro → I; falta justificada → IJ', () => {
    const [block] = grid([
      rec('2026-11-03', { arrivalTime: null, departureTime: null, status: 'Falta justificada' }),
    ]);
    expect(block.rows[0].cells[0]).toMatchObject({ marks: [], code: 'I', tone: 'absent' });
    expect(block.rows[0].cells[1]).toMatchObject({ marks: [], code: 'IJ', tone: 'justified' });
  });

  it('feriado sin registro → en blanco (no I ni IJ); si vino, se ve su marca', () => {
    const p = { ...base, nonWorkingDates: new Set(['2026-11-03', '2026-11-04']) };
    const [block] = grid([rec('2026-11-04')], [], '2026-11-02', '2026-11-06', p);
    expect(block.rows[0].cells[1]).toEqual({ marks: [], code: '', tone: 'empty' });
    expect(block.rows[0].cells[2].marks).toEqual(['07:00', '14:00']);
    expect(block.rows[0].totals.absences).toBe(3); // 2, 5 y 6 de nov.; el feriado no cuenta
    const [lost] = computeLostTime([p], [rec('2026-11-04')], '2026-11-02', '2026-11-06', TODAY, '10:00');
    expect(lost.absenceDays).toBe(3);
  });

  it('falta automática sin hora → I; falta con hora real muestra la hora', () => {
    const [block] = grid([
      rec('2026-11-02', { arrivalTime: null, departureTime: null, status: 'Falta' }),
      rec('2026-11-03', { arrivalTime: '15:10', departureTime: null, status: 'Falta' }),
    ]);
    expect(block.rows[0].cells[0].code).toBe('I');
    expect(block.rows[0].cells[1]).toMatchObject({ marks: ['15:10'], tone: 'absent' });
  });

  it('tarde en naranja y salida anticipada con *', () => {
    const [block] = grid([
      rec('2026-11-02', { arrivalTime: '07:20', status: 'Tarde', departureTime: '12:00', departureType: 'Anticipada' }),
    ]);
    expect(block.rows[0].cells[0]).toMatchObject({ marks: ['07:20', '12:00*'], tone: 'late' });
  });

  it('fin de semana sin horario → "-"; antes de su registro → vacío', () => {
    const [block] = grid([], [], '2026-11-07', '2026-11-09', { ...base, createdAt: '2026-11-08' });
    expect(block.days.map((d) => d.weekday)).toEqual(['S', 'D', 'L']);
    expect(block.rows[0].cells[0]).toMatchObject({ code: '', tone: 'empty' });
    expect(block.rows[0].cells[1]).toMatchObject({ code: '-', tone: 'off' });
    expect(block.days[1].weekend).toBe(true);
  });

  it('rango de dos meses → un bloque por mes con sus totales', () => {
    const blocks = grid(
      [rec('2026-10-30'), rec('2026-11-02', { arrivalTime: '07:10', status: 'Tarde' })],
      [],
      '2026-10-30',
      '2026-11-02',
    );
    expect(blocks.map((b) => b.month)).toEqual(['2026-10', '2026-11']);
    expect(blocks[0].days.map((d) => d.day)).toEqual(['30', '31']);
    expect(blocks[0].rows[0].totals).toEqual({ daysPresent: 1, daysLate: 0, lateMin: 0, absences: 0 });
    expect(blocks[1].rows[0].totals).toEqual({ daysPresent: 1, daysLate: 1, lateMin: 10, absences: 0 });
  });

  it('totales: tardanza en minutos, inasistencias, faltas no cuentan como asistencia', () => {
    const [block] = grid([
      rec('2026-11-02', { arrivalTime: '07:25', status: 'Tarde', departureTime: null }),
      rec('2026-11-03', { arrivalTime: '07:05:00', status: 'Tarde justificada' }),
      rec('2026-11-04', { arrivalTime: null, departureTime: null, status: 'Falta' }),
      rec('2026-11-05'),
    ]);
    expect(block.rows[0].totals).toEqual({ daysPresent: 3, daysLate: 2, lateMin: 30, absences: 2 });
  });

  it('horario del empleado', () => {
    expect(scheduleLabel(base)).toBe('07:00 - 14:00');
    expect(scheduleLabel({ ...base, schedule: [...base.schedule, { day: 6, entry: '08:00', exit: null }] })).toBe('Variable');
    expect(scheduleLabel({ ...base, schedule: [] })).toBe('Sin horario');
  });

  it('Min. Tard. coincide con la tardanza de "Horas no trabajadas"', () => {
    const records: PersonalArrivalRecord[] = [];
    const people: Personal[] = [1, 2, 3].map((id) => ({
      ...base,
      id,
      createdAt: id === 3 ? '2026-11-10' : '2026-10-01',
      schedule: base.schedule.map((h) => ({ ...h, entry: id === 2 ? '07:45' : '07:00' })),
    }));
    let n = 0;
    for (const p of people) {
      for (let d = 2; d <= 20; d++) {
        const date = `2026-11-${String(d).padStart(2, '0')}`;
        const k = (p.id * 7 + d * 3) % 9;
        const entry = p.id === 2 ? '07:45' : '07:00';
        if (k === 0) continue;
        const late = k < 4;
        const arrival = late ? (p.id === 2 ? `08:0${k}` : `07:1${k}`) : '06:55';
        records.push(
          rec(date, {
            id: ++n,
            personalId: p.id,
            arrivalTime: arrival,
            expectedEntry: k === 2 ? null : entry,
            status: late ? (k === 3 ? 'Tarde justificada' : 'Tarde') : 'A tiempo',
          }),
        );
      }
    }
    const [block] = buildPersonalEventsGrid(people, records, [], '2026-11-01', '2026-11-30', TODAY, '10:00');
    const lost = computeLostTime(people, records, '2026-11-01', '2026-11-30', TODAY, '10:00');
    block.rows.forEach((row, i) => expect(row.totals.lateMin).toBe(lost[i].lateMin));
    expect(block.rows[2].totals.lateMin).toBeGreaterThan(0);
  });
});

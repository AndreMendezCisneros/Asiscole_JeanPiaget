import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, ClipboardList, FileDown, FileSpreadsheet, RefreshCw, UserX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  StaffDataPanel,
  StaffDataPanelHeader,
  StaffEmptyState,
  StaffKpiStat,
  StaffTablePagination,
  StaffToolbar,
} from '@/components/staff';
import { PageHeader } from '@/components/layout/PageHeader';
import { PageLoader } from '@/components/ui/page-loader';
import { PersonalCategorySelect, PersonalEmployeeFilter, PersonalSearchField } from '@/components/personal/PersonalFilters';
import { matchesPersonalFilter, type CategoryFilter } from '@/lib/utils/personalFilter';
import { usePersonalAttendance } from '@/hooks/usePersonalAttendance';
import { useTablePagination } from '@/hooks/useTablePagination';
import { TABLE_PAGE_SIZE } from '@/lib/constants/tablePagination';
import { getLimaNow, getLimaTodayDate } from '@/lib/utils/limaDateTime';
import { computeLostTime, formatMinutes } from '@/lib/utils/personalLostTime';
import { computeOvertime } from '@/lib/utils/personalOvertime';
import { personalTallerService } from '@/lib/services/personalTallerService';
import type { PersonalTallerRecord } from '@/types/personal';
import { dateKeysBetween, monthStartOf, resolveDayStatus } from '@/lib/utils/personalAttendanceRows';
import { workScheduleFor } from '@/lib/utils/personalSchedule';
import { summarizePersonalAttendance, totalsOf } from '@/lib/utils/personalReportStats';
import { addDataSheet, createWorkbook, runExcelExport, saveWorkbook } from '@/lib/utils/excelExport';
import { PdfReportDocument, buildFilterSubtitle } from '@/lib/utils/pdfReportBuilder';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { buildPersonalEventsGrid } from '@/lib/utils/personalEventsGrid';
import { exportPersonalEventsExcel, exportPersonalEventsPdf } from '@/lib/utils/exportPersonalEventsReport';

type ReportKind = 'summary' | 'events';

/** Abreviatura por día para la hoja de detalle. */
const STATUS_SHORT: Record<string, string> = {
  'A tiempo': 'A',
  Tarde: 'T',
  'Tarde justificada': 'TJ',
  Falta: 'I',
  'Falta justificada': 'IJ',
  'Fuera de horario': 'FH',
  'Sin llegada': 'I',
  Pendiente: '',
  'No le toca': '-',
};

export const PersonalAttendanceReport = () => {
  const today = getLimaTodayDate();
  const [from, setFrom] = useState(monthStartOf(today));
  const [to, setTo] = useState(today);
  const { personal, records, absenceAfterMin, loading, refreshing, reload } = usePersonalAttendance(from, to);
  const [talleres, setTalleres] = useState<PersonalTallerRecord[]>([]);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [employeeId, setEmployeeId] = useState<number | null>(null);
  const [kind, setKind] = useState<ReportKind>('summary');

  const summary = useMemo(
    () =>
      summarizePersonalAttendance(
        personal.filter((p) => matchesPersonalFilter(p, search, category, employeeId)),
        records,
        from,
        to,
        today,
      ),
    [personal, records, from, to, today, search, category, employeeId],
  );
  const totals = totalsOf(summary);

  const loadTalleres = useCallback(async () => {
    const res = await personalTallerService.getRecords({ from, to });
    if (res.error) toast.error(res.error);
    setTalleres(res.records);
  }, [from, to]);

  useEffect(() => {
    void loadTalleres();
  }, [loadTalleres]);

  // Horas no trabajadas (total) y horas adicionales por empleado, en minutos.
  const lostById = useMemo(() => {
    const list = computeLostTime(
      summary.map((s) => s.personal),
      records,
      from,
      to,
      today,
      getLimaNow().time,
      absenceAfterMin,
    );
    return new Map(list.map((l) => [l.personal.id, l.lostTotalMin]));
  }, [summary, records, from, to, today, absenceAfterMin]);
  const overtimeById = useMemo(() => {
    const list = computeOvertime(summary.map((s) => s.personal), records, talleres, today);
    return new Map(list.map((o) => [o.personal.id, o.totalMin]));
  }, [summary, records, talleres, today]);
  const lostOf = (id: number) => formatMinutes(lostById.get(id) ?? 0);
  const overtimeOf = (id: number) => formatMinutes(overtimeById.get(id) ?? 0);

  const { page, pageSize, totalPages, goToPage, nextPage, prevPage, changePageSize, resetPage } =
    useTablePagination({ totalItems: summary.length, initialPageSize: TABLE_PAGE_SIZE });

  useEffect(() => {
    resetPage();
  }, [search, category, employeeId, from, to]); // eslint-disable-line react-hooks/exhaustive-deps

  const pageRows = summary.slice((page - 1) * pageSize, page * pageSize);
  const filterParts = [
    category !== 'all' && category,
    employeeId !== null && personal.find((p) => p.id === employeeId)?.fullName,
    search.trim() && `Búsqueda: ${search.trim()}`,
  ];
  const subtitle = buildFilterSubtitle([`Del ${from} al ${to}`, ...filterParts]);

  const summaryRow = (s: (typeof summary)[number]) => ({
    empleado: s.personal.fullName,
    cargo: s.personal.position || '—',
    programados: s.scheduledDays,
    atiempo: s.onTime,
    tarde: s.late,
    tj: s.lateJustified,
    faltas: s.absent + s.noRecord,
    fj: s.absentJustified,
    noTrabajadas: lostOf(s.personal.id),
    adicionales: overtimeOf(s.personal.id),
    puntualidad: s.punctuality == null ? '—' : `${s.punctuality}%`,
  });

  const exportPdf = async () => {
    const doc = new PdfReportDocument('landscape', 'Reporte de Asistencias del Personal', subtitle);
    await doc.drawCoverHeader();
    doc.drawKpiCards([
      { label: 'A tiempo', value: totals.onTime, tone: 'success' },
      { label: 'Tardanzas', value: totals.late, tone: 'warning' },
      { label: 'Inasistencias', value: totals.absent, tone: 'error' },
      { label: 'Justificadas', value: totals.justified, tone: 'info' },
    ]);
    doc.drawSectionTitle('Resumen por empleado');
    doc.drawTable(
      [
        { header: 'Empleado', dataKey: 'empleado' },
        { header: 'Cargo', dataKey: 'cargo', width: 40 },
        { header: 'Días programados', dataKey: 'programados', width: 22, align: 'center' },
        { header: 'A tiempo', dataKey: 'atiempo', width: 16, align: 'center' },
        { header: 'Tarde', dataKey: 'tarde', width: 14, align: 'center' },
        { header: 'TJ', dataKey: 'tj', width: 12, align: 'center' },
        { header: 'Inasist.', dataKey: 'faltas', width: 16, align: 'center' },
        { header: 'IJ', dataKey: 'fj', width: 12, align: 'center' },
        { header: 'Horas no trabajadas', dataKey: 'noTrabajadas', width: 24, align: 'center' },
        { header: 'Horas adicionales', dataKey: 'adicionales', width: 24, align: 'center' },
        { header: 'Puntualidad', dataKey: 'puntualidad', width: 22, align: 'center' },
      ],
      summary.map(summaryRow),
      { fontSize: 7.5 },
    );
    doc.drawParagraph('TJ = tarde justificada · I = inasistencia · IJ = inasistencia justificada · Horas no trabajadas = tardanzas + inasistencias + salidas anticipadas (incluye justificadas) · Horas adicionales = salida después de hora + taller + día sin horario');
    await doc.finalize(`reporte-asistencia-personal-${from}-a-${to}.pdf`);
  };

  const exportExcel = () =>
    runExcelExport('Reporte de asistencias del personal', async () => {
      const wb = createWorkbook('Reporte de asistencias del personal');
      await addDataSheet(
        wb,
        'Resumen',
        'Asistencia del personal — resumen',
        subtitle,
        ['Empleado', 'Cargo', 'Días programados', 'A tiempo', 'Tarde', 'Tarde justif.', 'Inasistencias', 'Inasistencias justif.', 'Horas no trabajadas', 'Horas adicionales', 'Puntualidad'],
        summary.map((s) => Object.values(summaryRow(s))),
      );
      const days = dateKeysBetween(from, to);
      const byKey = new Map(records.map((r) => [`${r.personalId}|${r.date}`, r]));
      await addDataSheet(
        wb,
        'Detalle diario',
        'Asistencia del personal — detalle por día',
        `${subtitle} · A, T, TJ, I, IJ, FH; - = no le toca`,
        ['Empleado', ...days.map((d) => d.slice(8, 10) + '/' + d.slice(5, 7))],
        summary.map((s) => [
          s.personal.fullName,
          ...days.map((d) => {
            if (d < s.personal.createdAt) return '';
            if (s.personal.nonWorkingDates?.has(d) && !byKey.has(`${s.personal.id}|${d}`)) return ''; // feriado
            const record = byKey.get(`${s.personal.id}|${d}`) ?? null;
            const status = resolveDayStatus(workScheduleFor(s.personal, d), record, d, today, '23:59');
            return STATUS_SHORT[status] ?? '';
          }),
        ]),
      );
      await saveWorkbook(wb, `reporte-asistencia-personal-${from}-a-${to}.xlsx`);
    });

  const eventsGrid = () =>
    buildPersonalEventsGrid(
      summary.map((s) => s.personal),
      records,
      talleres,
      from,
      to,
      today,
      getLimaNow().time,
      absenceAfterMin,
    );
  const eventsInfo = () => ({ period: `${from} ~ ${to}`, today, filters: buildFilterSubtitle(filterParts) });
  const eventsFile = `reporte-eventos-asistencia-personal-${from}-a-${to}`;

  const handlePdf = () => {
    if (kind === 'summary') return void exportPdf();
    void exportPersonalEventsPdf(eventsGrid(), eventsInfo(), `${eventsFile}.pdf`).catch((e) => {
      console.error(e);
      toast.error('No se pudo generar el PDF');
    });
  };
  const handleExcel = () => {
    if (kind === 'summary') return void exportExcel();
    void runExcelExport('Reporte de eventos de asistencia', () =>
      exportPersonalEventsExcel(eventsGrid(), eventsInfo(), `${eventsFile}.xlsx`),
    );
  };

  if (loading) return <PageLoader message="Cargando reporte de asistencias..." />;

  return (
    <div className="app-page app-page-shell">
      <PageHeader
        icon={ClipboardList}
        eyebrow="Personal"
        title="Reporte de Asistencias del Personal"
        description="Puntualidad, tardanzas e inasistencias por empleado según su horario"
        accent="info"
      >
        <div className="flex gap-2">
          <Button variant="outline-primary" onClick={handleExcel} disabled={summary.length === 0}>
            <FileSpreadsheet className="mr-2 h-4 w-4" />
            Excel
          </Button>
          <Button variant="info" onClick={handlePdf} disabled={summary.length === 0}>
            <FileDown className="mr-2 h-4 w-4" />
            PDF
          </Button>
        </div>
      </PageHeader>

      <div className="app-kpi-grid !grid-cols-1 sm:!grid-cols-3">
        <StaffKpiStat label="A tiempo" value={totals.onTime} hint="Llegadas puntuales" icon={CheckCircle2} tone="success" />
        <StaffKpiStat label="Tardanzas" value={totals.late} hint="Incluye justificadas" icon={AlertTriangle} tone="warning" />
        <StaffKpiStat label="Inasistencias" value={totals.absent} hint="Sin justificar" icon={UserX} tone="accent" />
      </div>

      <StaffToolbar title="Filtros" description="Tipo de reporte, rango, nombre o categoría">
        <div className="space-y-2">
          <Label htmlFor="par-kind">Tipo de reporte</Label>
          <Select value={kind} onValueChange={(v) => setKind(v as ReportKind)}>
            <SelectTrigger id="par-kind">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="summary">Resumen</SelectItem>
              <SelectItem value="events">Eventos de asistencia</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="par-from">Desde</Label>
          <Input id="par-from" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value || from)} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="par-to">Hasta</Label>
          <Input id="par-to" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value || to)} />
        </div>
        <PersonalSearchField id="par-search" value={search} onChange={setSearch} />
        <PersonalEmployeeFilter employees={personal} value={employeeId} onChange={setEmployeeId} />
        <PersonalCategorySelect value={category} onChange={setCategory} />
        <div className="flex items-end">
          <Button variant="outline" onClick={() => void reload(true)} className="w-full" disabled={refreshing}>
            <RefreshCw className={`mr-2 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
            Actualizar
          </Button>
        </div>
      </StaffToolbar>

      <StaffDataPanel>
        <StaffDataPanelHeader
          title={`Resumen por empleado (${summary.length})`}
          description={
            kind === 'events'
              ? 'Eventos de asistencia: descárgalo en PDF o Excel (horas marcadas por día, una fila por empleado). Abajo, el resumen.'
              : 'Inasistencias = las del cierre automático + días sin registro. Puntualidad = a tiempo / llegadas.'
          }
        />
        <div className="p-4 pt-0 sm:p-5 sm:pt-0">
          {summary.length === 0 ? (
            <StaffEmptyState icon={ClipboardList} title="Sin personal" description="No hay empleados con esos filtros" />
          ) : (
            <>
              <div className="app-table-wrap">
                <Table aria-label="Resumen de asistencia del personal">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Empleado</TableHead>
                      <TableHead className="text-center">Días programados</TableHead>
                      <TableHead className="text-center">A tiempo</TableHead>
                      <TableHead className="text-center">Tarde</TableHead>
                      <TableHead className="text-center">TJ</TableHead>
                      <TableHead className="text-center">Inasistencias</TableHead>
                      <TableHead className="text-center">IJ</TableHead>
                      <TableHead className="text-center">Horas no trabajadas</TableHead>
                      <TableHead className="text-center">Horas adicionales</TableHead>
                      <TableHead className="text-center">Puntualidad</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pageRows.map((s) => (
                      <TableRow key={s.personal.id}>
                        <TableCell>
                          <p className="font-medium">{s.personal.fullName}</p>
                          <p className="text-xs text-muted-foreground">{s.personal.position || '—'}</p>
                        </TableCell>
                        <TableCell className="text-center">{s.scheduledDays}</TableCell>
                        <TableCell className="text-center">{s.onTime}</TableCell>
                        <TableCell className="text-center">{s.late}</TableCell>
                        <TableCell className="text-center">{s.lateJustified}</TableCell>
                        <TableCell className="text-center font-semibold">{s.absent + s.noRecord}</TableCell>
                        <TableCell className="text-center">{s.absentJustified}</TableCell>
                        <TableCell className="text-center font-mono">{lostOf(s.personal.id)}</TableCell>
                        <TableCell className="text-center font-mono">{overtimeOf(s.personal.id)}</TableCell>
                        <TableCell className="text-center">{s.punctuality == null ? '—' : `${s.punctuality}%`}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              {summary.length > pageSize && (
                <StaffTablePagination
                  page={page}
                  totalPages={totalPages}
                  pageSize={pageSize}
                  totalItems={summary.length}
                  onPrev={prevPage}
                  onNext={nextPage}
                  onGoToPage={goToPage}
                  onPageSizeChange={changePageSize}
                />
              )}
            </>
          )}
        </div>
      </StaffDataPanel>
    </div>
  );
};

export default PersonalAttendanceReport;

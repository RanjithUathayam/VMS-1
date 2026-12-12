import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AuthService } from '../../services/auth.service';
import {
    JoLineEntry, JoProgress, JoReportFilter, JoReportRow, JoReportSummary, JoStatusReportService,
} from '../../services/jo-status-report.service';
import { fmtDate } from '../../utils/qc-print';

declare const Swal: any;

const defaultFilter = (): JoReportFilter => ({ fromDate: '', toDate: '', vendor: '', style: '', search: '', progress: '' });

const STAGE_LABELS: Record<string, string> = {
    fabricPreparation: 'Fabric Preparation',
    fusingComponent:   'Fusing & Component',
    sewingAssembly:    'Sewing Assembly',
    finishingSewing:   'Finishing Sewing',
    qualityFinishing:  'Quality & Finishing',
    packingDispatch:   'Packing & Dispatch',
};

const errMsg = (err: any, fallback: string) => err?.error?.message || err?.message || fallback;

/**
 * JO Status Report — admin/staff see every JO; a vendor login sees only the JOs
 * raised against its own party code (enforced by the API, not just the UI).
 */
@Component({
    standalone: true,
    selector: 'jo-status-report',
    imports: [CommonModule],
    templateUrl: './jo-status-report.component.html',
    styleUrls: ['../qc-inspection/qc-shared.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class JoStatusReportComponent implements OnInit {
    private svc  = inject(JoStatusReportService);
    private auth = inject(AuthService);

    readonly fmtDate = fmtDate;
    readonly progressOptions: JoProgress[] = ['Not Started', 'In Progress', 'Completed', 'Vendor Entry Created'];
    readonly stageCols: Array<{ col: keyof JoReportRow; short: string; label: string }> = [
        { col: 'FabricPreparation', short: 'Fabric',    label: STAGE_LABELS['fabricPreparation'] },
        { col: 'FusingComponent',   short: 'Fusing',    label: STAGE_LABELS['fusingComponent'] },
        { col: 'SewingAssembly',    short: 'Sewing',    label: STAGE_LABELS['sewingAssembly'] },
        { col: 'FinishingSewing',   short: 'Finishing', label: STAGE_LABELS['finishingSewing'] },
        { col: 'QualityFinishing',  short: 'Quality',   label: STAGE_LABELS['qualityFinishing'] },
        { col: 'PackingDispatch',   short: 'Packing',   label: STAGE_LABELS['packingDispatch'] },
    ];

    isVendor = computed(() => this.auth.currentUser()?.role === 'vendor');
    vendorName = computed(() => this.auth.currentUser()?.name || '');

    filter  = signal<JoReportFilter>(defaultFilter());
    rows    = signal<JoReportRow[]>([]);
    summary = signal<JoReportSummary | null>(null);
    loading = signal(false);
    error   = signal('');

    detailJo      = signal<JoReportRow | null>(null);
    detailRows    = signal<JoLineEntry[]>([]);
    detailLoading = signal(false);

    /** Line entries rolled up by stage → line → date for the detail modal. */
    detailGroups = computed(() => {
        const groups = new Map<string, { stage: string; total: number; lines: Map<string, number> }>();
        for (const e of this.detailRows()) {
            const stage = STAGE_LABELS[e.Stage] || e.Stage;
            if (!groups.has(stage)) groups.set(stage, { stage, total: 0, lines: new Map() });
            const g = groups.get(stage)!;
            const key = `${e.LineNo || '—'}|${fmtDate(e.EntryDate || e.CreatedAt)}`;
            g.lines.set(key, (g.lines.get(key) || 0) + (Number(e.Qty) || 0));
            g.total += Number(e.Qty) || 0;
        }
        const order = Object.values(STAGE_LABELS);
        return [...groups.values()]
            .sort((a, b) => order.indexOf(a.stage) - order.indexOf(b.stage))
            .map(g => ({
                stage: g.stage, total: g.total,
                lines: [...g.lines.entries()].map(([k, qty]) => { const [line, date] = k.split('|'); return { line, date, qty }; }),
            }));
    });

    totals = computed(() => {
        const rows = this.rows();
        const sum = (c: keyof JoReportRow) => rows.reduce((a, r) => a + (Number(r[c]) || 0), 0);
        return {
            orderQty: sum('OrderQty'), balanceQty: sum('BalanceQty'),
            stages: this.stageCols.map(s => sum(s.col)),
        };
    });

    ngOnInit(): void { this.load(); }

    setFilter<K extends keyof JoReportFilter>(key: K, value: JoReportFilter[K]): void {
        this.filter.update(f => ({ ...f, [key]: value }));
    }

    apply(): void {
        const f = this.filter();
        if (f.fromDate && f.toDate && f.fromDate > f.toDate) {
            Swal.fire({ icon: 'warning', title: 'Invalid date range', text: 'From date must be on or before To date.' });
            return;
        }
        this.load();
    }

    reset(): void { this.filter.set(defaultFilter()); this.load(); }

    quickFilter(progress: '' | JoProgress): void { this.setFilter('progress', progress); this.load(); }

    async load(): Promise<void> {
        this.loading.set(true);
        this.error.set('');
        try {
            const res = await this.svc.list(this.filter());
            this.rows.set(res?.data || []);
            this.summary.set(res?.summary || null);
        } catch (err) {
            this.rows.set([]);
            this.summary.set(null);
            this.error.set(errMsg(err, 'Failed to load the JO Status Report.'));
        } finally {
            this.loading.set(false);
        }
    }

    progressClass(p: JoProgress): string {
        switch (p) {
            case 'Vendor Entry Created': return 'bg-emerald-100 text-emerald-800';
            case 'Completed':            return 'bg-sky-100 text-sky-800';
            case 'In Progress':          return 'bg-amber-100 text-amber-800';
            default:                     return 'bg-slate-100 text-slate-600';
        }
    }

    stageQty(r: JoReportRow, col: keyof JoReportRow): number { return Number(r[col]) || 0; }

    async openDetail(r: JoReportRow): Promise<void> {
        this.detailJo.set(r);
        this.detailRows.set([]);
        this.detailLoading.set(true);
        try { this.detailRows.set(await this.svc.detail(r.Id)); }
        catch (err) { Swal.fire({ icon: 'error', title: 'Error', text: errMsg(err, 'Failed to load JO details.') }); }
        finally { this.detailLoading.set(false); }
    }

    closeDetail(): void { this.detailJo.set(null); }

    /** Exports the rows currently shown as an Excel-compatible CSV. */
    exportCsv(): void {
        const data = this.rows();
        if (!data.length) { Swal.fire({ icon: 'info', title: 'Nothing to export', text: 'No JOs match the current filters.' }); return; }

        const cols: Array<[string, (r: JoReportRow) => unknown]> = [
            ['JO No', r => r.JO_No], ['Entry Date', r => fmtDate(r.EntryDate || r.CreatedAt)],
            ['Doc Type', r => r.DocType], ['Doc No', r => r.DocNum],
            ['Vendor Code', r => r.VendorCode], ['Vendor Name', r => r.VendorName], ['Style', r => r.Style],
            ['Order Qty', r => r.OrderQty],
            ...this.stageCols.map((s): [string, (r: JoReportRow) => unknown] => [s.label, r => r[s.col]]),
            ['Balance Qty', r => r.BalanceQty], ['Completion %', r => r.CompletionPct],
            ['Current Stage', r => r.CurrentStage], ['Status', r => r.Progress],
            ['Vendor Entry Qty', r => r.VendorEntryQty ?? ''], ['Vendor Entry Date', r => fmtDate(r.VendorEntryDate)],
            ['Created By', r => r.CreatedBy], ['Last Updated', r => fmtDate(r.UpdatedAt)], ['Updated By', r => r.UpdatedBy],
        ];
        const cell = (v: unknown) => {
            let s = v === null || v === undefined ? '' : String(v);
            if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;   // block spreadsheet formula injection
            return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        const lines = [cols.map(c => cell(c[0])).join(','), ...data.map(r => cols.map(c => cell(c[1](r))).join(','))];
        const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const f = this.filter();
        a.href = url;
        a.download = `JO_Status_Report_${f.fromDate || 'all'}_to_${f.toDate || 'all'}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
}

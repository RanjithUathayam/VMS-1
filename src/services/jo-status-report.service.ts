import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../environments/environment';

export type JoProgress = 'Not Started' | 'In Progress' | 'Completed' | 'Vendor Entry Created';

export interface JoReportFilter {
    fromDate: string; toDate: string; vendor: string; style: string; search: string; progress: '' | JoProgress;
}

export interface JoReportRow {
    Id: number; JO_No: string; DocType: string; DocNum: string;
    VendorCode: string; VendorName: string; Style: string;
    OrderQty: number; EntryDate: string; CreatedAt: string; CreatedBy: string;
    FabricPreparation: number; FusingComponent: number; SewingAssembly: number;
    FinishingSewing: number; QualityFinishing: number; PackingDispatch: number;
    UpdatedAt: string | null; UpdatedBy: string | null;
    VendorEntryId: number | null; VendorEntryQty: number | null; VendorEntryDate: string | null;
    CurrentStage: string; Progress: JoProgress; BalanceQty: number; CompletionPct: number;
}

export interface JoReportSummary {
    totalJo: number; vendors: number; orderQty: number; packedQty: number; balanceQty: number;
    notStarted: number; inProgress: number; completed: number; vendorEntry: number;
    stages: Array<{ key: string; label: string; qty: number }>;
}

export interface JoLineEntry {
    Stage: string; LineNo: string; EntryDate: string; EntryTime: string;
    Colour: string; Slive: string; Size: string; Qty: number; CreatedBy: string; CreatedAt: string;
}

@Injectable({ providedIn: 'root' })
export class JoStatusReportService {
    private http = inject(HttpClient);
    private api  = environment.apiUrl + '/joStatusReport';

    list(filter: JoReportFilter): Promise<{ data: JoReportRow[]; summary: JoReportSummary; scope: 'all' | 'vendor' }> {
        return firstValueFrom(this.http.post<any>(`${this.api}/list`, filter));
    }

    detail(joId: number): Promise<JoLineEntry[]> {
        return firstValueFrom(this.http.post<any>(`${this.api}/detail`, { joId })).then(r => r?.data || []);
    }
}

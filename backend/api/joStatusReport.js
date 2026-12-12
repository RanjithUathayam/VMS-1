const express = require('express');
const router  = express.Router();
const { pool, sql } = require('../db');
const { authenticate } = require('../middleware/auth');
const { sendServerError } = require('../utils/respond');

// ── Access ─────────────────────────────────────────────────
// The report is open to anyone holding `joStatusReport` or `joStatus`.
// Admin (and every non-vendor role) sees all JOs; a vendor sees only
// the JOs raised against their own party code.
function authorizeReport(req, res, next) {
    const user  = req.user;
    const perms = Array.isArray(user?.permissions) ? user.permissions : [];
    if (user?.role === 'admin' || perms.includes('joStatusReport') || perms.includes('joStatus')) return next();
    return res.status(403).json({ status: 0, message: 'You do not have permission to view this report.' });
}

router.use(authenticate, authorizeReport);

const isVendor = user => user?.role === 'vendor';

function vendorPartyCode(req, res) {
    const code = String(req.user.partyCode || '').trim();
    if (!code) res.status(403).json({ status: 0, message: 'Vendor account has no party code.' });
    return code;
}

const STAGES = [
    { col: 'FabricPreparation', key: 'fabricPreparation', label: 'Fabric Preparation' },
    { col: 'FusingComponent',   key: 'fusingComponent',   label: 'Fusing & Component' },
    { col: 'SewingAssembly',    key: 'sewingAssembly',    label: 'Sewing Assembly' },
    { col: 'FinishingSewing',   key: 'finishingSewing',   label: 'Finishing Sewing' },
    { col: 'QualityFinishing',  key: 'qualityFinishing',  label: 'Quality & Finishing' },
    { col: 'PackingDispatch',   key: 'packingDispatch',   label: 'Packing & Dispatch' },
];

const PROGRESS = ['Not Started', 'In Progress', 'Completed', 'Vendor Entry Created'];

/** Derives current stage, progress state and completion % for a JO row. */
function decorate(r) {
    const orderQty = Number(r.OrderQty) || 0;
    const packed   = Number(r.PackingDispatch) || 0;
    let currentStage = '—';
    for (let i = STAGES.length - 1; i >= 0; i--) {
        if ((Number(r[STAGES[i].col]) || 0) > 0) { currentStage = STAGES[i].label; break; }
    }
    let progress;
    if (r.VendorEntryId)                          progress = 'Vendor Entry Created';
    else if (orderQty > 0 && packed >= orderQty)  progress = 'Completed';
    else if (currentStage !== '—')                progress = 'In Progress';
    else                                          progress = 'Not Started';

    return {
        ...r,
        CurrentStage:  currentStage,
        Progress:      progress,
        BalanceQty:    Math.max(0, orderQty - packed),
        CompletionPct: orderQty > 0 ? Math.min(100, Math.round((packed / orderQty) * 1000) / 10) : 0,
    };
}

async function tablesExist() {
    const r = await pool.request().query(`
        SELECT CASE WHEN OBJECT_ID('JO_Master') IS NOT NULL AND OBJECT_ID('JO_StageStatus') IS NOT NULL
                     AND OBJECT_ID('JO_VendorEntry') IS NOT NULL THEN 1 ELSE 0 END AS ok`);
    return r.recordset[0]?.ok === 1;
}

const isIsoDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const text = (v, max = 100) => String(v ?? '').trim().slice(0, max);

// ── POST /list ─────────────────────────────────────────────
// Body: { fromDate?, toDate?, vendor?, style?, search?, progress? }
router.post('/list', async (req, res) => {
    const vendorOnly = isVendor(req.user);
    let partyCode = '';
    if (vendorOnly) { partyCode = vendorPartyCode(req, res); if (!partyCode) return; }

    const { fromDate, toDate } = req.body || {};
    const vendor   = vendorOnly ? '' : text(req.body?.vendor);
    const style    = text(req.body?.style);
    const search   = text(req.body?.search);
    const progress = PROGRESS.includes(req.body?.progress) ? req.body.progress : '';

    try {
        if (!(await tablesExist())) {
            return res.json({ status: 1, data: [], summary: summarize([]), scope: vendorOnly ? 'vendor' : 'all' });
        }

        const request = pool.request();
        const where = [`m.Status = 'Active'`];
        if (vendorOnly) {
            request.input('partyCode', sql.NVarChar, partyCode);
            where.push('LTRIM(RTRIM(m.VendorCode)) = @partyCode');
        }
        if (isIsoDate(fromDate)) { request.input('fromDate', sql.Date, fromDate); where.push('CAST(ISNULL(m.EntryDate, m.CreatedAt) AS DATE) >= @fromDate'); }
        if (isIsoDate(toDate))   { request.input('toDate',   sql.Date, toDate);   where.push('CAST(ISNULL(m.EntryDate, m.CreatedAt) AS DATE) <= @toDate'); }
        if (vendor) { request.input('vendor', sql.NVarChar, `%${vendor}%`); where.push('(m.VendorCode LIKE @vendor OR m.VendorName LIKE @vendor)'); }
        if (style)  { request.input('style',  sql.NVarChar, `%${style}%`);  where.push('m.Style LIKE @style'); }
        if (search) { request.input('search', sql.NVarChar, `%${search}%`); where.push('(m.JO_No LIKE @search OR m.DocNum LIKE @search OR m.CreatedBy LIKE @search)'); }

        const result = await request.query(`
            SELECT
                m.Id, m.JO_No, m.DocType, m.DocNum,
                m.VendorCode, m.VendorName, m.Style,
                m.OrderQty, m.EntryDate, m.CreatedAt, m.CreatedBy,
                ISNULL(s.FabricPreparation, 0) AS FabricPreparation,
                ISNULL(s.FusingComponent,   0) AS FusingComponent,
                ISNULL(s.SewingAssembly,    0) AS SewingAssembly,
                ISNULL(s.FinishingSewing,   0) AS FinishingSewing,
                ISNULL(s.QualityFinishing,  0) AS QualityFinishing,
                ISNULL(s.PackingDispatch,   0) AS PackingDispatch,
                s.UpdatedAt, s.UpdatedBy,
                ve.Id        AS VendorEntryId,
                ve.FinalQty  AS VendorEntryQty,
                ve.CreatedAt AS VendorEntryDate
            FROM JO_Master m
            LEFT JOIN (
                SELECT JO_Id, FabricPreparation, FusingComponent, SewingAssembly,
                       FinishingSewing, QualityFinishing, PackingDispatch, UpdatedAt, UpdatedBy,
                       ROW_NUMBER() OVER (PARTITION BY JO_Id ORDER BY UpdatedAt DESC) AS rn
                FROM JO_StageStatus
            ) s ON s.JO_Id = m.Id AND s.rn = 1
            OUTER APPLY (
                SELECT TOP 1 Id, FinalQty, CreatedAt FROM JO_VendorEntry WHERE JO_Id = m.Id ORDER BY Id
            ) ve
            WHERE ${where.join(' AND ')}
            ORDER BY m.CreatedAt DESC
        `);

        let rows = result.recordset.map(decorate);
        if (progress) rows = rows.filter(r => r.Progress === progress);

        res.json({ status: 1, data: rows, summary: summarize(rows), scope: vendorOnly ? 'vendor' : 'all' });
    } catch (err) {
        sendServerError(res, err, 'joStatusReport/list', 'Failed to load the JO Status Report.');
    }
});

function summarize(rows) {
    const sum = col => rows.reduce((a, r) => a + (Number(r[col]) || 0), 0);
    const count = p => rows.filter(r => r.Progress === p).length;
    return {
        totalJo:       rows.length,
        vendors:       new Set(rows.map(r => String(r.VendorCode || '').trim())).size,
        orderQty:      sum('OrderQty'),
        packedQty:     sum('PackingDispatch'),
        balanceQty:    sum('BalanceQty'),
        notStarted:    count('Not Started'),
        inProgress:    count('In Progress'),
        completed:     count('Completed'),
        vendorEntry:   count('Vendor Entry Created'),
        stages:        STAGES.map(s => ({ key: s.key, label: s.label, qty: sum(s.col) })),
    };
}

// ── POST /detail ───────────────────────────────────────────
// Body: { joId } — stage-wise line entries for one JO (vendor: own JOs only)
router.post('/detail', async (req, res) => {
    const joId = parseInt(req.body?.joId, 10);
    if (!joId) return res.status(400).json({ status: 0, message: 'joId is required' });

    try {
        if (!(await tablesExist())) return res.status(404).json({ status: 0, message: 'JO not found.' });

        const owner = await pool.request().input('joId', sql.Int, joId)
            .query(`SELECT VendorCode FROM JO_Master WHERE Id = @joId AND Status = 'Active'`);
        if (!owner.recordset.length) return res.status(404).json({ status: 0, message: 'JO not found.' });

        if (isVendor(req.user)) {
            const partyCode = vendorPartyCode(req, res);
            if (!partyCode) return;
            if (String(owner.recordset[0].VendorCode || '').trim() !== partyCode) {
                return res.status(403).json({ status: 0, message: 'You do not have access to this JO.' });
            }
        }

        const entries = await pool.request().input('joId', sql.Int, joId).query(`
            SELECT Stage, [LineNo] AS [LineNo], EntryDate, EntryTime, Colour, Slive, Size, Qty, CreatedBy, CreatedAt
            FROM JO_LineEntries
            WHERE JO_Id = @joId
            ORDER BY CreatedAt DESC
        `);
        res.json({ status: 1, data: entries.recordset });
    } catch (err) {
        sendServerError(res, err, 'joStatusReport/detail', 'Failed to load JO details.');
    }
});

module.exports = router;

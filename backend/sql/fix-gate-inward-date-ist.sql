/* Converts MaterialTransactions.GateInwardDate from UTC to IST (+5:30).

   The API used to store this column in UTC; it now stores IST via GETDATE().
   Set @DeployedAtIST to the IST time the fixed API went live. Every value the old
   API wrote is earlier than that moment in UTC; every value the fixed API writes is later.

   Safe to re-run: converted rows are recorded in MaterialTransactions_GateInwardDate_Backup
   and skipped. To roll back:
     UPDATE t SET GateInwardDate = b.OldValue
     FROM dbo.MaterialTransactions t
     JOIN dbo.MaterialTransactions_GateInwardDate_Backup b
       ON b.Id = t.Id AND b.NewValue = t.GateInwardDate;
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET LOCK_TIMEOUT 15000;

DECLARE @DeployedAtIST DATETIME = NULL;  -- e.g. '2026-12-29T18:30:00'

IF @DeployedAtIST IS NULL OR @DeployedAtIST > GETDATE()
    THROW 50000, 'Set @DeployedAtIST to the (past) IST time the fixed API went live.', 1;

DECLARE @CutoffUtc DATETIME = DATEADD(MINUTE, -330, @DeployedAtIST);

BEGIN TRANSACTION;

IF OBJECT_ID('dbo.MaterialTransactions_GateInwardDate_Backup') IS NULL
    CREATE TABLE dbo.MaterialTransactions_GateInwardDate_Backup (
        Id          INT      NOT NULL,
        EntryId     BIGINT   NULL,
        OldValue    DATETIME NOT NULL,
        NewValue    DATETIME NOT NULL,
        ConvertedAt DATETIME NOT NULL DEFAULT GETDATE(),
        INDEX IX_GateInwardDate_Backup_Id (Id, NewValue)
    );

UPDATE t
SET GateInwardDate = DATEADD(MINUTE, 330, t.GateInwardDate)
OUTPUT inserted.Id, inserted.EntryId, deleted.GateInwardDate, inserted.GateInwardDate
INTO dbo.MaterialTransactions_GateInwardDate_Backup (Id, EntryId, OldValue, NewValue)
FROM dbo.MaterialTransactions t
WHERE t.GateInwardDate <= @CutoffUtc
  AND NOT EXISTS (
      SELECT 1 FROM dbo.MaterialTransactions_GateInwardDate_Backup b
      WHERE b.Id = t.Id AND b.NewValue = t.GateInwardDate
  );

DECLARE @Converted INT = @@ROWCOUNT;

COMMIT TRANSACTION;

SELECT @Converted AS RowsConverted;

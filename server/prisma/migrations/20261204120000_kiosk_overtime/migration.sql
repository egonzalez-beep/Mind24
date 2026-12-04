ALTER TYPE "KioskAttendanceAction" ADD VALUE 'SET_OVERTIME';

ALTER TABLE "KioskAttendanceAdjustment"
  ADD COLUMN "overtimeMinutes" INTEGER,
  ADD COLUMN "overtimeRevision" INTEGER,
  ADD CONSTRAINT "KioskAttendanceAdjustment_overtime_values_check" CHECK (
    ("action"::text = 'SET_OVERTIME' AND "overtimeMinutes" IS NOT NULL AND "overtimeMinutes" BETWEEN 0 AND 1440
      AND "overtimeRevision" IS NOT NULL AND "overtimeRevision" > 0)
    OR ("action"::text <> 'SET_OVERTIME' AND "overtimeMinutes" IS NULL AND "overtimeRevision" IS NULL)
  );

CREATE UNIQUE INDEX "KioskAttendanceAdjustment_employeeId_date_overtimeRevision_key"
  ON "KioskAttendanceAdjustment"("employeeId", "date", "overtimeRevision");

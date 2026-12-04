CREATE TABLE "KioskAttendancePeriod" (
  "id" TEXT NOT NULL,
  "clockId" TEXT NOT NULL,
  "from" DATE NOT NULL,
  "to" DATE NOT NULL,
  "closedAt" TIMESTAMPTZ(6),
  "snapshot" JSONB NOT NULL,
  "history" JSONB NOT NULL,
  CONSTRAINT "KioskAttendancePeriod_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "KioskAttendancePeriod_dates_check" CHECK ("from" <= "to"),
  CONSTRAINT "KioskAttendancePeriod_clockId_fkey"
    FOREIGN KEY ("clockId") REFERENCES "KioskClock"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "KioskAttendancePeriod_clockId_from_to_key"
  ON "KioskAttendancePeriod"("clockId", "from", "to");

CREATE TABLE "KioskShift" (
  "id" TEXT NOT NULL,
  "clockId" TEXT NOT NULL,
  "name" VARCHAR(60) NOT NULL,
  "schedule" JSONB NOT NULL,
  CONSTRAINT "KioskShift_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "KioskShift_clockId_fkey" FOREIGN KEY ("clockId") REFERENCES "KioskClock"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "KioskShift_clockId_name_key" ON "KioskShift"("clockId", "name");
ALTER TABLE "KioskEmployeeSchedule" ADD COLUMN "shiftId" TEXT, ADD COLUMN "shiftName" VARCHAR(60);

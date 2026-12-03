ALTER TABLE "KioskClock" ADD COLUMN "payrollWeekEnd" INTEGER;
ALTER TABLE "KioskClock" ADD CONSTRAINT "KioskClock_payrollWeekEnd_check"
  CHECK ("payrollWeekEnd" BETWEEN 1 AND 7);

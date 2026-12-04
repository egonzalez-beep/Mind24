ALTER TABLE "KioskClock"
ADD COLUMN "incidentReasons" TEXT[] NOT NULL
DEFAULT ARRAY['Permiso autorizado', 'Incapacidad', 'Olvido de checada', 'Comisión de trabajo']::TEXT[];

ALTER TABLE "KioskAttendanceAdjustment"
ADD COLUMN "isCatalogReason" BOOLEAN NOT NULL DEFAULT false;

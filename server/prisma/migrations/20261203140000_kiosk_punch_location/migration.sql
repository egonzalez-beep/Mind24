CREATE TYPE "KioskPunchLocationStatus" AS ENUM ('CAPTURED', 'MISSING');
ALTER TABLE "KioskEmployee" ADD COLUMN "requiresPunchLocation" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "KioskPunch" ADD COLUMN "locationAccuracyMeters" DOUBLE PRECISION,
ADD COLUMN "locationLatitude" DOUBLE PRECISION,
ADD COLUMN "locationLongitude" DOUBLE PRECISION,
ADD COLUMN "locationStatus" "KioskPunchLocationStatus";

CREATE TYPE "KioskPunchPhotoStatus" AS ENUM ('CAPTURED', 'MISSING');
ALTER TABLE "KioskEmployee" ADD COLUMN "requiresPunchPhoto" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "KioskPunch" ADD COLUMN "photoStatus" "KioskPunchPhotoStatus";
CREATE TABLE "KioskPunchPhoto" (
    "punchId" TEXT NOT NULL,
    "jpeg" BYTEA NOT NULL,
    "expiresAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "KioskPunchPhoto_pkey" PRIMARY KEY ("punchId")
);
CREATE INDEX "KioskPunchPhoto_expiresAt_idx" ON "KioskPunchPhoto"("expiresAt");
ALTER TABLE "KioskPunchPhoto" ADD CONSTRAINT "KioskPunchPhoto_punchId_fkey"
    FOREIGN KEY ("punchId") REFERENCES "KioskPunch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "KioskClock"
    ADD COLUMN "employerLegalName" VARCHAR(160),
    ADD COLUMN "employerRfc" VARCHAR(13),
    ADD COLUMN "employerRegistration" VARCHAR(32);

ALTER TABLE "KioskEmployee"
    ADD COLUMN "curp" VARCHAR(18),
    ADD COLUMN "jobCategory" VARCHAR(120);

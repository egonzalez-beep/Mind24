ALTER TYPE "UserRole" ADD VALUE 'psicologo';

ALTER TABLE "Organization" ADD COLUMN "mindFitnessEnabled" BOOLEAN NOT NULL DEFAULT false;

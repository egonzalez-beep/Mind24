CREATE TYPE "RecruitmentCandidatePaymentStatus" AS ENUM ('PENDING', 'INVOICING', 'PAID', 'NOT_APPLICABLE');

CREATE TABLE "RecruitmentCandidatePayment" (
    "candidateId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "invoiceStatus" "RecruitmentCandidatePaymentStatus" NOT NULL,
    "teamStatus" "RecruitmentCandidatePaymentStatus" NOT NULL,
    "invoiceAmount" DECIMAL(12,2),
    "teamAmount" DECIMAL(12,2),
    "revision" INTEGER NOT NULL,
    CONSTRAINT "RecruitmentCandidatePayment_pkey" PRIMARY KEY ("candidateId"),
    CONSTRAINT "RecruitmentCandidatePayment_candidateId_fkey" FOREIGN KEY ("candidateId")
      REFERENCES "RecruitmentCandidate"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RecruitmentCandidatePayment_teamStatus_check" CHECK ("teamStatus" <> 'INVOICING'),
    CONSTRAINT "RecruitmentCandidatePayment_amounts_check" CHECK ("invoiceAmount" >= 0 AND "teamAmount" >= 0)
);

CREATE TABLE "RecruitmentCandidatePaymentEvent" (
    "candidateId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "changedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RecruitmentCandidatePaymentEvent_pkey" PRIMARY KEY ("candidateId", "revision"),
    CONSTRAINT "RecruitmentCandidatePaymentEvent_candidateId_fkey" FOREIGN KEY ("candidateId")
      REFERENCES "RecruitmentCandidatePayment"("candidateId") ON DELETE CASCADE ON UPDATE CASCADE
);

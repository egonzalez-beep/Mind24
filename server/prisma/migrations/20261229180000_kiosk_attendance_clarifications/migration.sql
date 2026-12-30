CREATE TABLE "EmployeePortalAccount" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "kioskEmployeeId" TEXT,
    "fullName" VARCHAR(160) NOT NULL,
    "userNumber" VARCHAR(9) NOT NULL,
    "passwordHash" VARCHAR(72),
    "activationCodeHash" VARCHAR(72),
    "activationExpiresAt" TIMESTAMPTZ(6),
    "credentialVersion" INTEGER NOT NULL DEFAULT 1,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "EmployeePortalAccount_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EmployeePortalAccount_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "EmployeePortalAccount_kioskEmployeeId_fkey" FOREIGN KEY ("kioskEmployeeId") REFERENCES "KioskEmployee"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "EmployeePortalAccount_kioskEmployeeId_key" ON "EmployeePortalAccount"("kioskEmployeeId");
CREATE UNIQUE INDEX "EmployeePortalAccount_userNumber_key" ON "EmployeePortalAccount"("userNumber");
CREATE INDEX "EmployeePortalAccount_organizationId_idx" ON "EmployeePortalAccount"("organizationId");

CREATE TABLE "KioskAttendanceClarification" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "punchId" TEXT,
    "punchType" "KioskPunchType",
    "punchAt" TIMESTAMPTZ(6),
    "requestId" UUID NOT NULL,
    "message" VARCHAR(500) NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolution" VARCHAR(500),
    "resolvedAt" TIMESTAMPTZ(6),
    "resolvedById" TEXT,
    CONSTRAINT "KioskAttendanceClarification_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "KioskAttendanceClarification_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "KioskEmployee"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "KioskAttendanceClarification_employeeId_requestId_key" ON "KioskAttendanceClarification"("employeeId", "requestId");
CREATE INDEX "KioskAttendanceClarification_employeeId_date_idx" ON "KioskAttendanceClarification"("employeeId", "date");
CREATE INDEX "KioskClarification_employee_resolved_created_idx" ON "KioskAttendanceClarification"("employeeId", "resolvedAt", "createdAt");

export const KIOSK_EXPORT_LIMITS = Object.freeze({
  csvDays: 60,
  pdfDays: 60,
  photoDays: 30,
  photoCount: 250,
  photoBytes: 25 * 1024 * 1024,
  pdfPerOrganization: 1,
  pdfPerProcess: 1,
});

const activeByOrganization = new Map();
let activePdfs = 0;

export async function withKioskPdfSlot(organizationId, generate) {
  const active = activeByOrganization.get(organizationId) ?? 0;
  if (active >= KIOSK_EXPORT_LIMITS.pdfPerOrganization || activePdfs >= KIOSK_EXPORT_LIMITS.pdfPerProcess) {
    throw Object.assign(new Error('Ya se está generando otro reporte. Intenta nuevamente en unos momentos.'), { code: 'RATE_LIMIT' });
  }
  activePdfs++;
  activeByOrganization.set(organizationId, active + 1);
  try {
    return await generate();
  } finally {
    activePdfs--;
    const remaining = activeByOrganization.get(organizationId) - 1;
    if (remaining) activeByOrganization.set(organizationId, remaining);
    else activeByOrganization.delete(organizationId);
  }
}

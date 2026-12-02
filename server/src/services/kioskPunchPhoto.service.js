import { prisma } from '../db/client.js';

export const KIOSK_PUNCH_PHOTO_MAX_BYTES = 150 * 1024;
const PHOTO_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;

export function requiresKioskPunchPhoto(employee, type) {
  return employee.requiresPunchPhoto === true && (type === 'CHECK_IN' || type === 'CHECK_OUT');
}

function hasBoundedJpegFrame(jpeg) {
  let frame = false;
  for (let offset = 2; offset + 4 < jpeg.length;) {
    if (jpeg[offset] !== 0xff) return false;
    const marker = jpeg[offset + 1];
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    const length = jpeg.readUInt16BE(offset + 2);
    const next = offset + 2 + length;
    if (length < 2 || next > jpeg.length - 2) return false;
    if (marker === 0xda) return frame && next < jpeg.length - 2;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (frame || length < 8 || jpeg[offset + 4] !== 8) return false;
      const height = jpeg.readUInt16BE(offset + 5);
      const width = jpeg.readUInt16BE(offset + 7);
      if (!width || !height || width > 640 || height > 640) return false;
      frame = true;
    }
    offset = next;
  }
  return false;
}

export function kioskPunchPhotoData(input, recordedAt) {
  if (input.withoutPhoto === true && !input.photo) return { photoStatus: 'MISSING' };
  const jpeg = Buffer.from(input.photo ?? '', 'base64');
  if (jpeg.length < 5 || jpeg.length > KIOSK_PUNCH_PHOTO_MAX_BYTES ||
      jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg[2] !== 0xff ||
      jpeg.at(-2) !== 0xff || jpeg.at(-1) !== 0xd9 ||
      jpeg.toString('base64') !== input.photo || !hasBoundedJpegFrame(jpeg)) {
    throw Object.assign(new Error('Toma una foto válida o registra la checada sin foto para revisión.'), {
      code: 'VALIDATION_ERROR',
    });
  }
  return {
    photoStatus: 'CAPTURED',
    photo: { create: { jpeg, expiresAt: new Date(+recordedAt + PHOTO_RETENTION_MS) } },
  };
}

export async function getKioskPunchPhoto(organizationId, punchId, db = prisma, now = new Date()) {
  return db.kioskPunchPhoto.findFirst({
    where: { punchId, expiresAt: { gt: now }, punch: { employee: { clock: { organizationId } } } },
    select: { jpeg: true },
  });
}

export function pruneKioskPunchPhotos(db = prisma, now = new Date()) {
  return db.kioskPunchPhoto.deleteMany({ where: { expiresAt: { lte: now } } });
}

export function startKioskPunchPhotoCleanup() {
  const prune = () => pruneKioskPunchPhotos().catch(() => {
    console.error('[kiosk-photo] No se pudieron eliminar las fotos vencidas.');
  });
  void prune();
  setInterval(prune, 60 * 60 * 1_000).unref();
}

// Prepares a picked image for upload to /api/chat.
// Large photos and formats the server does not accept are re-encoded as a smaller
// JPEG, which keeps the request under the server size limit.

const MAX_DIMENSION = 1280;
const RESIZE_THRESHOLD_BYTES = 1_000_000;
const SERVER_ACCEPTED_TYPE = /^image\/(png|jpeg|webp|gif)$/;

const AVATAR_MAX_DIMENSION = 800;
const AVATAR_RESIZE_THRESHOLD_BYTES = 500_000;

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function fileToUploadDataUrl(file: File): Promise<string> {
  const needsReencode = file.size > RESIZE_THRESHOLD_BYTES || !SERVER_ACCEPTED_TYPE.test(file.type);
  if (!needsReencode) return readAsDataUrl(file);

  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d context");
    ctx.fillStyle = "#fff"; // JPEG has no transparency, so fill white instead of black
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return canvas.toDataURL("image/jpeg", 0.85);
  } catch {
    return readAsDataUrl(file); // the server rejects it if it is still unusable
  }
}

// Shrinks a profile picture before the signup form posts it. Server Actions reject bodies over
// the size limit with a generic error page, and phone photos are several MB. The avatar is
// shown at 256 px, so 800 px is plenty. Returns the original file if it cannot be decoded.
export async function downscaleProfilePicture(file: File): Promise<File> {
  if (file.size <= AVATAR_RESIZE_THRESHOLD_BYTES) return file;

  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, AVATAR_MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d context");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob) throw new Error("encode failed");
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}

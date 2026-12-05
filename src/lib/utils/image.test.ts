import { describe, it, expect, vi, afterEach } from "vitest";
import { fileToUploadDataUrl, downscaleProfilePicture } from "./image";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const fakeCanvas = () => {
  const ctx = { fillStyle: "", fillRect: vi.fn(), drawImage: vi.fn() };
  return { width: 0, height: 0, getContext: () => ctx, toDataURL: vi.fn(() => "data:image/jpeg;base64,RESIZED"), ctx };
};

describe("fileToUploadDataUrl", () => {
  it("passes small supported images through untouched (no re-encode)", async () => {
    const bitmap = vi.fn();
    vi.stubGlobal("createImageBitmap", bitmap);
    const url = await fileToUploadDataUrl(new File([new Uint8Array(10)], "a.png", { type: "image/png" }));
    expect(url.startsWith("data:image/png;base64,")).toBe(true);
    expect(bitmap).not.toHaveBeenCalled();
  });

  it("downscales large photos to max 1280px JPEG, keeping aspect ratio", async () => {
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 4000, height: 2000, close })));
    const canvas = fakeCanvas();
    const realCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) =>
      (tag === "canvas" ? canvas : realCreate(tag)) as HTMLElement,
    );

    const url = await fileToUploadDataUrl(new File([new Uint8Array(1_500_000)], "big.jpg", { type: "image/jpeg" }));

    expect(url).toBe("data:image/jpeg;base64,RESIZED");
    expect([canvas.width, canvas.height]).toEqual([1280, 640]);
    expect(canvas.toDataURL).toHaveBeenCalledWith("image/jpeg", 0.85);
    expect(close).toHaveBeenCalled();
  });

  it("falls back to the original bytes if decoding fails", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async () => { throw new Error("cannot decode"); }));
    const url = await fileToUploadDataUrl(new File([new Uint8Array(1_500_000)], "big.jpg", { type: "image/jpeg" }));
    expect(url.startsWith("data:image/jpeg;base64,")).toBe(true);
  });
});

describe("downscaleProfilePicture", () => {
  it("returns small pictures untouched", async () => {
    const bitmap = vi.fn();
    vi.stubGlobal("createImageBitmap", bitmap);
    const file = new File([new Uint8Array(100_000)], "me.png", { type: "image/png" });
    expect(await downscaleProfilePicture(file)).toBe(file);
    expect(bitmap).not.toHaveBeenCalled();
  });

  it("shrinks a large photo to a max 800px JPEG and renames it", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 4000, height: 3000, close: vi.fn() })));
    const canvas = { ...fakeCanvas(), toBlob: vi.fn((cb: (b: Blob | null) => void) => cb(new Blob(["x"], { type: "image/jpeg" }))) };
    const realCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) =>
      (tag === "canvas" ? canvas : realCreate(tag)) as HTMLElement,
    );

    const out = await downscaleProfilePicture(new File([new Uint8Array(3_000_000)], "IMG_1234.HEIC.png", { type: "image/png" }));

    expect([canvas.width, canvas.height]).toEqual([800, 600]);
    expect(out.type).toBe("image/jpeg");
    expect(out.name).toBe("IMG_1234.HEIC.jpg");
  });

  it("keeps the original file if the image cannot be decoded", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async () => { throw new Error("cannot decode"); }));
    const file = new File([new Uint8Array(3_000_000)], "big.jpg", { type: "image/jpeg" });
    expect(await downscaleProfilePicture(file)).toBe(file);
  });
});

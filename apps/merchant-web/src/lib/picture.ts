/**
 * Pictures the portal uploads (T-CATALOG-003, T-MERCHANT-008). The browser checks type and size
 * first; the API checks them again, with the real content and dimensions.
 */
export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type PictureType = (typeof PICTURE_TYPES)[number];

export const PICTURE_PURPOSES = {
  PRODUCT_IMAGE: { maxBytes: 5 * 1024 * 1024 },
  STORE_LOGO: { maxBytes: 2 * 1024 * 1024 },
  STORE_COVER: { maxBytes: 5 * 1024 * 1024 },
} as const;
export type PicturePurpose = keyof typeof PICTURE_PURPOSES;

export function isPictureType(type: string): type is PictureType {
  return (PICTURE_TYPES as readonly string[]).includes(type);
}

/** Why the chosen file cannot be uploaded, or null. */
export function pictureProblem(
  purpose: PicturePurpose,
  file: { type: string; size: number },
): 'type' | 'size' | null {
  if (!isPictureType(file.type)) return 'type';
  return file.size > PICTURE_PURPOSES[purpose].maxBytes ? 'size' : null;
}

/** PUT to the presigned URL, reporting progress (0 to 100). Resolves to whether it was stored. */
export function putPicture(
  url: string,
  contentType: string,
  file: Blob,
  onProgress?: (percent: number) => void,
): Promise<boolean> {
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    request.open('PUT', url);
    request.setRequestHeader('Content-Type', contentType);
    request.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    request.onload = () => resolve(request.status >= 200 && request.status < 300);
    request.onerror = () => resolve(false);
    request.onabort = () => resolve(false);
    request.send(file);
  });
}

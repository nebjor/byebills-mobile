import { ImageManipulator, SaveFormat } from "expo-image-manipulator";

import { uploadSize } from "./uploadSize.ts";

/**
 * Writes a smaller JPEG copy of the photo to the cache and returns its URI, or
 * null if that fails. The original is not touched: it is what gets stored with
 * the receipt, and what "Try again" starts from.
 */
export async function resizeForUpload(uri: string): Promise<string | null> {
  const shared: { release(): void }[] = [];
  const keep = <T extends { release(): void }>(object: T) => {
    shared.push(object);
    return object;
  };
  try {
    let image = keep(await keep(ImageManipulator.manipulate(uri)).renderAsync());
    const size = uploadSize(image.width, image.height);
    if (size.width < image.width || size.height < image.height) {
      image = keep(await keep(ImageManipulator.manipulate(image)).resize(size).renderAsync());
    }
    return (await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.7 })).uri;
  } catch {
    console.log("[scan] resizing failed, sending the original photo");
    return null;
  } finally {
    // Full-size bitmaps: free them now instead of waiting for the GC.
    for (const object of shared) object.release();
  }
}

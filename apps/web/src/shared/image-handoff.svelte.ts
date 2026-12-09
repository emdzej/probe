/**
 * Moving a firmware image between Flash and Tune: read it in Flash, edit it in Tune, flash it back.
 *
 * A module unmounts when you switch tabs, so the image waits here until the other side mounts and takes it. Each
 * slot holds one image; taking it empties the slot, so a hand-off happens once and a later visit starts clean.
 */

/** The Flash tools that can write an image. */
export type FlashTarget = "directmode" | "bootmode-ms4x" | "bootmode-tv";

export interface HandoffImage {
  bytes: Uint8Array;
  /** File name to show and to save under. */
  name: string;
  /** Where it came from, in words: "Direct DS2 read", "Tune". */
  origin: string;
}

export interface FlashHandoff extends HandoffImage {
  target: FlashTarget;
}

const slots = $state<{ toTune: HandoffImage | null; toFlash: FlashHandoff | null }>({
  toTune: null,
  toFlash: null,
});

/** The image waiting for Tune, if any (read-only; `takeForTune` empties it). */
export function pendingForTune(): HandoffImage | null {
  return slots.toTune;
}

/** The image waiting for Flash, if any. */
export function pendingForFlash(): FlashHandoff | null {
  return slots.toFlash;
}

/** Hand an image to Tune and switch to it. The bytes are copied: later changes on either side don't leak across. */
export function openInTune(image: HandoffImage): void {
  slots.toTune = { ...image, bytes: image.bytes.slice() };
  location.hash = "#/tune";
}

/** Hand an image to one of Flash's write steps and switch to Flash. */
export function openInFlash(image: HandoffImage, target: FlashTarget): void {
  slots.toFlash = { ...image, bytes: image.bytes.slice(), target };
  location.hash = "#/nfs";
}

/** Take the image waiting for Tune (empties the slot). */
export function takeForTune(): HandoffImage | null {
  const img = slots.toTune;
  slots.toTune = null;
  return img;
}

/** Take the image waiting for `target` (empties the slot); `null` if none, or it's meant for another tool. */
export function takeForFlash(target: FlashTarget): FlashHandoff | null {
  const img = slots.toFlash;
  if (!img || img.target !== target) return null;
  slots.toFlash = null;
  return img;
}

/** The image as a `File`, for the write steps' file slots. */
export function handoffFile(image: HandoffImage): File {
  return new File([image.bytes.slice()], image.name, { type: "application/octet-stream" });
}

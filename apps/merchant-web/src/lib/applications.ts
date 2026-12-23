/** Required documents the owner still has to upload: never sent, or refused. */
export function documentsStillNeeded<T extends { status: string }>(documents: readonly T[]): T[] {
  return documents.filter((d) => d.status === 'MISSING' || d.status === 'REJECTED');
}

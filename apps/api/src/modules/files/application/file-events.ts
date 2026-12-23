/**
 * A file became DELETED; the worker removes its bytes (ADR-0022). The payload is the file id only:
 * the handler reads the rest from the row.
 */
export const FILE_DELETED_EVENT = 'files.file_deleted';

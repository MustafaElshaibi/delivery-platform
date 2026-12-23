/** Public contract of the files module (AGENTS.md §2). */
export { FileQueries, type FileFacts, type PublicFileRef } from './application/file-queries.js';
export { FileRemovalRules, type FileRemovalRule } from './application/file-removal-rules.js';
export { FileTakedown } from './application/file-takedown.js';
export { FilesModule } from './files.module.js';
export { FileUploadRules, type FileUploadRule } from './application/file-upload-rules.js';

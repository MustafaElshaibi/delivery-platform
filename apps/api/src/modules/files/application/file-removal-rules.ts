import { Injectable } from '@nestjs/common';
import type { FilePurposeValue } from '../domain/file-rules.js';

/** May this account still remove the file, given what it is used for? */
export type FileRemovalRule = (fileId: string, userId: string) => Promise<boolean>;

/**
 * Uploading a file does not make it the uploader's for ever: once another module uses it (a
 * product picture), that module decides who may remove it. Modules register their rule here, so
 * files does not depend on them (the same direction as FileQueries).
 */
@Injectable()
export class FileRemovalRules {
  private readonly rules = new Map<FilePurposeValue, FileRemovalRule>();

  register(purpose: FilePurposeValue, rule: FileRemovalRule): void {
    this.rules.set(purpose, rule);
  }

  async allows(purpose: FilePurposeValue, fileId: string, userId: string): Promise<boolean> {
    const rule = this.rules.get(purpose);
    return rule ? rule(fileId, userId) : true;
  }
}

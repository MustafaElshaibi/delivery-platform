import { Injectable } from '@nestjs/common';
import type { Principal } from '../../identity/identity.public.js';
import type { FilePurposeValue } from '../domain/file-rules.js';

/** Throws when this account may not upload for this purpose now. */
export type FileUploadRule = (by: Principal) => Promise<void>;

/**
 * On top of the permission check: another module may refuse an upload for reasons only it knows
 * (the state of a merchant). Modules register their rule here, so files does not depend on them.
 */
@Injectable()
export class FileUploadRules {
  private readonly rules = new Map<FilePurposeValue, FileUploadRule>();

  register(purpose: FilePurposeValue, rule: FileUploadRule): void {
    this.rules.set(purpose, rule);
  }

  async assert(purpose: FilePurposeValue, by: Principal): Promise<void> {
    await this.rules.get(purpose)?.(by);
  }
}

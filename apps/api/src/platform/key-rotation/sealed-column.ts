import type { ConfiguredPurpose } from '../../common/security/key-rings.js';

/**
 * One column holding `secret-box` values. The module that owns the table declares it in its public
 * contract; the names are constants in code and become SQL identifiers.
 */
export interface SealedColumn {
  readonly table: string;
  readonly column: string;
  readonly purpose: ConfiguredPurpose;
  /** A guard trigger lets this column be re-encrypted only while `dp.key_rotation` is on. */
  readonly guarded?: true;
}

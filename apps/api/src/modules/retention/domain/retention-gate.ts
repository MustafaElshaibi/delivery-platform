/**
 * Whether this deployment may delete (D-023): irreversible purges stay off in production until
 * the policy has had its legal review and an operator says so. Dry runs are always allowed.
 */
export function purgeAllowed(nodeEnv: string, productionApproved: boolean): boolean {
  return nodeEnv !== 'production' || productionApproved;
}

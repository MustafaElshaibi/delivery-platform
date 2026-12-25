/**
 * Where saved SMTP settings may send the server (ASVS 1.3.6). The host and port are typed by an
 * administrator, so without a list they could point the API at any service it can reach. The list
 * is the operator's (SMTP_ALLOWED_HOSTS), not the console's.
 */
export interface SmtpDestinationRules {
  /** Lower-case host names. */
  hosts: readonly string[];
  ports: readonly number[];
  /** Production and staging. There an empty list allows nothing. */
  deployed: boolean;
}

export type SmtpDestinationProblem = 'HOST' | 'PORT';

export function smtpDestinationProblem(
  host: string,
  port: number,
  rules: SmtpDestinationRules,
): SmtpDestinationProblem | null {
  // A development or test machine with no list uses whatever mail catcher it has.
  if (!rules.deployed && rules.hosts.length === 0) return null;
  if (!rules.hosts.includes(host.trim().toLowerCase())) return 'HOST';
  return rules.ports.includes(port) ? null : 'PORT';
}

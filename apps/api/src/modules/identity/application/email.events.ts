/** Identity events that end in a message (T-NOTIFY-004). Payloads carry no address in clear. */
export const STAFF_INVITED_EVENT = 'identity.staff_invited';
export const ACCOUNT_NOTICE_EVENT = 'identity.account_notice';
export const ACCOUNT_SMS_NOTICE_EVENT = 'identity.account_sms_notice';
/** The in-app record of a change to how an account signs in (the notifications module). */
export const ACCOUNT_SECURITY_EVENT = 'identity.account_security_changed';
export type AccountSecurityType =
  | 'ACCOUNT_CONTACT_CHANGED'
  | 'ACCOUNT_MFA_RESET'
  | 'ACCOUNT_MFA_ENABLED'
  | 'ACCOUNT_MFA_DISABLED'
  | 'ACCOUNT_RECOVERY_CODES_REPLACED';

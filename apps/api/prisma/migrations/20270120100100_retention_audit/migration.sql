-- T-OPS-006 (D-023, ADR-0029): the one narrow way audit rows are purged.
--
-- The runtime role keeps only SELECT and INSERT on audit_logs; the append-only triggers are
-- unchanged. purge_audit_logs(cutoff) deleted every row older than the cutoff, ignoring legal
-- holds and financial records, and the runtime role could call it: it is replaced.
DROP FUNCTION "purge_audit_logs"(timestamptz);

-- Only the actions listed in the three statements below (this migration's two functions and the
-- partial index) are ever purged: sign-in and account security events, and views of a profile.
-- Everything else, every money, order, delivery, merchant, configuration and case record and
-- any action added later, is kept.

-- Is this audit row kept although its period has passed: a legal hold, or an open case about
-- one of the accounts it is about?
CREATE FUNCTION "audit_log_retention_held"(p_actor uuid, p_resource_type text, p_resource_id text)
    RETURNS boolean LANGUAGE sql STABLE AS $$
    WITH subjects AS (
        SELECT p_actor AS id WHERE p_actor IS NOT NULL
        UNION
        SELECT CASE WHEN p_resource_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
                    THEN p_resource_id::uuid END
         WHERE p_resource_type = 'user'
        UNION
        SELECT s.user_id FROM user_sessions s
         WHERE p_resource_type = 'user_session'
           AND s.id = CASE WHEN p_resource_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
                           THEN p_resource_id::uuid END
    )
    SELECT
        -- Platform, country and market holds (an audit row belongs to no country or market).
        retention_hold_active_unplaced('audit_logs', NULL)
        OR EXISTS (
            SELECT 1 FROM subjects s
             WHERE retention_hold_active('audit_logs', NULL, NULL, s.id)
                OR EXISTS (SELECT 1 FROM support_tickets t
                            WHERE t.requester_id = s.id AND t.status <> 'CLOSED')
                OR EXISTS (SELECT 1 FROM delivery_incidents i
                             JOIN deliveries d ON d.id = i.delivery_id
                             JOIN orders o ON o.id = d.order_id
                            WHERE i.status = 'OPEN' AND (d.courier_id = s.id OR o.customer_id = s.id))
                OR EXISTS (SELECT 1 FROM cash_discrepancies c
                             LEFT JOIN payments p ON p.id = c.payment_id
                             LEFT JOIN orders o ON o.id = p.order_id
                            WHERE c.status <> 'RESOLVED'
                              AND (c.courier_id = s.id OR o.customer_id = s.id))
                OR EXISTS (SELECT 1 FROM payment_reconciliation_cases c
                             JOIN payments p ON p.id = c.payment_id
                             JOIN orders o ON o.id = p.order_id
                            WHERE c.status <> 'RESOLVED' AND o.customer_id = s.id)
                OR EXISTS (SELECT 1 FROM refund_requests r
                             JOIN orders o ON o.id = r.order_id
                            WHERE r.status = 'PROPOSED' AND o.customer_id = s.id)
                OR EXISTS (SELECT 1 FROM settlement_payout_cases c
                             JOIN settlement_payouts p ON p.id = c.payout_id
                            WHERE c.status <> 'RESOLVED'
                              AND (p.party_id = s.id
                                   OR EXISTS (SELECT 1 FROM merchant_members m
                                               WHERE m.merchant_id = p.party_id
                                                 AND m.user_id = s.id)))
        )
$$;

-- Dry runs: what a purge would remove and what is kept by a hold or an open case.
CREATE FUNCTION "count_audit_log_purge"(p_cutoff timestamptz, OUT eligible bigint, OUT held bigint)
    LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
    SELECT count(*) FILTER (WHERE NOT h.held), count(*) FILTER (WHERE h.held)
      FROM audit_logs a
     CROSS JOIN LATERAL (
           SELECT audit_log_retention_held(a.actor_id, a.resource_type, a.resource_id) AS held) h
     WHERE a.occurred_at < p_cutoff
       AND a.action IN (
           'auth.login_succeeded', 'auth.login_failed', 'auth.account_locked', 'auth.mfa_enabled',
           'auth.mfa_verified', 'auth.mfa_recovery_code_used', 'auth.mfa_failed',
           'auth.password_changed', 'auth.password_reset', 'auth.sessions_revoked',
           'auth.refresh_token_reuse_detected', 'identity.verify_phone_confirmed',
           'identity.verify_email_confirmed', 'identity.password_reset_confirmed',
           'identity.change_phone_confirmed', 'identity.change_email_confirmed', 'user.registered',
           'admin.user_viewed', 'customer.profile_viewed', 'courier.profile_viewed')
$$;

-- One bounded batch. Every rule that protects a row is inside this function, so whoever calls it
-- can remove no more than the retention job may. The trigger flag alone is useless to the runtime
-- role, which has no DELETE privilege.
CREATE FUNCTION "purge_audit_log_batch"(p_cutoff timestamptz, p_limit integer) RETURNS bigint
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public, pg_temp
AS $$
DECLARE
    deleted bigint;
BEGIN
    -- Safety floor only; the period itself is the retention.audit_logs policy (D-023).
    IF p_cutoff IS NULL OR p_cutoff > now() - interval '365 days' THEN
        RAISE EXCEPTION 'audit log retention floor is 365 days (cutoff %)', p_cutoff
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 10000 THEN
        RAISE EXCEPTION 'audit purge batches are 1 to 10000 rows' USING ERRCODE = 'check_violation';
    END IF;
    -- Shared with other batches; placing or releasing a hold takes it exclusively.
    PERFORM pg_advisory_xact_lock_shared(hashtext('dp-retention-holds'));
    PERFORM set_config('app.audit_purge_in_progress', 'on', true);
    WITH doomed AS (
        SELECT a.id FROM audit_logs a
         WHERE a.occurred_at < p_cutoff
           AND a.action IN (
               'auth.login_succeeded', 'auth.login_failed', 'auth.account_locked',
               'auth.mfa_enabled', 'auth.mfa_verified', 'auth.mfa_recovery_code_used',
               'auth.mfa_failed', 'auth.password_changed', 'auth.password_reset',
               'auth.sessions_revoked', 'auth.refresh_token_reuse_detected',
               'identity.verify_phone_confirmed', 'identity.verify_email_confirmed',
               'identity.password_reset_confirmed', 'identity.change_phone_confirmed',
               'identity.change_email_confirmed', 'user.registered', 'admin.user_viewed',
               'customer.profile_viewed', 'courier.profile_viewed')
           AND NOT audit_log_retention_held(a.actor_id, a.resource_type, a.resource_id)
         ORDER BY a.occurred_at
         LIMIT p_limit
           FOR UPDATE SKIP LOCKED)
    DELETE FROM audit_logs WHERE id IN (SELECT id FROM doomed);
    GET DIAGNOSTICS deleted = ROW_COUNT;
    PERFORM set_config('app.audit_purge_in_progress', 'off', true);
    RETURN deleted;
END;
$$;

REVOKE ALL ON FUNCTION "purge_audit_log_batch"(timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "purge_audit_log_batch"(timestamptz, integer) TO app_runtime;

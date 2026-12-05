-- T-AUTH-018: existing sessions stay NULL, so they confirm again before a sensitive action.
ALTER TABLE "user_sessions" ADD COLUMN "recent_auth_at" TIMESTAMPTZ(3);

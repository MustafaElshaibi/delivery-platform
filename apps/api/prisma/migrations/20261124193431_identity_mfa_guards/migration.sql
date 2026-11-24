-- AlterTable
ALTER TABLE "user_sessions" ADD COLUMN     "mfa_failed_attempts" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "mfa_last_used_step" BIGINT;

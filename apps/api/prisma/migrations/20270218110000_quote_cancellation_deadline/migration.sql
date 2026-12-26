-- T-ORDER-011: the quote shows until when cancelling will be free, so it keeps that time; a
-- quote with a window always has it.
ALTER TABLE "price_quotes"
    ADD COLUMN "window_cancellation_deadline" TIMESTAMPTZ(3),
    ADD CONSTRAINT "price_quotes_window_deadline_check"
        CHECK (("window_start" IS NULL) = ("window_cancellation_deadline" IS NULL));

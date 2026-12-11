-- Versioned notification templates (T-NOTIFY-002, ADR-0037).
-- The keys, channels and variables are code (the registry); these tables hold only the text an
-- administrator wrote for one (key, channel, locale, scope). Versions are append-only.

CREATE TABLE "notification_templates" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "key" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "country" CHAR(2),
    "market_id" UUID,
    "created_by" UUID, -- soft reference to users, like audit rows
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "notification_templates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "notification_templates_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_.]{2,63}$'),
    CONSTRAINT "notification_templates_channel_check" CHECK ("channel" IN ('IN_APP', 'PUSH', 'EMAIL', 'SMS', 'WHATSAPP')),
    CONSTRAINT "notification_templates_locale_check" CHECK ("locale" IN ('ar', 'en')),
    CONSTRAINT "notification_templates_scope_check" CHECK (
        ("scope" = 'GLOBAL' AND "country" IS NULL AND "market_id" IS NULL)
        OR ("scope" = 'COUNTRY' AND "country" ~ '^[A-Z]{2}$' AND "market_id" IS NULL)
        OR ("scope" = 'MARKET' AND "market_id" IS NOT NULL AND "country" IS NULL)
    ),
    CONSTRAINT "notification_templates_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE);
-- One template per key, channel, locale and scope (NULL scope ids count as equal).
CREATE UNIQUE INDEX "notification_templates_identity_key" ON "notification_templates" (
    "key", "channel", "locale", "scope", COALESCE("country", ''), COALESCE("market_id"::text, '')
);
CREATE INDEX "notification_templates_lookup_idx" ON "notification_templates"("key", "channel", "locale");

CREATE TABLE "notification_template_versions" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "template_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "title" TEXT,
    "body" TEXT NOT NULL,
    "source_version" INTEGER,
    "whatsapp_approval" TEXT NOT NULL DEFAULT 'NOT_SUBMITTED',
    "whatsapp_template_name" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_by" UUID,
    "published_at" TIMESTAMPTZ(3),
    "archived_at" TIMESTAMPTZ(3),
    CONSTRAINT "notification_template_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ntv_version_check" CHECK ("version" >= 1),
    CONSTRAINT "ntv_status_check" CHECK ("status" IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
    CONSTRAINT "ntv_body_check" CHECK (char_length("body") BETWEEN 1 AND 5000),
    CONSTRAINT "ntv_title_check" CHECK ("title" IS NULL OR char_length("title") BETWEEN 1 AND 150),
    CONSTRAINT "ntv_whatsapp_check" CHECK ("whatsapp_approval" IN ('NOT_SUBMITTED', 'PENDING', 'APPROVED', 'REJECTED')),
    CONSTRAINT "ntv_whatsapp_name_check" CHECK ("whatsapp_template_name" IS NULL OR "whatsapp_template_name" ~ '^[a-z0-9_]{1,512}$'),
    CONSTRAINT "ntv_lifecycle_check" CHECK (
        ("status" = 'DRAFT' AND "published_at" IS NULL AND "archived_at" IS NULL)
        OR ("status" = 'PUBLISHED' AND "published_at" IS NOT NULL AND "archived_at" IS NULL)
        OR ("status" = 'ARCHIVED' AND "archived_at" IS NOT NULL)
    ),
    CONSTRAINT "ntv_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "notification_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE);
CREATE UNIQUE INDEX "ntv_template_version_key" ON "notification_template_versions"("template_id", "version");
-- At most one published version per template, whatever the application does.
CREATE UNIQUE INDEX "ntv_one_published_key" ON "notification_template_versions"("template_id") WHERE "status" = 'PUBLISHED';
-- At most one draft per template: editing continues the draft.
CREATE UNIQUE INDEX "ntv_one_draft_key" ON "notification_template_versions"("template_id") WHERE "status" = 'DRAFT';

-- Published and archived content never changes. A draft may be edited, published or discarded
-- (archived); a published version can only be archived; the WhatsApp approval, which is decided
-- outside the platform, may change at any time.
CREATE FUNCTION "ntv_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'template versions are append-only' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
        OR NEW."template_id" IS DISTINCT FROM OLD."template_id"
        OR NEW."version" IS DISTINCT FROM OLD."version"
        OR NEW."source_version" IS DISTINCT FROM OLD."source_version"
        OR NEW."created_by" IS DISTINCT FROM OLD."created_by"
        OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
        RAISE EXCEPTION 'template version identity is immutable' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" = 'DRAFT' THEN
        IF NEW."status" <> 'DRAFT'
            AND (NEW."title" IS DISTINCT FROM OLD."title" OR NEW."body" IS DISTINCT FROM OLD."body") THEN
            RAISE EXCEPTION 'content cannot change while publishing' USING ERRCODE = 'check_violation';
        END IF;
    ELSE
        IF NEW."title" IS DISTINCT FROM OLD."title"
            OR NEW."body" IS DISTINCT FROM OLD."body"
            OR NEW."published_by" IS DISTINCT FROM OLD."published_by"
            OR NEW."published_at" IS DISTINCT FROM OLD."published_at" THEN
            RAISE EXCEPTION 'published and archived template content is immutable' USING ERRCODE = 'check_violation';
        END IF;
        IF OLD."status" = 'PUBLISHED' AND NEW."status" NOT IN ('PUBLISHED', 'ARCHIVED') THEN
            RAISE EXCEPTION 'a published version can only be archived' USING ERRCODE = 'check_violation';
        END IF;
        IF OLD."status" = 'ARCHIVED' AND (NEW."status" <> 'ARCHIVED' OR NEW."archived_at" IS DISTINCT FROM OLD."archived_at") THEN
            RAISE EXCEPTION 'an archived version stays archived' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "ntv_guard" BEFORE UPDATE OR DELETE ON "notification_template_versions"
    FOR EACH ROW EXECUTE FUNCTION "ntv_guard"();

-- Templates themselves are identities: never changed, never deleted.
CREATE FUNCTION "nt_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'notification templates are never changed or deleted' USING ERRCODE = 'check_violation';
END;
$$;
CREATE TRIGGER "nt_guard" BEFORE UPDATE OR DELETE ON "notification_templates"
    FOR EACH ROW EXECUTE FUNCTION "nt_guard"();
REVOKE TRUNCATE ON "notification_templates", "notification_template_versions" FROM app_runtime;

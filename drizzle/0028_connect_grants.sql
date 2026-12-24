CREATE TABLE "connect_grants" (
	"id" serial PRIMARY KEY NOT NULL,
	"contract" text NOT NULL,
	"allowance_id" text NOT NULL,
	"owner" text NOT NULL,
	"key_hash" text NOT NULL,
	"app" text NOT NULL,
	"client_hash" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"challenge" text NOT NULL,
	"code_hash" text NOT NULL,
	"code_expires_at" timestamp with time zone NOT NULL,
	"connected_at" timestamp with time zone,
	"access_hash" text,
	"access_expires_at" timestamp with time zone,
	"old_access_hash" text,
	"old_access_expires_at" timestamp with time zone,
	"refresh_hash" text,
	"old_refresh_hash" text,
	"refreshed_at" timestamp with time zone,
	"ends_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "connect_grants_code_idx" ON "connect_grants" USING btree ("code_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "connect_grants_access_idx" ON "connect_grants" USING btree ("access_hash");--> statement-breakpoint
CREATE INDEX "connect_grants_old_access_idx" ON "connect_grants" USING btree ("old_access_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "connect_grants_refresh_idx" ON "connect_grants" USING btree ("refresh_hash");--> statement-breakpoint
CREATE INDEX "connect_grants_old_refresh_idx" ON "connect_grants" USING btree ("old_refresh_hash");--> statement-breakpoint
CREATE INDEX "connect_grants_owner_idx" ON "connect_grants" USING btree ("owner");
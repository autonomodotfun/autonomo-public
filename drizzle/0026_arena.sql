CREATE TABLE "arena_entries" (
	"wallet" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"settings" jsonb,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"balance_at_entry" numeric NOT NULL,
	"lowest_balance" numeric NOT NULL,
	"last_read_at" timestamp with time zone,
	"out_at" timestamp with time zone,
	"credits" integer DEFAULT 0 NOT NULL,
	"trades_made" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "arena_packs" (
	"tx" text PRIMARY KEY NOT NULL,
	"wallet" text NOT NULL,
	"trades" integer NOT NULL,
	"rail" text,
	"asset" text,
	"amount" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "arena_readings" (
	"id" serial PRIMARY KEY NOT NULL,
	"wallet" text NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"balance" numeric,
	"value_usd" double precision,
	"positions_usd" double precision,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "arena_entries_entered_at_idx" ON "arena_entries" USING btree ("entered_at");--> statement-breakpoint
CREATE INDEX "arena_packs_wallet_idx" ON "arena_packs" USING btree ("wallet");--> statement-breakpoint
CREATE UNIQUE INDEX "arena_readings_wallet_hour_idx" ON "arena_readings" USING btree ("wallet","hour");--> statement-breakpoint
CREATE INDEX "arena_readings_hour_idx" ON "arena_readings" USING btree ("hour");
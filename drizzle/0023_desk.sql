CREATE TABLE "desk_decisions" (
	"id" serial PRIMARY KEY NOT NULL,
	"desk" text NOT NULL,
	"token" text NOT NULL,
	"symbol" text,
	"action" text NOT NULL,
	"size_usd" double precision,
	"score" double precision,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"signals" jsonb,
	"limits" jsonb,
	"fill" jsonb,
	"receipts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "desk_positions" (
	"id" serial PRIMARY KEY NOT NULL,
	"desk" text NOT NULL,
	"token" text NOT NULL,
	"symbol" text,
	"amount_raw" text NOT NULL,
	"decimals" integer NOT NULL,
	"tokens" double precision NOT NULL,
	"cost_usd" double precision NOT NULL,
	"entry_price_usd" double precision NOT NULL,
	"entry" jsonb NOT NULL,
	"last_report_at" timestamp with time zone NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"proceeds_usd" double precision,
	"exit_reason" text
);
--> statement-breakpoint
CREATE TABLE "desk_reports" (
	"id" serial PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"report" jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "desk_state" (
	"name" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "desk_tokens" (
	"token" text PRIMARY KEY NOT NULL,
	"pool_id" text NOT NULL,
	"graduated_block" bigint NOT NULL,
	"symbol" text,
	"price_usd" double precision,
	"liquidity_usd" double precision,
	"exit_usd" double precision,
	"volume_24h_usd" double precision,
	"change_1h" double precision,
	"change_24h" double precision,
	"pair_created_at" timestamp with time zone,
	"market_at" timestamp with time zone,
	"eligible_since" timestamp with time zone,
	"blocked" text,
	"reported_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "desk_decisions_desk_at_idx" ON "desk_decisions" USING btree ("desk","at");--> statement-breakpoint
CREATE INDEX "desk_positions_desk_closed_idx" ON "desk_positions" USING btree ("desk","closed_at");--> statement-breakpoint
CREATE INDEX "desk_reports_token_at_idx" ON "desk_reports" USING btree ("token","at");--> statement-breakpoint
CREATE INDEX "desk_tokens_market_at_idx" ON "desk_tokens" USING btree ("market_at");--> statement-breakpoint
CREATE INDEX "desk_tokens_liquidity_idx" ON "desk_tokens" USING btree ("liquidity_usd");
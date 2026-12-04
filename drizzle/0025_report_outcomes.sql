CREATE TABLE "report_outcomes" (
	"id" serial PRIMARY KEY NOT NULL,
	"chain" text NOT NULL,
	"token" text NOT NULL,
	"day" date NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"symbol" text,
	"light" text NOT NULL,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"price_usd" double precision NOT NULL,
	"pool" text,
	"exit_usd" double precision,
	"round_trip_pct" double precision,
	"house" boolean DEFAULT false NOT NULL,
	"read_6h_at" timestamp with time zone,
	"price_6h" double precision,
	"exit_6h" double precision,
	"read_24h_at" timestamp with time zone,
	"price_24h" double precision,
	"exit_24h" double precision,
	"read_72h_at" timestamp with time zone,
	"price_72h" double precision,
	"exit_72h" double precision
);
--> statement-breakpoint
CREATE UNIQUE INDEX "report_outcomes_token_day_idx" ON "report_outcomes" USING btree ("chain","token","day");--> statement-breakpoint
CREATE INDEX "report_outcomes_at_idx" ON "report_outcomes" USING btree ("at");
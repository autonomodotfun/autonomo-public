CREATE TABLE "pass_spends" (
	"nullifier" text PRIMARY KEY NOT NULL,
	"hold" text,
	"held_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "pass_usage" (
	"day" date NOT NULL,
	"api" text NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"credits" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "pass_usage_day_api_pk" PRIMARY KEY("day","api")
);
--> statement-breakpoint
CREATE INDEX "pass_spends_hold_idx" ON "pass_spends" USING btree ("hold");
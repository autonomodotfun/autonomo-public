CREATE TABLE "agent_links" (
	"id" serial PRIMARY KEY NOT NULL,
	"holder" text NOT NULL,
	"agent" text NOT NULL,
	"linked_at" timestamp with time zone NOT NULL,
	"unlinked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quota_calls" (
	"id" serial PRIMARY KEY NOT NULL,
	"gateway_id" integer NOT NULL,
	"holder" text NOT NULL,
	"caller" text NOT NULL,
	"day" date NOT NULL,
	"price_atomic" bigint NOT NULL,
	"weight" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quota_settlements" (
	"id" serial PRIMARY KEY NOT NULL,
	"day" date NOT NULL,
	"gateway_id" integer NOT NULL,
	"calls" integer NOT NULL,
	"amount_atomic" bigint NOT NULL,
	"pay_to" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"tx" text,
	"raw_tx" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "quota_calls" ADD CONSTRAINT "quota_calls_gateway_id_gateways_id_fk" FOREIGN KEY ("gateway_id") REFERENCES "public"."gateways"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quota_settlements" ADD CONSTRAINT "quota_settlements_gateway_id_gateways_id_fk" FOREIGN KEY ("gateway_id") REFERENCES "public"."gateways"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_links_holder_agent_idx" ON "agent_links" USING btree ("holder","agent");--> statement-breakpoint
CREATE INDEX "agent_links_agent_idx" ON "agent_links" USING btree ("agent");--> statement-breakpoint
CREATE INDEX "quota_calls_day_holder_idx" ON "quota_calls" USING btree ("day","holder");--> statement-breakpoint
CREATE INDEX "quota_calls_day_gateway_idx" ON "quota_calls" USING btree ("day","gateway_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quota_settlements_day_gateway_idx" ON "quota_settlements" USING btree ("day","gateway_id");--> statement-breakpoint
CREATE INDEX "quota_settlements_status_idx" ON "quota_settlements" USING btree ("status");
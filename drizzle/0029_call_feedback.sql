CREATE TABLE "call_feedback" (
	"code" text PRIMARY KEY NOT NULL,
	"gateway_id" integer NOT NULL,
	"payer" text NOT NULL,
	"tx" text NOT NULL,
	"key_id" text,
	"ok" boolean,
	"why" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "call_feedback" ADD CONSTRAINT "call_feedback_gateway_id_gateways_id_fk" FOREIGN KEY ("gateway_id") REFERENCES "public"."gateways"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "call_feedback_tx_idx" ON "call_feedback" USING btree ("tx");--> statement-breakpoint
CREATE INDEX "call_feedback_gateway_rated_idx" ON "call_feedback" USING btree ("gateway_id","rated_at");--> statement-breakpoint
CREATE INDEX "call_feedback_key_idx" ON "call_feedback" USING btree ("key_id","created_at");
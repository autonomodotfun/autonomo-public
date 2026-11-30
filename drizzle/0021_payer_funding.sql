CREATE TABLE "payer_funding" (
	"payer" text NOT NULL,
	"chain" text NOT NULL,
	"funders" text[] NOT NULL,
	"gas_checked" boolean DEFAULT false NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payer_funding_payer_chain_pk" PRIMARY KEY("payer","chain")
);

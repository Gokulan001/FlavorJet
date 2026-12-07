CREATE TABLE "flavorjet"."access_gate_code" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"code" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "access_gate_code_single_row" CHECK ("flavorjet"."access_gate_code"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE "flavorjet"."access_gate_code" ENABLE ROW LEVEL SECURITY;
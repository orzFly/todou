ALTER TABLE "attachments" ADD COLUMN "width" integer;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "height" integer;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "measured" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "attachments_unmeasured_idx" ON "attachments" USING btree ("id") WHERE NOT "attachments"."measured";--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_dimensions_paired" CHECK (("attachments"."width" IS NULL) = ("attachments"."height" IS NULL));
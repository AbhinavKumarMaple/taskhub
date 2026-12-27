CREATE TABLE "agent_presence" (
	"space_id" text PRIMARY KEY NOT NULL,
	"actor" text NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"listening_until" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "canvas_request_replies" (
	"id" serial PRIMARY KEY NOT NULL,
	"request_id" integer NOT NULL,
	"author_kind" text NOT NULL,
	"author" text NOT NULL,
	"body" text NOT NULL,
	"tasks" text[] DEFAULT '{}'::text[] NOT NULL,
	"elements" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "canvas_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"ref" text NOT NULL,
	"public_id" text NOT NULL,
	"canvas_id" integer NOT NULL,
	"space_id" text NOT NULL,
	"author_kind" text NOT NULL,
	"guest_name" text DEFAULT '' NOT NULL,
	"share_id" text,
	"guest_key_hash" text,
	"direct" boolean DEFAULT false NOT NULL,
	"body" text NOT NULL,
	"edited" boolean DEFAULT false NOT NULL,
	"selection" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"snapshot_asset_id" integer,
	"status" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"claimed_by" text,
	"claimed_at" timestamp with time zone,
	"lease_expires_at" timestamp with time zone,
	"resolution" text DEFAULT '' NOT NULL,
	"changed_elements" text[] DEFAULT '{}'::text[] NOT NULL,
	"changed_tasks" text[] DEFAULT '{}'::text[] NOT NULL,
	"attention" boolean DEFAULT false NOT NULL,
	"hook_offered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"closed_by" text,
	CONSTRAINT "canvas_requests_ref_unique" UNIQUE("ref"),
	CONSTRAINT "canvas_requests_public_id_unique" UNIQUE("public_id")
);
--> statement-breakpoint
ALTER TABLE "canvas_shares" ADD COLUMN "direct_requests" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "canvas_shares" ADD COLUMN "request_day_start" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "canvas_shares" ADD COLUMN "request_day_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_presence" ADD CONSTRAINT "agent_presence_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_request_replies" ADD CONSTRAINT "canvas_request_replies_request_id_canvas_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."canvas_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_requests" ADD CONSTRAINT "canvas_requests_canvas_id_canvases_id_fk" FOREIGN KEY ("canvas_id") REFERENCES "public"."canvases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_requests" ADD CONSTRAINT "canvas_requests_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_requests" ADD CONSTRAINT "canvas_requests_share_id_canvas_shares_id_fk" FOREIGN KEY ("share_id") REFERENCES "public"."canvas_shares"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_requests" ADD CONSTRAINT "canvas_requests_snapshot_asset_id_canvas_assets_id_fk" FOREIGN KEY ("snapshot_asset_id") REFERENCES "public"."canvas_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "canvas_request_replies_request_idx" ON "canvas_request_replies" USING btree ("request_id","id");--> statement-breakpoint
CREATE INDEX "canvas_requests_space_status_idx" ON "canvas_requests" USING btree ("space_id","status");--> statement-breakpoint
CREATE INDEX "canvas_requests_canvas_idx" ON "canvas_requests" USING btree ("canvas_id","id");--> statement-breakpoint
CREATE INDEX "canvas_requests_share_idx" ON "canvas_requests" USING btree ("share_id");--> statement-breakpoint
CREATE UNIQUE INDEX "canvas_requests_idempotency_idx" ON "canvas_requests" USING btree ("canvas_id","idempotency_key");
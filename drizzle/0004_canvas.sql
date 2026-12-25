CREATE TABLE "canvas_assets" (
	"id" serial PRIMARY KEY NOT NULL,
	"space_id" text NOT NULL,
	"sha256" text NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"width" integer,
	"height" integer,
	"filename" text NOT NULL,
	"data" "bytea" NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"touched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"share_id" text
);
--> statement-breakpoint
CREATE TABLE "canvas_elements" (
	"canvas_id" integer NOT NULL,
	"id" text NOT NULL,
	"kind" text NOT NULL,
	"frame" text,
	"x" integer DEFAULT 0 NOT NULL,
	"y" integer DEFAULT 0 NOT NULL,
	"w" integer DEFAULT 0 NOT NULL,
	"h" integer DEFAULT 0 NOT NULL,
	"z" double precision DEFAULT 0 NOT NULL,
	"locked" boolean DEFAULT false NOT NULL,
	"props" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"seq" bigint NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "canvas_elements_canvas_id_id_pk" PRIMARY KEY("canvas_id","id")
);
--> statement-breakpoint
CREATE TABLE "canvas_shares" (
	"id" text PRIMARY KEY NOT NULL,
	"canvas_id" integer NOT NULL,
	"mode" text NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"frozen" boolean DEFAULT false NOT NULL,
	"version_id" integer,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"last_write_at" timestamp with time zone,
	"write_window_start" timestamp with time zone,
	"write_count" integer DEFAULT 0 NOT NULL,
	"write_day_start" timestamp with time zone,
	"write_day_count" integer DEFAULT 0 NOT NULL,
	"upload_window_start" timestamp with time zone,
	"upload_count" integer DEFAULT 0 NOT NULL,
	"upload_bytes" bigint DEFAULT 0 NOT NULL,
	"read_window_start" timestamp with time zone,
	"read_bytes" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "canvas_versions" (
	"id" serial PRIMARY KEY NOT NULL,
	"canvas_id" integer NOT NULL,
	"seq" bigint NOT NULL,
	"label" text,
	"reason" text DEFAULT 'manual' NOT NULL,
	"actor" text NOT NULL,
	"element_count" integer NOT NULL,
	"bytes" integer NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "canvases" (
	"id" serial PRIMARY KEY NOT NULL,
	"ref" text NOT NULL,
	"space_id" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"seq" bigint DEFAULT 0 NOT NULL,
	"purged_seq" bigint DEFAULT 0 NOT NULL,
	"created_by" text NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "canvases_ref_unique" UNIQUE("ref")
);
--> statement-breakpoint
ALTER TABLE "canvas_assets" ADD CONSTRAINT "canvas_assets_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_assets" ADD CONSTRAINT "canvas_assets_share_id_canvas_shares_id_fk" FOREIGN KEY ("share_id") REFERENCES "public"."canvas_shares"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_elements" ADD CONSTRAINT "canvas_elements_canvas_id_canvases_id_fk" FOREIGN KEY ("canvas_id") REFERENCES "public"."canvases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_shares" ADD CONSTRAINT "canvas_shares_canvas_id_canvases_id_fk" FOREIGN KEY ("canvas_id") REFERENCES "public"."canvases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_shares" ADD CONSTRAINT "canvas_shares_version_id_canvas_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."canvas_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvas_versions" ADD CONSTRAINT "canvas_versions_canvas_id_canvases_id_fk" FOREIGN KEY ("canvas_id") REFERENCES "public"."canvases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canvases" ADD CONSTRAINT "canvases_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "canvas_assets_space_sha_idx" ON "canvas_assets" USING btree ("space_id","sha256");--> statement-breakpoint
CREATE INDEX "canvas_elements_seq_idx" ON "canvas_elements" USING btree ("canvas_id","seq");--> statement-breakpoint
CREATE INDEX "canvas_elements_task_idx" ON "canvas_elements" USING btree (("props"->>'task')) WHERE "canvas_elements"."deleted_at" is null and ("canvas_elements"."props"->>'task') is not null;--> statement-breakpoint
CREATE INDEX "canvas_shares_canvas_idx" ON "canvas_shares" USING btree ("canvas_id");--> statement-breakpoint
CREATE INDEX "canvas_versions_canvas_idx" ON "canvas_versions" USING btree ("canvas_id","id");--> statement-breakpoint
CREATE INDEX "canvases_space_idx" ON "canvases" USING btree ("space_id");
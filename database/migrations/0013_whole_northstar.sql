CREATE TABLE "edition_judging_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"edition_id" uuid NOT NULL,
	"open" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_user_id" uuid,
	CONSTRAINT "edition_judging_settings_id_org_unique" UNIQUE("id","organization_id")
);
--> statement-breakpoint
ALTER TABLE "edition_judging_settings" ADD CONSTRAINT "edition_judging_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edition_judging_settings" ADD CONSTRAINT "edition_judging_settings_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edition_judging_settings" ADD CONSTRAINT "edition_judging_settings_edition_fk" FOREIGN KEY ("edition_id","organization_id") REFERENCES "public"."competition_editions"("id","organization_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "edition_judging_settings_org_edition_unique" ON "edition_judging_settings" USING btree ("organization_id","edition_id");--> statement-breakpoint
CREATE UNIQUE INDEX "submissions_team_unique" ON "submissions" USING btree ("team_id") WHERE "submissions"."team_id" is not null;
--> statement-breakpoint
ALTER TABLE "edition_judging_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "edition_judging_settings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY edition_judging_settings_isolation ON edition_judging_settings
    FOR ALL
    USING (organization_id = current_organization_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "edition_judging_settings" TO nethack_app;

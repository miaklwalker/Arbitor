CREATE TABLE `saved_ideas` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text,
	`flow_id` text,
	`title` text NOT NULL,
	`prompt` text NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'saved' NOT NULL,
	`promoted_feature_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`promoted_feature_id`) REFERENCES `features`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `saved_ideas_status_updated_idx` ON `saved_ideas` (`status`,`updated_at`);--> statement-breakpoint
CREATE INDEX `saved_ideas_project_idx` ON `saved_ideas` (`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `saved_ideas_promoted_feature_uidx` ON `saved_ideas` (`promoted_feature_id`);
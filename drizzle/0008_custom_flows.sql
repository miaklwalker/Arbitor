CREATE TABLE `custom_flow_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`flow_id` text NOT NULL,
	`version_id` text NOT NULL,
	`request` text NOT NULL,
	`outputs` text NOT NULL,
	`state` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`version_id`) REFERENCES `custom_flow_versions`(`version_id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `custom_flow_runs_flow_idx` ON `custom_flow_runs` (`flow_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `custom_flow_versions` (
	`version_id` text PRIMARY KEY NOT NULL,
	`flow_id` text NOT NULL,
	`draft` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `custom_flow_versions_flow_idx` ON `custom_flow_versions` (`flow_id`,`created_at`);
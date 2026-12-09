CREATE TABLE `bandit_arms` (
	`scope` text NOT NULL,
	`work_type` text NOT NULL,
	`stage` text NOT NULL,
	`arm` text NOT NULL,
	`alpha` real DEFAULT 0 NOT NULL,
	`beta` real DEFAULT 0 NOT NULL,
	`last_updated` integer NOT NULL,
	PRIMARY KEY(`scope`, `work_type`, `stage`, `arm`)
);
--> statement-breakpoint
CREATE TABLE `routing_observations` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`stage` text NOT NULL,
	`work_types` text NOT NULL,
	`model_key` text NOT NULL,
	`outcome` text NOT NULL,
	`at` integer NOT NULL,
	`created_at` integer NOT NULL
);

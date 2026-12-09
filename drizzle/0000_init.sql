CREATE TABLE `artifacts` (
	`id` text PRIMARY KEY NOT NULL,
	`feature_id` text NOT NULL,
	`stage_run_id` text,
	`kind` text NOT NULL,
	`data` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`feature_id` text,
	`stage` text NOT NULL,
	`kind` text NOT NULL,
	`data` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `features` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`workflow_version_id` text,
	`idea` text NOT NULL,
	`work_types` text,
	`status` text NOT NULL,
	`stage` text NOT NULL,
	`iteration` integer DEFAULT 1 NOT NULL,
	`branch` text,
	`checkpoint` text,
	`created_at` integer NOT NULL,
	`updated_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workflow_version_id`) REFERENCES `workflow_versions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `file_reservations` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`task_id` text NOT NULL,
	`pattern` text NOT NULL,
	`mode` text NOT NULL,
	`released_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`path` text NOT NULL,
	`name` text NOT NULL,
	`base_branch` text NOT NULL,
	`overrides` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `projects_path_unique` ON `projects` (`path`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `stage_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`feature_id` text NOT NULL,
	`stage` text NOT NULL,
	`role` text NOT NULL,
	`model_key` text NOT NULL,
	`thread_id` text NOT NULL,
	`session_id` text,
	`prompt_variant_id` text,
	`status` text NOT NULL,
	`error` text,
	`input_tokens` integer,
	`output_tokens` integer,
	`cost_usd` real,
	`created_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`feature_id`) REFERENCES `features`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`feature_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`files` text NOT NULL,
	`test_files` text NOT NULL,
	`branch` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`feature_id`) REFERENCES `features`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `verify_findings` (
	`id` text PRIMARY KEY NOT NULL,
	`feature_id` text NOT NULL,
	`task_id` text,
	`loop` integer NOT NULL,
	`fault` text NOT NULL,
	`note` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `workflow_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_id` text,
	`graph` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL
);

CREATE TABLE `taste_test_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`test_id` text NOT NULL,
	`request_key` text NOT NULL,
	`site` text NOT NULL,
	`request` text NOT NULL,
	`answer` text NOT NULL,
	`cited` text NOT NULL,
	`confidence` real NOT NULL,
	`uncovered` integer NOT NULL,
	`scored` integer NOT NULL,
	`verdict` text,
	`my_answer` text,
	`note` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`test_id`) REFERENCES `taste_tests`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `taste_test_decisions_key_uidx` ON `taste_test_decisions` (`test_id`,`request_key`);--> statement-breakpoint
CREATE TABLE `taste_tests` (
	`id` text PRIMARY KEY NOT NULL,
	`feature_id` text NOT NULL,
	`project_id` text NOT NULL,
	`status` text NOT NULL,
	`overall` integer,
	`agreement` real,
	`coverage` real,
	`calibration` real,
	`created_at` integer NOT NULL,
	`finished_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `taste_tests_feature_id_unique` ON `taste_tests` (`feature_id`);--> statement-breakpoint
CREATE INDEX `taste_tests_project_idx` ON `taste_tests` (`project_id`,`created_at`);
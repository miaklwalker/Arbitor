CREATE TABLE `agent_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`thread_id` text NOT NULL,
	`feature_id` text NOT NULL,
	`node_id` text NOT NULL,
	`label` text NOT NULL,
	`chunks` text,
	`created_at` integer NOT NULL,
	`ended_at` integer
);

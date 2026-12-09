CREATE TABLE `taste_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`note_count` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `taste_note_evidence` (
	`note_id` text NOT NULL,
	`evidence_id` text NOT NULL,
	`batch_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`note_id`, `evidence_id`),
	FOREIGN KEY (`note_id`) REFERENCES `taste_notes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `taste_notes` (
	`id` text PRIMARY KEY NOT NULL,
	`scope_kind` text NOT NULL,
	`scope_target` text NOT NULL,
	`text` text NOT NULL,
	`normalized_text` text NOT NULL,
	`reinforcements` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `taste_notes_scope_norm_idx` ON `taste_notes` (`scope_kind`,`scope_target`,`normalized_text`);
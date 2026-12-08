CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`mcp_token_hash` text,
	`role` text DEFAULT 'friend' NOT NULL,
	`profile` text,
	`disabled` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_name_idx` ON `users` (`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `users_token_idx` ON `users` (`token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `users_mcp_token_idx` ON `users` (`mcp_token_hash`);--> statement-breakpoint
ALTER TABLE `cards` ADD `user_id` text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
CREATE INDEX `cards_user_created_idx` ON `cards` (`user_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `passages` ADD `user_id` text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
CREATE INDEX `passages_user_created_idx` ON `passages` (`user_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `practice_sessions` ADD `user_id` text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
CREATE INDEX `practice_sessions_user_created_idx` ON `practice_sessions` (`user_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `review_logs` ADD `user_id` text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
CREATE INDEX `review_logs_user_reviewed_idx` ON `review_logs` (`user_id`,`reviewed_at`);
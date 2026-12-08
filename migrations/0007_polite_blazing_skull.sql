ALTER TABLE `cards` ADD `kind` text;--> statement-breakpoint
CREATE INDEX `cards_kind_idx` ON `cards` (`kind`);
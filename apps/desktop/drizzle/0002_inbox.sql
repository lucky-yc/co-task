ALTER TABLE `inbox_sources` ADD `field_mapping_json` text;--> statement-breakpoint
ALTER TABLE `inbox_sources` ADD `allow_loopback` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `inbox_sources` ADD `failure_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `inbox_sources` ADD `next_retry_at` text;--> statement-breakpoint
ALTER TABLE `inbox_sources` ADD `paused_from_error` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `inbox_items` ADD `due_at` text;--> statement-breakpoint
ALTER TABLE `session_import_runs` ADD `details_json` text;

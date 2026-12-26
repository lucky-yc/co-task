CREATE TABLE `external_agents` (
	`provider_id` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`configured_path` text,
	`status` text DEFAULT 'not_installed' NOT NULL,
	`executable_path` text,
	`launcher_json` text,
	`version` text,
	`install_channel` text DEFAULT 'unknown' NOT NULL,
	`logged_in` integer,
	`account_label` text,
	`latest_version` text,
	`update_status` text DEFAULT 'unknown' NOT NULL,
	`update_checked_at` text,
	`update_message` text,
	`detected_at` text,
	`last_verified_at` text,
	`acp_ready` integer,
	`last_error` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `external_agents_status_idx` ON `external_agents` (`status`);
--> statement-breakpoint
ALTER TABLE `inbox_sources` ADD `allow_private_network` integer DEFAULT 0 NOT NULL;

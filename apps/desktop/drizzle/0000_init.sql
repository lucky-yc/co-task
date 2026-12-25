CREATE TABLE `agent_permissions` (
	`agent_id` text PRIMARY KEY NOT NULL,
	`mode` text NOT NULL,
	`can_create_tasks` integer NOT NULL,
	`allowed_roots_json` text NOT NULL,
	`proactive_daily_limit` integer NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `agents` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`avatar_seed` text,
	`command` text NOT NULL,
	`args_json` text NOT NULL,
	`env_refs_json` text NOT NULL,
	`capabilities_json` text,
	`health` text,
	`enabled` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agents_workspace_idx` ON `agents` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `inbox_items` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`external_id` text NOT NULL,
	`fingerprint` text NOT NULL,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`body` text,
	`url` text,
	`external_status` text,
	`priority` text,
	`assignees_json` text NOT NULL,
	`labels_json` text NOT NULL,
	`raw_json` text,
	`converted_task_id` text,
	`ignored_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `inbox_sources`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`converted_task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `inbox_items_source_external_fingerprint_uq` ON `inbox_items` (`source_id`,`external_id`,`fingerprint`);--> statement-breakpoint
CREATE INDEX `inbox_items_source_idx` ON `inbox_items` (`source_id`);--> statement-breakpoint
CREATE TABLE `inbox_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`plugin_id` text NOT NULL,
	`name` text NOT NULL,
	`config_json` text NOT NULL,
	`secret_refs_json` text NOT NULL,
	`poll_interval` integer NOT NULL,
	`enabled` integer NOT NULL,
	`cursor_json` text,
	`status` text NOT NULL,
	`last_error_json` text,
	`last_synced_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `inbox_sources_workspace_idx` ON `inbox_sources` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `model_prices` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`currency` text NOT NULL,
	`input_per_mtok` real,
	`output_per_mtok` real,
	`cache_read_per_mtok` real,
	`cache_write_per_mtok` real,
	`effective_from` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `model_prices_provider_model_idx` ON `model_prices` (`provider`,`model`);--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`body` text,
	`read` integer NOT NULL,
	`target_route` text,
	`created_at` text NOT NULL,
	`read_at` text
);
--> statement-breakpoint
CREATE INDEX `notifications_created_idx` ON `notifications` (`created_at`);--> statement-breakpoint
CREATE TABLE `permission_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`request_id` text NOT NULL,
	`title` text NOT NULL,
	`tool_call_id` text,
	`status` text NOT NULL,
	`options_json` text NOT NULL,
	`raw_input_json` text,
	`requested_seq` integer NOT NULL,
	`resolved_seq` integer,
	`requested_at` text NOT NULL,
	`resolved_at` text,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `permission_requests_session_request_uq` ON `permission_requests` (`session_id`,`request_id`);--> statement-breakpoint
CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`root_path` text,
	`color` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `projects_workspace_idx` ON `projects` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `secrets` (
	`ref` text PRIMARY KEY NOT NULL,
	`scope` text NOT NULL,
	`ciphertext` text NOT NULL,
	`key_version` integer NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `session_events` (
	`session_id` text NOT NULL,
	`seq` integer NOT NULL,
	`event_id` text NOT NULL,
	`origin` text NOT NULL,
	`type` text NOT NULL,
	`payload_json` text NOT NULL,
	`schema_version` integer NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`session_id`, `seq`),
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_events_event_id_uq` ON `session_events` (`event_id`);--> statement-breakpoint
CREATE INDEX `session_events_session_type_idx` ON `session_events` (`session_id`,`type`);--> statement-breakpoint
CREATE TABLE `session_import_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text,
	`agent_id` text,
	`acp_session_id` text,
	`mode` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`status` text NOT NULL,
	`replayed_events` integer,
	`stored_items` integer,
	`truncated` integer NOT NULL,
	`error_json` text,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `session_import_runs_session_idx` ON `session_import_runs` (`session_id`);--> statement-breakpoint
CREATE TABLE `session_usage` (
	`session_id` text PRIMARY KEY NOT NULL,
	`context_used` integer,
	`context_size` integer,
	`cost_amount` real,
	`cost_currency` text,
	`model` text,
	`last_turn_json` text,
	`updated_seq` integer NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`project_id` text,
	`agent_id` text,
	`task_id` text,
	`title` text NOT NULL,
	`cwd` text,
	`acp_session_id` text,
	`origin` text NOT NULL,
	`resume_mode` text,
	`import_state_json` text,
	`status` text NOT NULL,
	`permission_mode` text,
	`model_mode_json` text,
	`source_updated_at` text,
	`last_imported_at` text,
	`last_replay_at` text,
	`summary` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `sessions_workspace_idx` ON `sessions` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `sessions_agent_idx` ON `sessions` (`agent_id`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value_json` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `task_events` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`actor_json` text NOT NULL,
	`type` text NOT NULL,
	`data_json` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `task_events_task_idx` ON `task_events` (`task_id`);--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`project_id` text,
	`title` text NOT NULL,
	`description` text,
	`status` text NOT NULL,
	`block_reason` text,
	`priority` text,
	`due_at` text,
	`assignee_agent_id` text,
	`session_id` text,
	`source_type` text,
	`source_ref_json` text,
	`created_by_json` text,
	`acceptance_criteria` text,
	`sort_order` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`assignee_agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `tasks_workspace_status_due_idx` ON `tasks` (`workspace_id`,`status`,`due_at`);--> statement-breakpoint
CREATE TABLE `transcript_items` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`seq` integer NOT NULL,
	`kind` text NOT NULL,
	`ref_id` text NOT NULL,
	`text` text NOT NULL,
	`data_json` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `transcript_items_session_kind_ref_uq` ON `transcript_items` (`session_id`,`kind`,`ref_id`);--> statement-breakpoint
CREATE INDEX `transcript_items_session_seq_idx` ON `transcript_items` (`session_id`,`seq`);--> statement-breakpoint
CREATE TABLE `usage_records` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`agent_id` text,
	`session_id` text,
	`task_id` text,
	`project_id` text,
	`source` text NOT NULL,
	`kind` text NOT NULL,
	`purpose` text,
	`turn_id` text,
	`provider` text,
	`model` text,
	`currency` text,
	`input_tokens` integer,
	`output_tokens` integer,
	`cache_read_tokens` integer,
	`cache_write_tokens` integer,
	`thought_tokens` integer,
	`total_tokens` integer,
	`cost_amount` real,
	`cost_source` text,
	`context_used` integer,
	`context_size` integer,
	`duration_ms` integer,
	`ttft_ms` integer,
	`stop_reason` text,
	`status` text NOT NULL,
	`recorded_at` text NOT NULL,
	`schema_version` integer NOT NULL,
	`raw_json` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `usage_records_workspace_recorded_idx` ON `usage_records` (`workspace_id`,`recorded_at`);--> statement-breakpoint
CREATE INDEX `usage_records_agent_recorded_idx` ON `usage_records` (`agent_id`,`recorded_at`);--> statement-breakpoint
CREATE INDEX `usage_records_session_idx` ON `usage_records` (`session_id`);--> statement-breakpoint
CREATE INDEX `usage_records_model_idx` ON `usage_records` (`model`);--> statement-breakpoint
CREATE INDEX `usage_records_turn_idx` ON `usage_records` (`turn_id`);--> statement-breakpoint
CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`created_at` text NOT NULL
);

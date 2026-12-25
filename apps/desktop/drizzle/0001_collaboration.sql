CREATE TABLE `mcp_tool_calls` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`session_id` text,
	`tool` text NOT NULL,
	`idempotency_key` text,
	`params_json` text NOT NULL,
	`params_summary` text NOT NULL,
	`status` text NOT NULL,
	`auto_allowed` integer NOT NULL,
	`result_json` text,
	`task_id` text,
	`error_code` text,
	`error_message` text,
	`created_at` text NOT NULL,
	`decided_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `mcp_tool_calls_workspace_created_idx` ON `mcp_tool_calls` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `mcp_tool_calls_agent_created_idx` ON `mcp_tool_calls` (`agent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `mcp_tool_calls_session_idx` ON `mcp_tool_calls` (`session_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_tool_calls_idempotency_uq` ON `mcp_tool_calls` (`session_id`,`tool`,`idempotency_key`);--> statement-breakpoint
ALTER TABLE `tasks` ADD `acceptance_method` text;
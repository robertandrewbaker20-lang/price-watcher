ALTER TABLE `watched_items` ADD `consecutive_failures` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `watched_items` ADD `last_success_at` integer;
--> statement-breakpoint
ALTER TABLE `watched_items` ADD `last_reader` text;
--> statement-breakpoint
ALTER TABLE `watched_items` ADD `last_was_price` real;
--> statement-breakpoint
ALTER TABLE `price_history` ADD `reader` text;
--> statement-breakpoint
ALTER TABLE `price_history` ADD `was_price` real;

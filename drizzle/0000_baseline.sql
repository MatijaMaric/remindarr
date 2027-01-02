CREATE TABLE `account` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `account_id` text NOT NULL,
  `provider_id` text NOT NULL,
  `access_token` text,
  `refresh_token` text,
  `access_token_expires_at` text,
  `refresh_token_expires_at` text,
  `scope` text,
  `password` text,
  `id_token` text,
  `created_at` text DEFAULT (datetime('now')),
  `updated_at` text DEFAULT (datetime('now')),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_account_user_id` ON `account` (`user_id`);
--> statement-breakpoint
CREATE TABLE `achievements` (
  `key` text PRIMARY KEY NOT NULL,
  `kind` text NOT NULL,
  `threshold` integer NOT NULL,
  `points` integer NOT NULL,
  `title` text NOT NULL,
  `description` text NOT NULL,
  `icon` text NOT NULL,
  `metadata` text,
  `repeatable` integer DEFAULT 0 NOT NULL,
  `tier` text DEFAULT 'one-shot' NOT NULL,
  `family` text,
  `rung_index` integer,
  `category` text DEFAULT 'special' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `activity_kind_visibility` (
  `user_id` text NOT NULL,
  `kind` text NOT NULL,
  `visibility` text NOT NULL,
  PRIMARY KEY(`user_id`, `kind`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `cron_jobs` (
  `name` text PRIMARY KEY NOT NULL,
  `cron` text NOT NULL,
  `last_run` text,
  `next_run` text NOT NULL,
  `enabled` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `dismissed_suggestions` (
  `user_id` text NOT NULL,
  `title_id` text NOT NULL,
  `dismissed_at` text DEFAULT (datetime('now')) NOT NULL,
  PRIMARY KEY(`user_id`, `title_id`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_dismissed_suggestions_user_id` ON `dismissed_suggestions` (`user_id`);
--> statement-breakpoint
CREATE TABLE `episode_comment_reactions` (
  `comment_id` text NOT NULL,
  `user_id` text NOT NULL,
  `emoji` text NOT NULL,
  `created_at` text DEFAULT (datetime('now')),
  PRIMARY KEY(`comment_id`, `user_id`, `emoji`),
  FOREIGN KEY (`comment_id`) REFERENCES `episode_comments`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `episode_comments` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `title_id` text NOT NULL,
  `season_number` integer NOT NULL,
  `episode_number` integer NOT NULL,
  `body` text NOT NULL,
  `visibility` text DEFAULT 'public' NOT NULL,
  `created_at` text DEFAULT (datetime('now')),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_episode_comments_scope` ON `episode_comments` (`title_id`,`season_number`,`episode_number`,`created_at`);
--> statement-breakpoint
CREATE INDEX `idx_episode_comments_user_created` ON `episode_comments` (`user_id`,`created_at`);
--> statement-breakpoint
CREATE TABLE `episode_ratings` (
  `user_id` text NOT NULL,
  `episode_id` integer NOT NULL,
  `rating` text NOT NULL,
  `review` text,
  `created_at` text DEFAULT (datetime('now')),
  PRIMARY KEY(`user_id`, `episode_id`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`episode_id`) REFERENCES `episodes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_episode_ratings_episode` ON `episode_ratings` (`episode_id`);
--> statement-breakpoint
CREATE TABLE `episodes` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `title_id` text NOT NULL,
  `season_number` integer NOT NULL,
  `episode_number` integer NOT NULL,
  `name` text,
  `overview` text,
  `air_date` text,
  `still_path` text,
  `runtime_minutes` integer,
  `updated_at` text DEFAULT (datetime('now')),
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `episodes_title_season_episode` ON `episodes` (`title_id`,`season_number`,`episode_number`);
--> statement-breakpoint
CREATE INDEX `idx_episodes_air_date` ON `episodes` (`air_date`);
--> statement-breakpoint
CREATE INDEX `idx_episodes_title_id` ON `episodes` (`title_id`);
--> statement-breakpoint
CREATE INDEX `idx_episodes_title_air` ON `episodes` (`title_id`,`air_date`);
--> statement-breakpoint
CREATE TABLE `follows` (
  `follower_id` text NOT NULL,
  `following_id` text NOT NULL,
  `created_at` text DEFAULT (datetime('now')),
  PRIMARY KEY(`follower_id`, `following_id`),
  FOREIGN KEY (`follower_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`following_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_follows_following` ON `follows` (`following_id`);
--> statement-breakpoint
CREATE TABLE `hidden_activity_events` (
  `user_id` text NOT NULL,
  `event_kind` text NOT NULL,
  `event_key` text NOT NULL,
  PRIMARY KEY(`user_id`, `event_kind`, `event_key`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `integrations` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `provider` text NOT NULL,
  `name` text NOT NULL,
  `config` text NOT NULL,
  `enabled` integer DEFAULT 1 NOT NULL,
  `last_sync_at` text,
  `last_sync_error` text,
  `created_at` text DEFAULT (datetime('now')),
  `updated_at` text DEFAULT (datetime('now')),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_integrations_user_id` ON `integrations` (`user_id`);
--> statement-breakpoint
CREATE INDEX `idx_integrations_provider` ON `integrations` (`provider`);
--> statement-breakpoint
CREATE TABLE `invitations` (
  `id` text PRIMARY KEY NOT NULL,
  `code` text NOT NULL,
  `created_by_id` text NOT NULL,
  `used_by_id` text,
  `created_at` text DEFAULT (datetime('now')),
  `used_at` text,
  `expires_at` text NOT NULL,
  FOREIGN KEY (`created_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`used_by_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invitations_code_unique` ON `invitations` (`code`);
--> statement-breakpoint
CREATE INDEX `idx_invitations_code` ON `invitations` (`code`);
--> statement-breakpoint
CREATE TABLE `jobs` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `name` text NOT NULL,
  `data` text,
  `status` text DEFAULT 'pending' NOT NULL,
  `attempts` integer DEFAULT 0 NOT NULL,
  `max_attempts` integer DEFAULT 3 NOT NULL,
  `error` text,
  `run_at` text DEFAULT (datetime('now')) NOT NULL,
  `started_at` text,
  `completed_at` text,
  `created_at` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_jobs_status_run_at` ON `jobs` (`status`,`run_at`);
--> statement-breakpoint
CREATE INDEX `idx_jobs_name` ON `jobs` (`name`);
--> statement-breakpoint
CREATE INDEX `idx_jobs_pending_order` ON `jobs` (
  `name`, strftime('%Y-%m-%dT%H:%M:%fZ', `run_at`)
) WHERE `status` = 'pending';
--> statement-breakpoint
CREATE TABLE `notification_log` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `notifier_id` text NOT NULL,
  `attempted_at` integer NOT NULL,
  `status` text NOT NULL,
  `latency_ms` integer,
  `http_status` integer,
  `error_message` text,
  `event_kind` text,
  FOREIGN KEY (`notifier_id`) REFERENCES `notifiers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_notification_log_notifier` ON `notification_log` (`notifier_id`,`attempted_at`);
--> statement-breakpoint
CREATE TABLE `notifiers` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `provider` text NOT NULL,
  `name` text NOT NULL,
  `config` text NOT NULL,
  `notify_time` text DEFAULT '09:00' NOT NULL,
  `timezone` text DEFAULT 'UTC' NOT NULL,
  `enabled` integer DEFAULT 1 NOT NULL,
  `last_sent_date` text,
  `schedule_started_at` text,
  `digest_mode` text,
  `digest_day` integer,
  `streaming_alerts_enabled` integer DEFAULT 1 NOT NULL,
  `quiet_hours_start` text,
  `quiet_hours_end` text,
  `quiet_hours_days` text DEFAULT '' NOT NULL,
  `leaving_soon_alerts_enabled` integer DEFAULT 1 NOT NULL,
  `friend_activity_alerts_enabled` integer DEFAULT 0 NOT NULL,
  `achievements_enabled` integer DEFAULT 0 NOT NULL,
  `created_at` text DEFAULT (datetime('now')),
  `updated_at` text DEFAULT (datetime('now')),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_notifiers_user_id` ON `notifiers` (`user_id`);
--> statement-breakpoint
CREATE INDEX `idx_notifiers_enabled_time` ON `notifiers` (`enabled`,`notify_time`);
--> statement-breakpoint
CREATE TABLE `offers` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `title_id` text,
  `provider_id` integer,
  `monetization_type` text,
  `presentation_type` text,
  `price_value` real,
  `price_currency` text,
  `url` text,
  `deep_link` text,
  `available_to` text,
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`provider_id`) REFERENCES `providers`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `idx_offers_title_id` ON `offers` (`title_id`);
--> statement-breakpoint
CREATE INDEX `idx_offers_provider_id` ON `offers` (`provider_id`);
--> statement-breakpoint
CREATE TABLE `owned_media` (
  `user_id` text NOT NULL,
  `title_id` text NOT NULL,
  `format` text NOT NULL,
  `created_at` text DEFAULT (datetime('now')),
  PRIMARY KEY(`user_id`, `title_id`, `format`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `passkey` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text,
  `public_key` text NOT NULL,
  `user_id` text NOT NULL,
  `webauthn_user_id` text,
  `counter` integer DEFAULT 0 NOT NULL,
  `device_type` text,
  `backed_up` integer DEFAULT false,
  `transports` text,
  `credential_id` text NOT NULL,
  `aaguid` text,
  `created_at` text DEFAULT (datetime('now')),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `person_credit_alerts` (
  `notifier_id` text NOT NULL,
  `person_id` integer NOT NULL,
  `credit_key` text NOT NULL,
  `person_name` text NOT NULL,
  `title` text NOT NULL,
  `role` text,
  `release_date` text,
  `poster_path` text,
  `created_at` text DEFAULT (datetime('now')),
  PRIMARY KEY(`notifier_id`, `person_id`, `credit_key`),
  FOREIGN KEY (`notifier_id`) REFERENCES `notifiers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `person_follows` (
  `user_id` text NOT NULL,
  `person_id` integer NOT NULL,
  `name` text NOT NULL,
  `profile_path` text,
  `seen_credits` text DEFAULT '[]' NOT NULL,
  `created_at` text DEFAULT (datetime('now')),
  PRIMARY KEY(`user_id`, `person_id`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_person_follows_person` ON `person_follows` (`person_id`);
--> statement-breakpoint
CREATE TABLE `pinned_titles` (
  `user_id` text NOT NULL,
  `title_id` text NOT NULL,
  `position` integer DEFAULT 0 NOT NULL,
  `created_at` text DEFAULT (datetime('now')),
  PRIMARY KEY(`user_id`, `title_id`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_pinned_titles_user_id` ON `pinned_titles` (`user_id`);
--> statement-breakpoint
CREATE TABLE `plex_library_items` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `integration_id` text NOT NULL,
  `user_id` text NOT NULL,
  `title_id` text NOT NULL,
  `rating_key` text NOT NULL,
  `media_type` text NOT NULL,
  `plex_slug` text,
  `synced_at` text DEFAULT (datetime('now')),
  FOREIGN KEY (`integration_id`) REFERENCES `integrations`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_plex_library_user_title` ON `plex_library_items` (`user_id`,`title_id`);
--> statement-breakpoint
CREATE INDEX `idx_plex_library_integration` ON `plex_library_items` (`integration_id`);
--> statement-breakpoint
CREATE INDEX `idx_plex_library_title` ON `plex_library_items` (`title_id`);
--> statement-breakpoint
CREATE TABLE `providers` (
  `id` integer PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `technical_name` text,
  `icon_url` text
);
--> statement-breakpoint
CREATE INDEX `idx_providers_technical_name` ON `providers` (`technical_name`);
--> statement-breakpoint
CREATE TABLE `ratings` (
  `user_id` text NOT NULL,
  `title_id` text NOT NULL,
  `rating` text NOT NULL,
  `created_at` text DEFAULT (datetime('now')),
  PRIMARY KEY(`user_id`, `title_id`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_ratings_title` ON `ratings` (`title_id`);
--> statement-breakpoint
CREATE TABLE `recommendation_reads` (
  `recommendation_id` text NOT NULL,
  `user_id` text NOT NULL,
  `read_at` text DEFAULT (datetime('now')),
  PRIMARY KEY(`recommendation_id`, `user_id`),
  FOREIGN KEY (`recommendation_id`) REFERENCES `recommendations`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `recommendations` (
  `id` text PRIMARY KEY NOT NULL,
  `from_user_id` text NOT NULL,
  `title_id` text NOT NULL,
  `target_user_id` text,
  `message` text,
  `created_at` text DEFAULT (datetime('now')),
  FOREIGN KEY (`from_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`target_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_recommendations_from_title` ON `recommendations` (`from_user_id`,`title_id`);
--> statement-breakpoint
CREATE INDEX `idx_recommendations_from_user` ON `recommendations` (`from_user_id`);
--> statement-breakpoint
CREATE INDEX `idx_recommendations_target_user` ON `recommendations` (`target_user_id`);
--> statement-breakpoint
CREATE TABLE `scores` (
  `title_id` text PRIMARY KEY NOT NULL,
  `imdb_score` real,
  `imdb_votes` integer,
  `tmdb_score` real,
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `sessions` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `token` text NOT NULL,
  `expires_at` text NOT NULL,
  `ip_address` text,
  `user_agent` text,
  `impersonated_by` text,
  `created_at` text DEFAULT (datetime('now')),
  `updated_at` text DEFAULT (datetime('now')),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_token_unique` ON `sessions` (`token`);
--> statement-breakpoint
CREATE INDEX `idx_sessions_expires_at` ON `sessions` (`expires_at`);
--> statement-breakpoint
CREATE TABLE `settings` (
  `key` text PRIMARY KEY NOT NULL,
  `value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `streaming_alert_deliveries` (
  `notifier_id` text NOT NULL,
  `title_id` text NOT NULL,
  `provider_id` integer NOT NULL,
  `kind` text NOT NULL,
  PRIMARY KEY(`notifier_id`, `title_id`, `provider_id`, `kind`),
  FOREIGN KEY (`notifier_id`) REFERENCES `notifiers`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_streaming_deliveries_event` ON `streaming_alert_deliveries` (`title_id`,`provider_id`,`kind`,`notifier_id`);
--> statement-breakpoint
CREATE TABLE `streaming_alerts` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `title_id` text NOT NULL,
  `provider_id` integer NOT NULL,
  `provider_name` text NOT NULL,
  `alerted_at` text DEFAULT (datetime('now')) NOT NULL,
  `kind` text DEFAULT 'arrival' NOT NULL,
  `delivery_completed` integer DEFAULT 1 NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_streaming_alerts_user_title_provider_kind` ON `streaming_alerts` (`user_id`,`title_id`,`provider_id`,`kind`);
--> statement-breakpoint
CREATE INDEX `idx_streaming_alerts_user_title` ON `streaming_alerts` (`user_id`,`title_id`);
--> statement-breakpoint
CREATE TABLE `title_genres` (
  `title_id` text NOT NULL,
  `genre` text NOT NULL,
  PRIMARY KEY(`title_id`, `genre`),
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_title_genres_genre` ON `title_genres` (`genre`);
--> statement-breakpoint
CREATE TABLE `title_tags` (
  `user_id` text NOT NULL,
  `title_id` text NOT NULL,
  `tag` text NOT NULL,
  `created_at` text DEFAULT (datetime('now')),
  PRIMARY KEY(`user_id`, `title_id`, `tag`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_title_tags_user_id` ON `title_tags` (`user_id`);
--> statement-breakpoint
CREATE INDEX `idx_title_tags_title_id` ON `title_tags` (`title_id`);
--> statement-breakpoint
CREATE TABLE `titles` (
  `id` text PRIMARY KEY NOT NULL,
  `object_type` text NOT NULL,
  `title` text NOT NULL,
  `original_title` text,
  `release_year` integer,
  `release_date` text,
  `runtime_minutes` integer,
  `short_description` text,
  `imdb_id` text,
  `tmdb_id` text,
  `poster_url` text,
  `backdrop_url` text,
  `age_certification` text,
  `original_language` text,
  `tmdb_url` text,
  `sa_fetched_at` text,
  `updated_at` text DEFAULT (datetime('now'))
);
--> statement-breakpoint
CREATE INDEX `idx_titles_release_date` ON `titles` (`release_date`);
--> statement-breakpoint
CREATE INDEX `idx_titles_object_type` ON `titles` (`object_type`);
--> statement-breakpoint
CREATE INDEX `idx_titles_type_release` ON `titles` (`object_type`,`release_date`);
--> statement-breakpoint
CREATE TABLE `tracked` (
  `title_id` text NOT NULL,
  `user_id` text NOT NULL,
  `tracked_at` text DEFAULT (datetime('now')),
  `notes` text,
  `public` integer DEFAULT 1 NOT NULL,
  `user_status` text,
  `notification_mode` text,
  `snooze_until` text,
  `remind_on_release` integer DEFAULT 0 NOT NULL,
  PRIMARY KEY(`title_id`, `user_id`),
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_tracked_user_id` ON `tracked` (`user_id`);
--> statement-breakpoint
CREATE TABLE `user_achievement_earns` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `user_id` text NOT NULL,
  `achievement_key` text NOT NULL,
  `earned_at` text NOT NULL,
  `context` text,
  `notified` integer DEFAULT 0 NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`achievement_key`) REFERENCES `achievements`(`key`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_uae_user_key_earnedat` ON `user_achievement_earns` (`user_id`,`achievement_key`,`earned_at`);
--> statement-breakpoint
CREATE INDEX `idx_uae_user_earnedat` ON `user_achievement_earns` (`user_id`,`earned_at`);
--> statement-breakpoint
CREATE TABLE `user_achievements` (
  `user_id` text NOT NULL,
  `achievement_key` text NOT NULL,
  `progress` integer DEFAULT 0 NOT NULL,
  `earned_at` text,
  `earned_notified` integer DEFAULT 0 NOT NULL,
  `earned_count` integer DEFAULT 0 NOT NULL,
  `last_earned_at` text,
  `updated_at` text DEFAULT (datetime('now')),
  PRIMARY KEY(`user_id`, `achievement_key`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`achievement_key`) REFERENCES `achievements`(`key`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_user_achievements_earned` ON `user_achievements` (`user_id`,`earned_at`);
--> statement-breakpoint
CREATE TABLE `user_streaks` (
  `user_id` text PRIMARY KEY NOT NULL,
  `current_streak` integer DEFAULT 0 NOT NULL,
  `longest_streak` integer DEFAULT 0 NOT NULL,
  `last_watch_date` text,
  `updated_at` text DEFAULT (datetime('now')),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `user_subscribed_providers` (
  `user_id` text NOT NULL,
  `provider_id` integer NOT NULL,
  `created_at` text DEFAULT (datetime('now')),
  PRIMARY KEY(`user_id`, `provider_id`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`provider_id`) REFERENCES `providers`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `idx_user_subscribed_providers_user_id` ON `user_subscribed_providers` (`user_id`);
--> statement-breakpoint
CREATE TABLE `users` (
  `id` text PRIMARY KEY NOT NULL,
  `username` text NOT NULL,
  `display_username` text,
  `email` text,
  `email_verified` integer DEFAULT false NOT NULL,
  `name` text,
  `image` text,
  `role` text,
  `banned` integer DEFAULT false,
  `ban_reason` text,
  `ban_expires` integer,
  `created_at` text DEFAULT (datetime('now')),
  `updated_at` text DEFAULT (datetime('now')),
  `auth_provider` text DEFAULT 'local' NOT NULL,
  `provider_subject` text,
  `profile_visibility` text DEFAULT 'private' NOT NULL,
  `homepage_layout` text,
  `feed_token` text,
  `kiosk_token` text,
  `watchlist_share_token` text,
  `bio` text,
  `country_code` text,
  `locale` text,
  `activity_stream_enabled` integer DEFAULT 0 NOT NULL,
  `streaming_departures_enabled` integer DEFAULT 1 NOT NULL,
  `departure_alert_lead_days` integer DEFAULT 7 NOT NULL,
  `crowded_week_threshold` integer DEFAULT 5 NOT NULL,
  `crowded_week_badge_enabled` integer DEFAULT 1 NOT NULL,
  `theme_variant` text DEFAULT 'dark' NOT NULL,
  `accent_color` text DEFAULT 'amber' NOT NULL,
  `density` text DEFAULT 'comfortable' NOT NULL,
  `reduce_motion` integer DEFAULT 0 NOT NULL,
  `high_contrast` integer DEFAULT 0 NOT NULL,
  `hide_episode_spoilers` integer DEFAULT 0 NOT NULL,
  `autoplay_trailers` integer DEFAULT 0 NOT NULL,
  `only_mine_filter` integer DEFAULT 0 NOT NULL,
  `advisory_level` text DEFAULT 'none' NOT NULL,
  `advisory_allowlist` text DEFAULT '[]' NOT NULL,
  `deletion_requested_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_auth_provider_subject` ON `users` (`auth_provider`,`provider_subject`);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_feed_token_idx` ON `users` (`feed_token`);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_kiosk_token_idx` ON `users` (`kiosk_token`);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_watchlist_share_token_idx` ON `users` (`watchlist_share_token`);
--> statement-breakpoint
CREATE TABLE `verification` (
  `id` text PRIMARY KEY NOT NULL,
  `identifier` text NOT NULL,
  `value` text NOT NULL,
  `expires_at` text NOT NULL,
  `created_at` text DEFAULT (datetime('now')),
  `updated_at` text DEFAULT (datetime('now'))
);
--> statement-breakpoint
CREATE TABLE `watch_history` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `title_id` text NOT NULL,
  `episode_id` integer,
  `watched_at` text DEFAULT (datetime('now')) NOT NULL,
  `note` text,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`episode_id`) REFERENCES `episodes`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `watch_history_user_title` ON `watch_history` (`user_id`,`title_id`);
--> statement-breakpoint
CREATE INDEX `watch_history_user_title_ts_id` ON `watch_history` (`user_id`,`title_id`,`watched_at`,`id`);
--> statement-breakpoint
CREATE TABLE `watched_episodes` (
  `episode_id` integer NOT NULL,
  `user_id` text NOT NULL,
  `watched_at` text DEFAULT (datetime('now')),
  PRIMARY KEY(`episode_id`, `user_id`),
  FOREIGN KEY (`episode_id`) REFERENCES `episodes`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_watched_episodes_user_id` ON `watched_episodes` (`user_id`);
--> statement-breakpoint
CREATE INDEX `idx_watched_user_episode` ON `watched_episodes` (`user_id`,`episode_id`);
--> statement-breakpoint
CREATE TABLE `watched_titles` (
  `title_id` text NOT NULL,
  `user_id` text NOT NULL,
  `watched_at` text DEFAULT (datetime('now')),
  PRIMARY KEY(`title_id`, `user_id`),
  FOREIGN KEY (`title_id`) REFERENCES `titles`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_watched_titles_user_id` ON `watched_titles` (`user_id`);
--> statement-breakpoint
CREATE INDEX `idx_watched_titles_user_title` ON `watched_titles` (`user_id`,`title_id`);
--> statement-breakpoint
CREATE TABLE `wrapped_share_tokens` (
  `user_id` text NOT NULL,
  `year` integer NOT NULL,
  `token` text NOT NULL,
  PRIMARY KEY(`user_id`, `year`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `wrapped_share_tokens_token_unique` ON `wrapped_share_tokens` (`token`);

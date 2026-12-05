-- ============================================================================
-- Control-plane (registry) schema
-- ----------------------------------------------------------------------------
-- One registry database per deployment. It owns identity (users) and the
-- store -> database mapping. Business data never lives here.
--
-- Apply with:  node scripts/bootstrap-registry.js --apply
-- ============================================================================

CREATE TABLE IF NOT EXISTS `stores` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_code` VARCHAR(50) NOT NULL,
  `store_name` VARCHAR(255) NOT NULL,
  `db_name` VARCHAR(64) NOT NULL,
  `address` TEXT,
  `city` VARCHAR(100) DEFAULT NULL,
  `state` VARCHAR(100) DEFAULT NULL,
  `pincode` VARCHAR(10) DEFAULT NULL,
  `contact_person` VARCHAR(255) DEFAULT NULL,
  `contact_phone` VARCHAR(20) DEFAULT NULL,
  `contact_email` VARCHAR(255) DEFAULT NULL,
  `area_manager_id` INT DEFAULT NULL,
  `regional_manager_id` INT DEFAULT NULL,
  `status` ENUM('provisioning','active','suspended','inactive') NOT NULL DEFAULT 'provisioning',
  `db_status` ENUM('pending','ready','failed') NOT NULL DEFAULT 'pending',
  `db_error` TEXT DEFAULT NULL,
  `provisioned_at` TIMESTAMP NULL DEFAULT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_stores_code` (`store_code`),
  UNIQUE KEY `uq_stores_db` (`db_name`),
  KEY `idx_stores_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `users` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `store_id` INT DEFAULT NULL,
  `username` VARCHAR(64) NOT NULL,
  `password` VARCHAR(255) NOT NULL,
  `role` ENUM('store_manager','area_manager','regional_manager','super_admin') NOT NULL DEFAULT 'store_manager',
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `must_change_password` TINYINT(1) NOT NULL DEFAULT 0,
  `last_login_at` TIMESTAMP NULL DEFAULT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_username` (`username`),
  KEY `idx_users_store` (`store_id`),
  KEY `idx_users_role` (`role`),
  CONSTRAINT `fk_users_store` FOREIGN KEY (`store_id`) REFERENCES `stores` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `audit_log` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `actor_id` INT DEFAULT NULL,
  `actor_username` VARCHAR(64) DEFAULT NULL,
  `action` VARCHAR(100) NOT NULL,
  `entity` VARCHAR(100) DEFAULT NULL,
  `entity_id` VARCHAR(64) DEFAULT NULL,
  `store_id` INT DEFAULT NULL,
  `detail` JSON DEFAULT NULL,
  `created_at` TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_audit_created` (`created_at`),
  KEY `idx_audit_store` (`store_id`),
  KEY `idx_audit_action` (`action`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

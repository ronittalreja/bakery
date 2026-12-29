-- Store Setup: Gmail bulk-import wizard
-- One setup per store. Tasks are per document type per year.

CREATE TABLE IF NOT EXISTS store_setups (
  id INT AUTO_INCREMENT PRIMARY KEY,
  store_id INT NOT NULL,
  gmail_address VARCHAR(255) DEFAULT NULL,
  sender_email VARCHAR(255) DEFAULT NULL,        -- optional from: filter (e.g. receipt5@mongini.in) to isolate this store's mails
  extra_senders JSON DEFAULT NULL,               -- additional sender addresses the sync watches beyond the receipt*@mongini.in set
  gmail_app_password VARCHAR(255) DEFAULT NULL,   -- for future IMAP cron; never returned by API
  oauth_email VARCHAR(255) DEFAULT NULL,
  oauth_refresh_token TEXT DEFAULT NULL,
  years JSON DEFAULT NULL,                        -- e.g. [2024,2025,2026]
  run_kind VARCHAR(20) NOT NULL DEFAULT 'import', -- 'import' = store onboarding; 'noninbox' = archived/labeled-mail backfill
  status ENUM('draft','pending_oauth','ready','counting','running','completed','failed','cancelled')
    DEFAULT 'draft',
  cancel_requested TINYINT(1) DEFAULT 0,
  last_error TEXT DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  -- NOTE: no unique key on store_id — noninbox backfill runs are extra
  -- setups per store (existing installs get uq_setup_store dropped lazily)
  INDEX idx_setup_status (status),
  INDEX idx_setup_store (store_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS store_setup_tasks (
  id INT AUTO_INCREMENT PRIMARY KEY,
  setup_id INT NOT NULL,
  doc_type ENUM('invoice','crdr','ros') NOT NULL,
  year INT NOT NULL,
  status ENUM('pending','counted','processing','completed','failed','cancelled','skipped')
    DEFAULT 'pending',
  message_ids MEDIUMTEXT DEFAULT NULL,           -- JSON array of Gmail message ids (count phase output)
  total_count INT DEFAULT 0,
  processed_count INT DEFAULT 0,
  processed_index INT DEFAULT 0,                 -- resume checkpoint into message_ids
  uploaded_count INT DEFAULT 0,
  failed_count INT DEFAULT 0,
  skipped_count INT DEFAULT 0,
  failed_message_ids MEDIUMTEXT DEFAULT NULL,    -- JSON array of Gmail ids that failed (for scoped retry)
  last_error TEXT DEFAULT NULL,
  started_at TIMESTAMP NULL DEFAULT NULL,
  finished_at TIMESTAMP NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_task (setup_id, doc_type, year),
  INDEX idx_task_setup (setup_id),
  CONSTRAINT fk_task_setup FOREIGN KEY (setup_id) REFERENCES store_setups(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

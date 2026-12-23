-- Run this SQL script directly on your Aiven database
-- This will create R3310 store and user

-- Step 1: Create R3310 store
INSERT INTO stores (store_code, store_name, status) 
VALUES ('R3310', 'R3310 Bakery', 'active');

-- Step 2: Get the store_id (should be 2 or next available)
-- After running this, note the store_id created

-- Step 3: Create R3310 user with password 'R3310'
-- The password hash is for 'R3310'
INSERT INTO users (username, password, store_id, role) 
VALUES ('R3310', '$2b$10$YourHashedPasswordHere', 2, 'store_manager');

-- Note: You need to generate a proper bcrypt hash for 'R3310' password
-- Or use the Node.js script to generate the hash first

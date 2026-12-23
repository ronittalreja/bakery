const db = require('../config/database');
const bcrypt = require('bcrypt');

async function resetDeveloperPassword() {
  try {
    console.log('=== RESETTING DEVELOPER PASSWORD ===\n');

    const newPassword = 'developer123';
    const hashedPassword = await bcrypt.hash(newPassword, 10);

    const [result] = await db.execute(
      'UPDATE users SET password = ? WHERE username = ?',
      [hashedPassword, 'developer']
    );

    console.log('✓ Developer password updated');
    console.log('Username: developer');
    console.log('New password: developer123');

    process.exit(0);
  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  }
}

resetDeveloperPassword();

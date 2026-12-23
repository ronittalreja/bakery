const mysql = require('mysql2/promise');

// DEPLOYED DATABASE CREDENTIALS
const pool = mysql.createPool({
  host: 'mysql-monginis-monginis.b.aivencloud.com',
  user: 'avnadmin',
  password: process.env.AIVEN_MONGINIS_DB_PASSWORD,
  database: 'defaultdb',
  port: 25841,
  ssl: {
    rejectUnauthorized: false
  }
});

async function addChildrensDay() {
  try {
    console.log('=== ADDING CHILDREN\'S DAY EVENTS ===\n');
    
    // Children's Day in India is November 14 (fixed date)
    const years = [2023, 2024, 2025, 2026];
    
    for (const year of years) {
      const eventDate = new Date(year, 10, 14); // November 14 (month is 0-indexed)
      
      await pool.execute(`
        INSERT INTO tomorrow_ai_events (event_name, event_type, event_date, year, description, status)
        VALUES (?, ?, ?, ?, ?, ?)
      `, ['Children Day', 'SPECIAL_DAY', eventDate, year, 'Children Day in India', 'approved']);
      
      console.log(`Added Children Day for ${year}: ${eventDate.toISOString().split('T')[0]}`);
    }
    
    console.log('\n✅ Children\'s Day events added successfully');
    
    process.exit(0);
  } catch (error) {
    console.error('Error:', error.message);
    process.exit(1);
  }
}

addChildrensDay();

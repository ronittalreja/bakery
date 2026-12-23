// Check deployed database events
const axios = require('axios');

const API_URL = 'https://bakery-backend-e92k.onrender.com/api/tomorrow-ai/events/upcoming?limit=10';

async function checkDeployedEvents() {
  try {
    const token = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VySWQiOjEsInJvbGUiOiJhZG1pbiIsImlhdCI6MTcyNzU2NjU1MywiZXhwIjoxNzI3NjUyOTUzfQ.3ZQhK5qX5Y7J8X9W2V3Z4Y5X6Y7J8X9W2V3Z4Y5X6Y7J8X9W2V3Z4Y5X6Y7J8'; // Use your actual token
    
    const response = await axios.get(API_URL, {
      headers: { Authorization: `Bearer ${token}` }
    });
    
    console.log('Deployed events response:');
    console.log(JSON.stringify(response.data, null, 2));
    
    if (response.data.success) {
      console.log(`\nFound ${response.data.data.length} events`);
      console.table(response.data.data);
    }
  } catch (error) {
    console.error('Error:', error.response?.data || error.message);
  }
}

checkDeployedEvents();

const https = require('https');

async function testEventsAPI() {
  const options = {
    hostname: 'bakery-backend-e92k.onrender.com',
    port: 443,
    path: '/api/tomorrow-ai/events/all',
    method: 'GET',
    headers: {
      'Authorization': 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VySWQiOiJSMzMwOSIsInJvbGUiOiJhZG1pbiIsImlhdCI6MTcyNzg1NjQwMCwiZXhwIjoxNzI3OTQyODAwfQ.test'
    }
  };

  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          console.log('Response:', JSON.stringify(json, null, 2));
          resolve(json);
        } catch (e) {
          console.log('Raw response:', data);
          resolve(data);
        }
      });
    });

    req.on('error', (error) => {
      console.error('Error:', error.message);
      reject(error);
    });

    req.end();
  });
}

testEventsAPI().then(() => process.exit(0)).catch(() => process.exit(1));

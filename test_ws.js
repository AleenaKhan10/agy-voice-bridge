const { WebSocketServer } = require('ws');
try {
  const wss = new WebSocketServer({ port: 8081 });
  console.log('WebSocketServer created successfully.');
  wss.close();
} catch (e) {
  console.error(e);
}

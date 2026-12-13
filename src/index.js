const express = require('express');
const cors = require('cors');
const http = require('http');
const { Server } = require('colyseus');
const { WebSocketTransport } = require('@colyseus/ws-transport');
const { FantiRoom } = require('./rooms/FantiRoom');

const port = Number(process.env.PORT || 2567);

const app = express();
app.use(cors());
app.use(express.json());
app.get('/', (req, res) => {
  res.send('Fanti multiplayer sunucusu çalışıyor. WebSocket ile bağlanın.');
});
app.get('/health', (req, res) => res.json({ ok: true }));

const httpServer = http.createServer(app);

const gameServer = new Server({
  transport: new WebSocketTransport({ server: httpServer })
});

// Herkese açık odalar: oyuncu sayısı + moda göre gruplanır (2'lik eğlence oyuncusu 2'lik eğlence odasına eşleşir)
gameServer.define('fanti_public', FantiRoom).filterBy(['playerCount', 'mode']);

// Özel (davet kodlu) odalar: her zaman yeni bir oda oluşturulur, dönen roomId davet kodu olur
gameServer.define('fanti_private', FantiRoom);

gameServer.listen(port).then(() => {
  console.log(`Fanti sunucusu ${port} portunda dinliyor.`);
});

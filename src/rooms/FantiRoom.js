const { Room } = require('colyseus');
const FantiEngine = require('../engine.js');
const Profanity = require('../profanity.js');

const AVATAR_COUNT = 24; // istemcideki AVATARS listesinin uzunluğu
const FRAMES = ['none', 'bronze', 'silver', 'gold', 'rainbow', 'emerald', 'ruby', 'diamond'];
const HATS = ['none', 'beanie', 'cap', 'party', 'headphones', 'fez', 'crown'];
const FACES = ['none', 'mustache', 'sunglasses', 'heartglasses'];
const PETS = ['none', 'cat', 'monkey', 'wolf', 'chameleon', 'spider', 'genie'];
const TITLE_COUNT = 8; // Çaylak ... FANTİ Efsanesi
const EMOTES = ['gg', 'thanks', 'wow', 'lucky', 'comeon', 'oops', 'cool', 'master'];
const EMOTE_COOLDOWN_MS = 2000;
const RECONNECT_SECONDS = 60;   // bağlantısı kopan oyuncunun geri dönme süresi
const BOT_DELAY_MS = 1700;      // yerine geçen botun düşünme süresi
const BOT_LEVEL = 1;            // devralan bot "orta" seviyede oynar

/**
 * FantiRoom
 * ----------
 * Hem herkese açık (dünya çapında eşleştirme) hem de özel (davet kodlu) odalar
 * için AYNI oda sınıfı kullanılıyor. Fark sadece nasıl oluşturulduklarında:
 *   - Herkese açık: client.joinOrCreate('fanti_public', {playerCount})
 *   - Özel (davet kodlu): client.create('fanti_private', {playerCount}) ile oluşturulur,
 *     dönen room.roomId davet kodu olarak paylaşılır, diğerleri client.joinById(kod) ile katılır.
 *
 * Oyun mantığının TAMAMI FantiEngine.Game içinde — bu oda sadece:
 *   - Oturan oyunculara koltuk (seat) numarası atar
 *   - Sıradaki oyuncunun attığı kartı doğrulayıp motora iletir
 *   - Motorun güncel durumunu tüm bağlı istemcilere yayınlar (broadcast)
 *   - Bağlantısı kopan oyuncuya 60 sn geri dönme hakkı tanır; dönmezse yerine bot oynatır
 *   - Rekabetçi maç bitince "tekrar oyna" (rövanş) oylamasını yönetir
 */
class FantiRoom extends Room {
  onCreate(options) {
    this.playerCount = Math.min(4, Math.max(2, options.playerCount || 4));
    this.mode = options.mode === 'competitive' ? 'competitive' : 'fun';
    this.targetScore = options.targetScore || 21;
    this.maxClients = this.playerCount;

    this.seatBySessionId = {};
    this.nameBySessionId = {};
    this.avatarBySessionId = {};
    this.frameBySessionId = {};
    this.achBySessionId = {};
    this.accBySessionId = {};
    this.petBySessionId = {};
    this.titleBySessionId = {};
    this.lastEmoteAt = {};
    this.game = null;
    this.started = false;
    this.botSeats = new Set();      // yerine bot oynayan koltuklar
    this.awayUntil = {};            // koltuk → geri dönme süresinin bittiği an (ms)
    this.matchOver = false;
    this.rematchVotes = new Set();
    this.botTimer = null;

    this.setMetadata({
      playerCount: this.playerCount,
      mode: this.mode,
      joined: 0,
      isPrivate: !!options.isPrivate
    });

    this.onMessage('playCard', (client, message) => this.handlePlayCard(client, message));
    this.onMessage('continueRound', (client) => this.handleContinueRound(client));
    this.onMessage('rematch', (client) => this.handleRematch(client));
    // Yeniden bağlanan istemci dinleyicilerini kurunca tam durumu ister
    this.onMessage('resync', (client) => this.sendFullSync(client));
    // Hazır çıkartmalar (serbest yazı yok → küfür/spam riski yok). Oyuncu başına 2 sn'de 1.
    this.onMessage('emote', (client, message) => {
      const id = message && message.id;
      const seat = this.seatBySessionId[client.sessionId];
      if (seat === undefined || !EMOTES.includes(id)) return;
      const now = Date.now();
      if (now - (this.lastEmoteAt[client.sessionId] || 0) < EMOTE_COOLDOWN_MS) return;
      this.lastEmoteAt[client.sessionId] = now;
      this.broadcast('emote', { seat, id });
    });
  }

  onJoin(client, options) {
    // İlk boş koltuk (lobide çıkan olursa koltuğu boşalır, yeni gelen oraya oturur)
    const used = new Set(Object.values(this.seatBySessionId));
    let seat = 0;
    while (used.has(seat)) seat++;
    this.seatBySessionId[client.sessionId] = seat;
    // Ad: en fazla 20 karakter, uygunsuzsa (değiştirilmiş istemciye karşı) "Oyuncu N"
    const rawName = (options && options.name) ? String(options.name).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 20) : '';
    this.nameBySessionId[client.sessionId] = rawName && Profanity.isClean(rawName) ? rawName : `Oyuncu ${seat + 1}`;
    // Profil avatarı (0-23 arası pixel art avatar numarası); geçersizse koltuğa göre varsayılan
    const av = options ? Number(options.avatar) : NaN;
    this.avatarBySessionId[client.sessionId] = Number.isInteger(av) && av >= 0 && av < AVATAR_COUNT ? av : (seat * 5) % AVATAR_COUNT;
    // Başarım ödülü avatar çerçevesi + açılmış başarım sayısı (sadece görsel)
    const fr = options && typeof options.frame === 'string' ? options.frame : 'none';
    this.frameBySessionId[client.sessionId] = FRAMES.includes(fr) ? fr : 'none';
    const ac = options ? Number(options.ach) : 0;
    this.achBySessionId[client.sessionId] = Number.isInteger(ac) && ac >= 0 && ac <= 999 ? ac : 0;
    const hat = options && HATS.includes(options.hat) ? options.hat : 'none';
    const face = options && FACES.includes(options.face) ? options.face : 'none';
    this.accBySessionId[client.sessionId] = { hat, face };
    this.petBySessionId[client.sessionId] = options && PETS.includes(options.pet) ? options.pet : 'none';
    const ti = options ? Number(options.title) : 0;
    this.titleBySessionId[client.sessionId] = Number.isInteger(ti) && ti >= 0 && ti < TITLE_COUNT ? ti : 0;

    client.send('welcome', {
      seat,
      playerCount: this.playerCount,
      roomCode: this.roomId
    });

    this.broadcastLobby();

    if (this.clients.length === this.playerCount && !this.started) {
      this.startGame();
    }
  }

  lobbyPayload() {
    const now = Date.now();
    const status = [];
    const awayLeft = [];
    for (let s = 0; s < this.playerCount; s++) {
      if (this.botSeats.has(s)) status[s] = 'bot';
      else if (this.awayUntil[s]) { status[s] = 'away'; awayLeft[s] = Math.max(0, Math.ceil((this.awayUntil[s] - now) / 1000)); }
      else status[s] = 'ok';
    }
    return {
      joined: this.clients.length,
      needed: this.playerCount,
      code: this.roomId,
      names: this.bySeat(this.nameBySessionId),
      avatars: this.bySeat(this.avatarBySessionId),
      frames: this.bySeat(this.frameBySessionId),
      achs: this.bySeat(this.achBySessionId),
      accs: this.bySeat(this.accBySessionId),
      pets: this.bySeat(this.petBySessionId),
      titles: this.bySeat(this.titleBySessionId),
      status,
      awayLeft
    };
  }

  broadcastLobby() {
    if (!this.started) this.setMetadata({ joined: this.clients.length });
    this.broadcast('lobby', this.lobbyPayload());
  }

  /** sessionId → değer tablosunu koltuk sırasına göre diziye çevirir */
  bySeat(map) {
    const arr = [];
    Object.keys(map).forEach((sid) => {
      const seat = this.seatBySessionId[sid];
      if (seat !== undefined) arr[seat] = map[sid];
    });
    return arr;
  }

  startGame() {
    this.started = true;
    this.lock(); // başlamış maça yabancı giremez (biri çıksa bile)
    this.matchOver = false;
    this.rematchVotes.clear();
    this.game = new FantiEngine.Game({
      playerCount: this.playerCount,
      mode: this.mode,
      targetScore: this.targetScore
    });
    this.game.start();
    this.afterStateChange();
  }

  handlePlayCard(client, message) {
    if (!this.game || this.game.roundOver) return;
    const seat = this.seatBySessionId[client.sessionId];
    if (seat === undefined || seat !== this.game.currentPlayer || this.botSeats.has(seat)) return; // sırası değilse yoksay

    try {
      this.game.playCard(seat, message.cardId, message.groupChoice);
      this.afterStateChange();
    } catch (err) {
      client.send('actionError', { message: err.message });
    }
  }

  handleContinueRound(client) {
    if (!this.game || !this.game.roundOver) return;
    const gameFinished = this.game.winner !== null && this.game.winner !== undefined && this.mode === 'competitive';
    if (gameFinished) return; // oyun bitti, yeni el başlatılamaz (rövanş ayrı)
    this.game.start();
    this.afterStateChange();
  }

  afterStateChange() {
    this.broadcastState();
    const g = this.game;
    if (g && g.roundOver && this.mode === 'competitive' && g.winner !== null && g.winner !== undefined && !this.matchOver) {
      this.matchOver = true;
      this.rematchVotes.clear();
      this.broadcast('rematch', this.rematchPayload());
    }
    this.scheduleBot();
  }

  /* ---------- Bot devralma ---------- */
  scheduleBot() {
    if (this.botTimer) { this.botTimer.clear(); this.botTimer = null; }
    const g = this.game;
    if (!g || g.roundOver || !this.botSeats.has(g.currentPlayer)) return;
    this.botTimer = this.clock.setTimeout(() => {
      this.botTimer = null;
      const g2 = this.game;
      if (!g2 || g2.roundOver || !this.botSeats.has(g2.currentPlayer)) return;
      const seat = g2.currentPlayer;
      const move = g2.computeBotMove(seat, { level: BOT_LEVEL });
      if (!move) return;
      try { g2.playCard(seat, move.cardIdStr, move.groupChoice); } catch (e) { return; }
      this.afterStateChange();
    }, BOT_DELAY_MS);
  }

  toBot(seat) {
    if (seat === undefined || this.botSeats.has(seat)) return;
    delete this.awayUntil[seat];
    this.botSeats.add(seat);
    this.rematchVotes.delete(seat);
    this.broadcast('playerStatus', { seat, status: 'bot' });
    this.scheduleBot();
    this.checkRematch();
  }

  /* ---------- Rövanş ---------- */
  humanSeats() {
    const out = [];
    for (let s = 0; s < this.playerCount; s++) if (!this.botSeats.has(s)) out.push(s);
    return out;
  }

  rematchPayload() {
    return { votes: Array.from(this.rematchVotes), needed: this.humanSeats() };
  }

  handleRematch(client) {
    if (!this.matchOver) return;
    const seat = this.seatBySessionId[client.sessionId];
    if (seat === undefined || this.botSeats.has(seat)) return;
    this.rematchVotes.add(seat);
    this.checkRematch();
  }

  checkRematch() {
    if (!this.matchOver) return;
    const needed = this.humanSeats();
    if (needed.length && needed.every((s) => this.rematchVotes.has(s))) {
      this.broadcast('rematchStart', {});
      this.startGame();
    } else {
      this.broadcast('rematch', this.rematchPayload());
    }
  }

  /* ---------- Durum gönderimi ---------- */
  stateFor(seat) {
    // GÜVENLİK: Her istemciye KİŞİSELLEŞTİRİLMİŞ bir state gönderilir — kendi eli tam görünür,
    // diğer oyuncuların elleri sadece KAÇ KART olduğu bilgisiyle (null placeholder) gönderilir.
    // Böylece ağ trafiğini izleyen biri bile rakibin elindeki kartları göremez.
    const fullState = this.game.getState();
    return Object.assign({}, fullState, {
      hands: fullState.hands.map((h, i) => (i === seat ? h : h.map(() => null)))
    });
  }

  broadcastState() {
    this.clients.forEach((client) => {
      const seat = this.seatBySessionId[client.sessionId];
      client.send('state', this.stateFor(seat));
    });
  }

  sendFullSync(client) {
    const seat = this.seatBySessionId[client.sessionId];
    if (seat === undefined) return;
    client.send('welcome', { seat, playerCount: this.playerCount, roomCode: this.roomId, rejoin: true });
    client.send('lobby', this.lobbyPayload());
    if (this.game) client.send('state', this.stateFor(seat));
    if (this.matchOver) client.send('rematch', this.rematchPayload());
  }

  async onLeave(client, consented) {
    const sid = client.sessionId;
    const seat = this.seatBySessionId[sid];
    if (seat === undefined) return;

    // Maç başlamadan çıkan: koltuğu boşalt
    if (!this.started) {
      [this.seatBySessionId, this.nameBySessionId, this.avatarBySessionId, this.frameBySessionId, this.achBySessionId,
        this.accBySessionId, this.petBySessionId, this.titleBySessionId, this.lastEmoteAt].forEach((m) => { delete m[sid]; });
      this.broadcastLobby();
      return;
    }

    // Bilerek çıktı (ana menüye döndü) → yerine hemen bot
    if (consented) {
      this.broadcast('playerLeft', { seat, consented: true });
      this.toBot(seat);
      return;
    }

    // Bağlantı koptu → 60 sn bekle
    this.awayUntil[seat] = Date.now() + RECONNECT_SECONDS * 1000;
    this.broadcast('playerStatus', { seat, status: 'away', seconds: RECONNECT_SECONDS });
    try {
      await this.allowReconnection(client, RECONNECT_SECONDS);
      delete this.awayUntil[seat];
      if (this.botSeats.has(seat)) return;
      this.broadcast('playerStatus', { seat, status: 'back' });
    } catch (e) {
      delete this.awayUntil[seat];
      this.toBot(seat);
    }
  }

  onDispose() {
    if (this.botTimer) this.botTimer.clear();
  }
}

module.exports = { FantiRoom };

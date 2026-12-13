/**
 * FANTI - Oyun Motoru (Kural Motoru)
 * ------------------------------------
 * Bu dosya framework'ten bağımsızdır (React Native, Electron, düz web'de aynen kullanılabilir).
 * Sadece kart oyunu kurallarını ve durumunu yönetir; hiçbir UI kodu içermez.
 *
 * Kullanım:
 *   const engine = new FantiEngine.Game({ playerCount: 3, mode: 'competitive' });
 *   engine.start();
 *   engine.playCard(playerIndex, cardId, chosenCaptureGroupIndex);
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FantiEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SUITS = ['S', 'H', 'D', 'C']; // Maça, Kupa, Karo, Sinek
  const SUIT_NAMES = { S: 'Maça', H: 'Kupa', D: 'Karo', C: 'Sinek' };
  const RANK_NAMES = { 1: 'As', 11: 'Vale', 12: 'Kız', 13: 'Papaz' };

  function rankName(r) {
    return RANK_NAMES[r] || String(r);
  }

  function cardName(card) {
    return `${rankName(card.rank)} (${SUIT_NAMES[card.suit]})`;
  }

  function cardId(card) {
    return `${card.suit}${card.rank}`;
  }

  function isNumberCard(card) {
    return card.rank >= 1 && card.rank <= 10;
  }

  function isJack(card) {
    return card.rank === 11;
  }

  function isQueen(card) {
    return card.rank === 12;
  }

  function isKing(card) {
    return card.rank === 13;
  }

  function makeDeck() {
    const deck = [];
    for (const suit of SUITS) {
      for (let rank = 1; rank <= 13; rank++) {
        deck.push({ suit, rank });
      }
    }
    return deck;
  }

  function shuffle(arr, rng) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor((rng ? rng() : Math.random()) * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  /**
   * Yerdeki sayı kartları arasından, oynanan kartla toplamı 11 eden
   * TÜM alt küme (subset) kombinasyonlarını bulur.
   * Ground'daki sadece 1-10 arası (sayı) kartlar bu hesaba girer.
   */
  function findCaptureGroups(groundCards, playedValue) {
    const target = 11 - playedValue;
    if (target <= 0) return [];
    const numberIndices = [];
    groundCards.forEach((c, idx) => {
      if (isNumberCard(c)) numberIndices.push(idx);
    });

    // Toplamı hedefi aşan dallar budanarak aranır (hedef en fazla 10 olduğu için
    // yer çok kalabalık olsa bile hızlıdır; eskisi gibi 2^n kombinasyon denenmez).
    const results = [];
    const n = numberIndices.length;
    const pick = [];
    (function dfs(start, sum) {
      for (let b = start; b < n; b++) {
        const v = groundCards[numberIndices[b]].rank;
        if (sum + v > target) continue;
        pick.push(b);
        if (sum + v === target) results.push(pick.slice());
        else dfs(b + 1, sum + v);
        pick.pop();
      }
    })(0, 0);
    // Eski (bit maskesi) sıralamasıyla birebir aynı sıra: önce maske değerine göre, sonra
    // en çok kart alan kombinasyonlar en başta (bot ve arayüz seçenek sırası değişmesin).
    results.sort((x, y) => {
      let i = x.length - 1, j = y.length - 1;
      while (i >= 0 && j >= 0) {
        if (x[i] !== y[j]) return x[i] - y[j];
        i--; j--;
      }
      return i - j;
    });
    const groups = results.map((bits) => bits.map((b) => numberIndices[b]));
    groups.sort((p, q) => q.length - p.length);
    return groups;
  }

  function findJackCaptureIndices(groundCards) {
    const idxs = [];
    groundCards.forEach((c, idx) => {
      if (isNumberCard(c) || isJack(c)) idxs.push(idx);
    });
    return idxs;
  }

  function findFaceCaptureIndices(groundCards, rank) {
    const idxs = [];
    groundCards.forEach((c, idx) => {
      if (c.rank === rank) idxs.push(idx);
    });
    return idxs;
  }

  /**
   * Bir "ground" (yer) dizisi ve oynanan karta göre geçerli yakalama seçeneklerini hesaplar.
   * Game sınıfından BAĞIMSIZDIR — bu yüzden istemci tarafında (canlı bir Game örneği olmadan,
   * sadece sunucudan gelen bir state.ground dizisiyle) da kullanılabilir. Online mod için önemli.
   */
  function getCaptureOptionsForGround(groundCards, card) {
    if (isNumberCard(card)) {
      return { type: 'sum11', groups: findCaptureGroups(groundCards, card.rank) };
    }
    if (isJack(card)) {
      const idxs = findJackCaptureIndices(groundCards);
      return { type: 'jack', groups: idxs.length ? [idxs] : [] };
    }
    if (isQueen(card) || isKing(card)) {
      // Kız sadece TEK bir kızı, papaz sadece TEK bir papazı alır.
      // Yerde birden fazla varsa her biri ayrı bir seçenektir (hangisini alacağını oyuncu seçer).
      const idxs = findFaceCaptureIndices(groundCards, card.rank);
      return { type: 'face', groups: idxs.map((i) => [i]) };
    }
    return { type: 'none', groups: [] };
  }

  class Game {
    /**
     * @param {Object} opts
     * @param {number} opts.playerCount 2-4
     * @param {'fun'|'competitive'} opts.mode
     * @param {function} [opts.rng] test edilebilirlik için opsiyonel rastgele sayı üreteci
     * @param {number} [opts.targetScore] rekabetçi modda kazanma puanı (varsayılan 21)
     */
    constructor(opts) {
      this.playerCount = opts.playerCount;
      if (this.playerCount < 2 || this.playerCount > 4) {
        throw new Error('Oyuncu sayısı 2-4 arası olmalı');
      }
      this.mode = opts.mode || 'fun';
      this.rng = opts.rng || Math.random;
      this.targetScore = opts.targetScore || 21;

      this.totalScores = new Array(this.playerCount).fill(0);
      this.roundLog = [];
      this.winner = null;
      this._resetRoundState();
    }

    _resetRoundState() {
      this.deck = [];
      this.ground = [];
      this.hands = Array.from({ length: this.playerCount }, () => []);
      this.captured = Array.from({ length: this.playerCount }, () => []);
      this.lastCapturedBy = null;
      this._jackSentToBottom = false;
      this.dealerIndex = this.dealerIndex === undefined ? 0 : (this.dealerIndex + 1) % this.playerCount;
      this.currentPlayer = (this.dealerIndex + 1) % this.playerCount;
      this.roundScores = new Array(this.playerCount).fill(0);
      this.roundOver = false;
      this.events = [];
    }

    /**
     * Dile bağımsız yapılandırılmış olay kaydı. UI, `key`+`data`'ya bakarak
     * istediği dilde metne çevirir (bkz. index.html içindeki TRANSLATIONS).
     */
    _log(key, data) {
      this.events.push({ key, data: data || {} });
    }

    /** Yeni bir el (round) başlatır: karıştır, yer kartlarını aç, valeleri işle, dağıt. */
    start() {
      this._resetRoundState();
      this.deck = shuffle(makeDeck(), this.rng);
      this._setupGround();
      this._dealRound();
      this._log('game_start');
      return this.getState();
    }

    _setupGround() {
      const ground = [];
      while (ground.length < 4) {
        const card = this.deck.shift();
        if (isJack(card)) {
          // Vale kuralı: eğer ground'da HENÜZ vale yoksa bu vale en alta gider.
          // İkinci (veya sonraki) vale gelirse, o desteye KARIŞIK olarak eklenir.
          const alreadyHasBottomedJack = this._jackSentToBottom;
          if (!alreadyHasBottomedJack) {
            this.deck.push(card); // en alta
            this._jackSentToBottom = true;
            this._log('jack_bottom', { card, atGround: ground.length });
          } else {
            // desteye karışık ekle
            const insertAt = Math.floor(this.rng() * (this.deck.length + 1));
            this.deck.splice(insertAt, 0, card);
            this._log('jack_shuffled', { card, atGround: ground.length });
          }
          continue;
        }
        ground.push(card);
      }
      this.ground = ground;
      this._log('ground_set', { cards: ground });
    }

    _dealRound() {
      // dağıtan solundakinden başlar, saat yönünde 4'er kart, en son dağıtan kendine alır
      let p = (this.dealerIndex + 1) % this.playerCount;
      for (let i = 0; i < this.playerCount; i++) {
        for (let k = 0; k < 4; k++) {
          if (this.deck.length === 0) break;
          this.hands[p].push(this.deck.shift());
        }
        p = (p + 1) % this.playerCount;
      }
    }

    getState() {
      return {
        playerCount: this.playerCount,
        mode: this.mode,
        dealerIndex: this.dealerIndex,
        currentPlayer: this.currentPlayer,
        ground: this.ground.slice(),
        hands: this.hands.map((h) => h.slice()),
        captured: this.captured.map((c) => c.length),
        deckRemaining: this.deck.length,
        roundScores: this.roundScores.slice(),
        totalScores: this.totalScores.slice(),
        scoreBreakdown: this.lastScoreBreakdown || null,
        roundOver: this.roundOver,
        winner: this.winner,
        events: this.events.slice(),
      };
    }

    /**
     * Belirli bir oyuncunun elindeki kart için mevcut yakalama seçeneklerini döndürür.
     * UI bunu kullanarak "birden fazla seçenek varsa oyuncuya sor" mantığını kurar.
     */
    getCaptureOptions(playerIndex, card) {
      return getCaptureOptionsForGround(this.ground, card);
    }

    /**
     * Bir kart oynar.
     * @param {number} playerIndex
     * @param {string} cardIdStr - engine.cardId(card) ile üretilen id
     * @param {number} [groupChoice] - birden fazla yakalama seçeneği varsa hangisi seçildi (index).
     *   Özel değer: -1 → yakalama mümkün olsa bile oyuncu bilerek almadı, kart sadece yere atılır.
     */
    playCard(playerIndex, cardIdStr, groupChoice) {
      if (this.roundOver) throw new Error('El bitti, yeni el başlatın.');
      if (playerIndex !== this.currentPlayer) throw new Error('Sıra bu oyuncuda değil.');

      const hand = this.hands[playerIndex];
      const cardIdx = hand.findIndex((c) => cardId(c) === cardIdStr);
      if (cardIdx === -1) throw new Error('Bu kart oyuncunun elinde değil.');
      const card = hand[cardIdx];

      const options = this.getCaptureOptions(playerIndex, card);
      let capturedIndices = [];
      if (groupChoice !== -1 && options.groups.length > 0) {
        capturedIndices = options.groups[groupChoice] !== undefined ? options.groups[groupChoice] : options.groups[0];
      }

      hand.splice(cardIdx, 1);

      if (capturedIndices.length > 0) {
        const takenCards = capturedIndices
          .slice()
          .sort((a, b) => b - a)
          .map((idx) => this.ground.splice(idx, 1)[0]);
        takenCards.push(card); // oynanan kart da alınan kartlara eklenir
        this.captured[playerIndex].push(...takenCards);
        this.lastCapturedBy = playerIndex;
        this._log('capture', { playerIndex, playedCard: card, takenCount: takenCards.length });
      } else {
        this.ground.push(card);
        this._log('no_capture', { playerIndex, playedCard: card });
      }

      this._advanceTurn();
      return this.getState();
    }

    _advanceTurn() {
      const allHandsEmpty = this.hands.every((h) => h.length === 0);

      if (allHandsEmpty) {
        if (this.deck.length > 0) {
          this._dealRound();
        } else {
          this._finishRound();
          return;
        }
      }

      this.currentPlayer = (this.currentPlayer + 1) % this.playerCount;
    }

    _finishRound() {
      // Son kartlar: yerde kalan kartlar son yerden kart alan oyuncuya gider
      if (this.ground.length > 0) {
        if (this.lastCapturedBy !== null) {
          const leftoverCount = this.ground.length;
          this.captured[this.lastCapturedBy].push(...this.ground);
          this._log('leftover_cards', { playerIndex: this.lastCapturedBy, count: leftoverCount });
        }
        this.ground = [];
      }

      this.roundScores = this._computeScores();
      for (let i = 0; i < this.playerCount; i++) {
        this.totalScores[i] += this.roundScores[i];
      }
      this.roundOver = true;
      this.roundLog.push({ scores: this.roundScores.slice(), totals: this.totalScores.slice() });

      if (this.mode === 'competitive') {
        const maxScore = Math.max(...this.totalScores);
        if (maxScore >= this.targetScore) {
          const winners = this.totalScores
            .map((s, i) => (s === maxScore ? i : -1))
            .filter((i) => i >= 0);
          this.winner = winners.length === 1 ? winners[0] : winners; // beraberlik ihtimaline karşı dizi de dönebilir
          if (winners.length === 1) {
            this._log('game_won', { playerIndex: winners[0], score: maxScore });
          } else {
            this._log('game_tied', { winners, score: maxScore });
          }
        }
      } else {
        this.winner = this.totalScores.indexOf(Math.max(...this.totalScores));
        this._log('round_finished', { playerIndex: this.winner });
      }
    }

    _computeScores() {
      const scores = new Array(this.playerCount).fill(0);
      const breakdown = { mostCards: [], clubs7: [], clubTwoOwner: -1, diamondTenOwner: -1 };
      const cardCounts = this.captured.map((c) => c.length);
      const maxCards = Math.max(...cardCounts);

      // En çok kart alan(lar): 2 puan, eşitlikte paylaşılır
      if (maxCards > 0) {
        const leaders = cardCounts
          .map((c, i) => (c === maxCards ? i : -1))
          .filter((i) => i >= 0);
        const share = 2 / leaders.length;
        leaders.forEach((i) => {
          scores[i] += share;
          breakdown.mostCards.push({ playerIndex: i, points: share, cardCount: maxCards });
        });
      }

      // 7+ sinek toplayan: 1 puan (kimse ulaşamazsa verilmez)
      const clubCounts = this.captured.map((c) => c.filter((x) => x.suit === 'C').length);
      const maxClubs = Math.max(...clubCounts);
      if (maxClubs >= 7) {
        const leaders = clubCounts
          .map((c, i) => (c === maxClubs ? i : -1))
          .filter((i) => i >= 0);
        leaders.forEach((i) => {
          scores[i] += 1; // matematiksel olarak tek oyuncu olur (13 sinek, iki kişi 7+ alamaz)
          breakdown.clubs7.push({ playerIndex: i, clubCount: maxClubs });
        });
      }

      // Sinek 2'si: 1 puan
      const clubTwoOwner = this.captured.findIndex((c) => c.some((x) => x.suit === 'C' && x.rank === 2));
      if (clubTwoOwner >= 0) {
        scores[clubTwoOwner] += 1;
        breakdown.clubTwoOwner = clubTwoOwner;
      }

      // Karo 10'u: 1 puan
      const diamondTenOwner = this.captured.findIndex((c) => c.some((x) => x.suit === 'D' && x.rank === 10));
      if (diamondTenOwner >= 0) {
        scores[diamondTenOwner] += 1;
        breakdown.diamondTenOwner = diamondTenOwner;
      }

      this.lastScoreBreakdown = breakdown;
      return scores;
    }

    /**
     * Bot hamlesi hesaplar (uygulamayı playCard çağıran taraf yapar).
     * @param {number} playerIndex
     * @param {Object} [opts]
     * @param {0|1|2} [opts.level] 0 = kolay, 1 = orta (varsayılan), 2 = zor
     * @param {Object} [opts.style] karakter huyu: { threat: rakibe bırakılan riskin ağırlığı,
     *        memory: oynanan kartları aklında tutar mı, mistake: ek hata olasılığı }
     * @param {function} [opts.rng]
     */
    computeBotMove(playerIndex, opts) {
      opts = opts || {};
      const level = opts.level === undefined ? 1 : opts.level;
      const style = opts.style || {};
      const rng = opts.rng || this.rng || Math.random;
      const hand = this.hands[playerIndex];
      if (!hand.length) return null;

      // Tüm aday hamleler: (kart, alma seçeneği)
      const moves = [];
      for (const card of hand) {
        const options = this.getCaptureOptions(playerIndex, card);
        if (options.groups.length === 0) {
          moves.push({ card, gi: 0, taken: [] });
        } else {
          options.groups.forEach((group, gi) => moves.push({ card, gi, taken: group.map((i) => this.ground[i]) }));
        }
      }

      const mistake = (level === 0 ? 0.3 : level === 1 ? 0.04 : 0) + (style.mistake || 0);
      if (rng() < mistake) {
        const m = moves[Math.floor(rng() * moves.length)];
        return { cardIdStr: cardId(m.card), groupChoice: m.gi, score: 0 };
      }

      const memory = level >= 2 || !!style.memory;
      const threatW = level === 0 ? 0 : (style.threat === undefined ? 1 : style.threat);
      const noise = level === 0 ? 0.35 : level === 1 ? 0.08 : 0.02;
      const next = (playerIndex + 1) % this.playerCount;
      let nextHand = this.hands[next].length;
      if (next === playerIndex) nextHand = 0;
      // Sıradaki oyuncunun eli boşsa ve destede kart varsa yeni dağıtımda 4 kart alacak
      const handsAfterEmpty = this.hands.every((h, i) => (i === playerIndex ? h.length === 1 : h.length === 0));
      if (nextHand === 0 && this.deck.length > 0) nextHand = 4;
      const lastCardOfRound = handsAfterEmpty && this.deck.length === 0;

      let best = null;
      for (const m of moves) {
        const captured = m.taken.length > 0;
        const groundAfter = captured
          ? this.ground.filter((c) => !m.taken.includes(c))
          : this.ground.concat([m.card]);
        let gain = captured ? sumValue(m.taken) + cardValue(m.card) : 0;
        if (level >= 1) {
          if (isJack(m.card) && captured) gain -= 0.25; // valeyi küçük işlere harcama
          if (lastCardOfRound) {
            // Son kart: yerde kalanlar son alana gider
            if (captured || this.lastCapturedBy === playerIndex) gain += sumValue(groundAfter);
          }
        }
        let score = gain;
        if (threatW > 0 && !lastCardOfRound && nextHand > 0) {
          const known = hand.filter((c) => c !== m.card).concat(groundAfter, m.taken, [m.card]);
          if (memory) this.captured.forEach((arr) => known.push(...arr));
          score -= threatW * expectedThreat(groundAfter, known, nextHand);
        }
        if (level >= 2) {
          // Kalan elimle bir sonraki turda neler alabilirim? (yer değişebilir → düşük ağırlık)
          let follow = 0;
          hand.forEach((c) => { if (c !== m.card) follow = Math.max(follow, bestCaptureValue(groundAfter, c)); });
          score += 0.25 * follow;
        }
        score += (rng() - 0.5) * 2 * noise;
        if (!best || score > best.score) best = { cardIdStr: cardId(m.card), groupChoice: m.gi, score };
      }
      return best;
    }
  }

  /* ---------- Bot değerlendirme yardımcıları ---------- */
  // Yaklaşık "puan değeri": en çok kart 2 puan, 7+ sinek 1 puan, Sinek 2 ve Karo 10 birer puan.
  function cardValue(c) {
    let v = 0.22;
    if (c.suit === 'C') v += 0.1;
    if (c.suit === 'C' && c.rank === 2) v += 1;
    if (c.suit === 'D' && c.rank === 10) v += 1;
    return v;
  }
  function sumValue(cards) {
    let v = 0;
    for (const c of cards) v += cardValue(c);
    return v;
  }
  /** Bu yerle, verilen kartla alınabilecek en değerli seçenek (oynanan kart dahil). */
  function bestCaptureValue(ground, card) {
    const opts = getCaptureOptionsForGround(ground, card);
    let best = 0;
    for (const g of opts.groups) {
      let v = 0.22;
      for (const i of g) v += cardValue(ground[i]);
      if (v > best) best = v;
    }
    return best;
  }
  /**
   * Sıradaki oyuncunun bu yerden alabileceği değerin beklenen en yükseği.
   * Bilinmeyen kartlar = 52 − bilinenler; rakibin elinde her sayının olma olasılığı
   * hipergeometrik dağılımla hesaplanır.
   */
  function expectedThreat(ground, knownCards, handSize) {
    const counts = new Array(14).fill(4);
    counts[0] = 0;
    for (const c of knownCards) if (c) counts[c.rank] = Math.max(0, counts[c.rank] - 1);
    let unseen = 0;
    for (let r = 1; r <= 13; r++) unseen += counts[r];
    if (unseen <= 0) return 0;
    const items = [];
    for (let r = 1; r <= 13; r++) {
      if (!counts[r]) continue;
      const v = bestCaptureValue(ground, { rank: r, suit: 'X' });
      if (v <= 0) continue;
      let pNone = 1;
      for (let k = 0; k < handSize && k < unseen; k++) pNone *= Math.max(0, (unseen - counts[r] - k) / (unseen - k));
      items.push({ v, p: 1 - pNone });
    }
    items.sort((a, b) => b.v - a.v);
    let e = 0, notBetter = 1;
    for (const it of items) { e += notBetter * it.p * it.v; notBetter *= 1 - it.p; }
    return e;
  }

  return {
    Game,
    makeDeck,
    shuffle,
    cardId,
    cardName,
    rankName,
    SUIT_NAMES,
    isNumberCard,
    isJack,
    isQueen,
    isKing,
    findCaptureGroups,
    getCaptureOptionsForGround,
  };
});

/**
 * FANTİ - Kullanıcı adı küfür / hakaret filtresi
 * ----------------------------------------------
 * Hem oyunda (index.html'e gömülü) hem sunucuda (fanti-server/src/profanity.js) aynı kod çalışır.
 * Oyun profil adını kaydetmeden önce kontrol eder; sunucu da (değiştirilmiş istemcilere karşı)
 * uygunsuz adı "Oyuncu N" ile değiştirir.
 *
 * Yöntem:
 *  - Ad küçük harfe çevrilir, Türkçe harfler sadeleşir (ş→s, ı→i ...), "1337" yazımı çözülür
 *    (0→o, 1→i, 3→e, 4→a, 5→s, 7→t, @→a, $→s), tekrar eden harfler teke indirilir (siiiktir → siktir).
 *  - KÖK listesi: adın herhangi bir yerinde geçerse reddedilir (uzun, başka kelimenin içinde
 *    pek geçmeyen kökler).
 *  - KELİME listesi: kısa kelimeler; sadece adın bir parçası TAM olarak bu kelimeyse reddedilir
 *    (ör. "Işık" içindeki "sik" ya da "Picasso" içindeki "pic" engellenmesin diye).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FantiProfanity = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TR_MAP = { ç: 'c', ğ: 'g', ı: 'i', i: 'i', ö: 'o', ş: 's', ü: 'u', â: 'a', î: 'i', û: 'u' };
  const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', 9: 'g', '@': 'a', $: 's', '!': 'i' };

  function baseLower(s) {
    return String(s || '')
      .replace(/İ/g, 'i').replace(/I/g, 'ı')     // Türkçe büyük harfler
      .toLowerCase()
      .replace(/ı/g, 'i')
      .normalize('NFD').replace(/[̀-ͯ]/g, '')   // kalan aksanlar
      .replace(/[çğıöşüâîû]/g, (c) => TR_MAP[c] || c);
  }
  function collapse(s) { return s.replace(/(.)\1+/g, '$1'); }
  /** Karşılaştırma için tek bir harf dizisi (rakamlar leet olarak çözülür, ayraçlar silinir) */
  function normalize(s) {
    return collapse(baseLower(s).replace(/[0-9@$!]/g, (c) => LEET[c] || c).replace(/[^a-z]/g, ''));
  }
  /** Adın parçaları: alt çizgi / boşluk, harf↔rakam geçişleri ve küçük→BÜYÜK harf sınırlarından bölünür */
  function tokens(s) {
    const str = String(s || '');
    const isUpper = (c) => c !== c.toLowerCase() && c === c.toUpperCase();
    const isLetter = (c) => /[A-Za-zÇĞİÖŞÜçğıöşüâîû]/.test(c);
    const isDigit = (c) => /[0-9@$!]/.test(c);
    const parts = [];
    let cur = '';
    let prev = '';
    for (const c of str) {
      const sep = !isLetter(c) && !isDigit(c);
      const boundary = cur && (sep || (isLetter(c) && isDigit(prev)) || (isDigit(c) && isLetter(prev)) ||
        (isLetter(prev) && isLetter(c) && !isUpper(prev) && isUpper(c)));
      if (boundary) { parts.push(cur); cur = ''; }
      if (!sep) cur += c;
      prev = c;
    }
    if (cur) parts.push(cur);
    const out = [];
    parts.forEach((p) => { const n = normalize(p); if (n) out.push(n); });
    return out;
  }

  // Herhangi bir yerde geçerse reddedilen kökler (normalize edilmiş halleriyle yazılır)
  const ROOTS = [
    // Türkçe
    'orospu', 'orosbu', 'orspu', 'siktir', 'siktr', 'sikerim', 'sikeyim', 'sikis', 'sikik',
    'amcik', 'aminakoy', 'aminakoyim', 'aminakodum', 'aminkoy', 'aminakoyayim', 'anaskm', 'anasini', 'anani',
    'pezevenk', 'kahpe', 'gavat', 'ibne', 'yavsak', 'kaltak', 'surtuk', 'gotveren', 'gotlek', 'gotune', 'gotunu',
    'dalyarak', 'yarag', 'tasak', 'kerhane', 'pust',
    // English
    'fuck', 'fck', 'motherf', 'shit', 'cunt', 'niger', 'fagot', 'bitch', 'whore', 'slut',
    'ashole', 'dickhead', 'pusy', 'retard', 'penis', 'vagina', 'porn', 'hitler', 'molest',
    // Deutsch
    'hurensohn', 'fotze', 'wichser', 'arschloch', 'schlampe', 'missgeburt'
  ].map(normalize);

  // Sadece adın bir parçası tam olarak buysa reddedilen kısa kelimeler
  const WORDS = [
    'sik', 'siki', 'sikim', 'sikm', 'amk', 'aq', 'oc', 'pic', 'pici', 'picler', 'got', 'gotu', 'gotun', 'yarak',
    'am', 'ami', 'amin', 'meme', 'salak', 'gerizekali', 'aptal', 'mal', 'dangalak',
    'nazi', 'rape', 'rapist', 'pedo', 'fuk', 'niga', 'dick', 'cock', 'fag', 'ass', 'tits', 'anal', 'cum', 'sex', 'nig', 'kys', 'kike', 'spic'
  ].map(normalize);
  // "am" ve "got" gibi kelimeler İngilizce adlarda da geçebildiği için sadece tek başına (tüm ad) olduklarında engellenir
  const WHOLE_ONLY = new Set(['am', 'got', 'mal', 'meme', 'cum', 'ass'].map(normalize));

  function isClean(name) {
    const n = normalize(name);
    if (!n) return true;
    for (const r of ROOTS) if (r && n.includes(r)) return false;
    const toks = tokens(name);
    for (const tk of toks) {
      if (WORDS.includes(tk) && !WHOLE_ONLY.has(tk)) return false;
    }
    if (WHOLE_ONLY.has(n)) return false;
    return true;
  }

  return { isClean, normalize, tokens };
});
